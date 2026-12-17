import assert from "node:assert/strict"
import http from "node:http"
import net from "node:net"
import { join } from "node:path"
import { test } from "node:test"
import { readdirSync, readFileSync } from "node:fs"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { MAX_FILE_BYTES } from "../../src/attachments/limits.ts"
import { tmpProject } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string }

function call(port: number, method: string, path: string, headers: Record<string, string | number> = {}, body?: Buffer): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ agent: false, hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    if (body) req.end(body)
    else req.end()
  })
}

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x33])

test("PUT and GET /api/attachment enforce the write gate and the sniff", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  const id = board.file({ kind: "spec_row", title: "Pic" }, "owner").id
  board.close()
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const origin = `http://127.0.0.1:${web.port}`
  const auth = { authorization: `Bearer ${web.token}`, origin, "sec-fetch-site": "same-origin" }
  try {
    assert.equal((await call(web.port, "PUT", "/api/attachment", { "content-length": "4" }, Buffer.from("abcd"))).status, 401)
    assert.equal((await call(web.port, "PUT", "/api/attachment", { ...auth, origin: "http://evil", "content-length": "4" }, Buffer.from("abcd"))).status, 403)
    const bare = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: false })
    try {
      assert.equal((await call(bare.port, "PUT", "/api/attachment", { authorization: `Bearer ${bare.token}`, origin: `http://127.0.0.1:${bare.port}`, "content-length": "4" }, Buffer.from("abcd"))).status, 403)
    } finally { await bare.close() }
    const rawStatus = (payload: string) => new Promise<number>((resolve, reject) => {
      const sock = net.connect(web.port, "127.0.0.1", () => sock.end(payload))
      let data = ""
      sock.on("data", (chunk) => {
        data += chunk.toString("utf8")
        const status = /^HTTP\/1\.1 (\d+)/.exec(data)
        if (!status) return
        sock.destroy()
        resolve(Number(status[1]))
      })
      sock.on("error", (error) => { if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error) })
    })
    const rawPut = `PUT /api/attachment HTTP/1.1\r\nHost: 127.0.0.1:${web.port}\r\nAuthorization: Bearer ${web.token}\r\nOrigin: ${origin}\r\n\r\n`
    assert.equal(await rawStatus(rawPut + "abcd"), 413)
    assert.equal(await rawStatus(rawPut.replace("\r\n\r\n", "\r\nTransfer-Encoding: chunked\r\n\r\n") + "4\r\nabcd\r\n0\r\n\r\n"), 413)
    assert.equal((await call(web.port, "PUT", "/api/attachment", { ...auth, "content-length": String(MAX_FILE_BYTES + 1) })).status, 413)
    assert.equal((await call(web.port, "PUT", "/api/attachment", { ...auth, "content-length": "0" })).status, 400)
    const created = await call(web.port, "PUT", "/api/attachment", { ...auth, "content-length": String(png.length), "x-filename": encodeURIComponent("shot.png") }, png)
    assert.equal(created.status, 201)
    const body = JSON.parse(created.body) as { sha256: string; type: string; name: string; bytes: number }
    assert.equal(body.type, "image/png")
    assert.equal(body.name, "shot.png")
    assert.equal(body.bytes, png.length)
    const again = await call(web.port, "PUT", "/api/attachment", { ...auth, "content-length": String(png.length) }, png)
    assert.equal(again.status, 200)
    assert.equal((await call(web.port, "GET", `/api/attachment/${body.sha256}`)).status, 401)
    assert.equal((await call(web.port, "GET", `/api/attachment/${"d".repeat(63)}`, auth)).status, 404)
    assert.equal((await call(web.port, "GET", "/api/attachment/../../etc/passwd", auth)).status, 404)
    const got = await call(web.port, "GET", `/api/attachment/${body.sha256}`, auth)
    assert.equal(got.status, 200)
    assert.equal(got.headers["content-type"], "image/png")
    assert.equal(got.headers["x-content-type-options"], "nosniff")
    assert.match(String(got.headers["content-security-policy"]), /sandbox/)
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>")
    const uploaded = JSON.parse((await call(web.port, "PUT", "/api/attachment", { ...auth, "content-length": String(svg.length), "x-filename": "x.svg" }, svg)).body) as { sha256: string }
    const served = await call(web.port, "GET", `/api/attachment/${uploaded.sha256}`, auth)
    assert.equal(served.headers["content-type"], "application/octet-stream")
    assert.match(String(served.headers["content-disposition"]), /attachment; filename="[a-f0-9]{12}\.txt"/)
    assert.equal(served.headers["content-security-policy"], "sandbox; default-src 'none'")
    const head = await call(web.port, "HEAD", `/api/attachment/${body.sha256}`, auth)
    assert.equal(head.status, 200)
    assert.equal(head.body, "")
    assert.equal(head.headers["content-type"], "image/png")
    assert.equal((await call(web.port, "GET", `/api/attachment/${body.sha256}?t=1`, auth)).status, 401)
    const queued = await call(web.port, "POST", "/api/action", { ...auth, "content-type": "application/json", "content-length": String(Buffer.byteLength(JSON.stringify({ action: "attach", id, files: [{ sha256: body.sha256, name: "shot.png" }] }))) }, Buffer.from(JSON.stringify({ action: "attach", id, files: [{ sha256: body.sha256, name: "shot.png" }] })))
    assert.equal(queued.status, 202)
    const names = readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json"))
    assert.equal(JSON.parse(readFileSync(join(boardDir, "inbox", names[0]!), "utf8")).action, "attach")
  } finally { await web.close() }
})
