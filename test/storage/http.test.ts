import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import http from "node:http"
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { putBytes } from "../../src/attachments/store.ts"
import { tmpProject } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
}

test("storage GET counts blobs and reads the LFS attribute", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
  putBytes(board, png)
  mkdirSync(join(board, "attachments/.tmp"), { recursive: true })
  writeFileSync(join(board, "attachments/.tmp/x"), "no")
  writeFileSync(join(board, "attachments/.hidden"), "no")
  symlinkSync(join(board, "attachments/.hidden"), join(board, "attachments/link"))
  writeFileSync(join(p.dir, ".gitattributes"), "# .board/attachments/** filter=lfs diff=lfs merge=lfs -text\n.board/attachments/** filter=lfs diff=lfs merge=lfs -text\n")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const origin = `http://127.0.0.1:${web.port}`
  const auth = { authorization: `Bearer ${web.token}`, origin, "sec-fetch-site": "same-origin" }
  try {
    assert.equal((await call(web.port, "GET", "/api/attachments/storage")).status, 401)
    const got = await call(web.port, "GET", "/api/attachments/storage", { authorization: `Bearer ${web.token}` })
    const body = JSON.parse(got.body) as { commit: boolean; bytes: number; files: number; limit: number; lfs: boolean; version: string; write: boolean }
    assert.equal(got.status, 200)
    assert.equal(body.commit, false)
    assert.equal(body.files, 1)
    assert.equal(body.bytes, png.length)
    assert.equal(body.limit, 1073741824)
    assert.equal(body.lfs, true)
    assert.equal(body.write, true)
    assert.equal(body.version, createHash("sha256").update(readFileSync(join(board, "config.yaml"))).digest("hex"))
    for (const line of ["# note\n", "*.bin filter=lfs\n", ".board/attachments/** text\n", "/.board/attachments/** diff=lfs\n"]) {
      writeFileSync(join(p.dir, ".gitattributes"), line)
      const next = JSON.parse((await call(web.port, "GET", "/api/attachments/storage", { authorization: `Bearer ${web.token}` })).body) as { lfs: boolean }
      assert.equal(next.lfs, false, line)
    }
    writeFileSync(join(p.dir, ".gitattributes"), "/.board/attachments/** filter=lfs\n")
    assert.equal(JSON.parse((await call(web.port, "GET", "/api/attachments/storage", { authorization: `Bearer ${web.token}` })).body).lfs, true)
    assert.equal((await call(web.port, "POST", "/api/attachments/commit", { "content-type": "application/json" }, "{}")).status, 401)
    const stale = await call(web.port, "POST", "/api/attachments/commit", { ...auth, "content-type": "application/json" }, JSON.stringify({ commit: true, version: "nope" }))
    assert.equal(stale.status, 409)
    assert.equal(JSON.parse(stale.body).error, "settings_stale")
    assert.equal((await call(web.port, "POST", "/api/attachments/commit", { ...auth, "content-type": "application/json" }, "{")).status, 400)
    const bad = await call(web.port, "POST", "/api/attachments/commit", { ...auth, "content-type": "application/json" }, JSON.stringify({ commit: "yes", version: body.version }))
    assert.equal(bad.status, 400)
    const saved = await call(web.port, "POST", "/api/attachments/commit", { ...auth, "content-type": "application/json" }, JSON.stringify({ commit: true, version: body.version }))
    assert.equal(saved.status, 200)
    assert.equal(JSON.parse(saved.body).commit, true)
  } finally { await web.close() }
  const bare = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: false })
  try {
    const denied = await call(bare.port, "POST", "/api/attachments/commit", { authorization: `Bearer ${bare.token}`, origin: `http://127.0.0.1:${bare.port}`, "sec-fetch-site": "same-origin", "content-type": "application/json" }, JSON.stringify({ commit: false, version: "x" }))
    assert.equal(denied.status, 405)
  } finally { await bare.close() }
})
