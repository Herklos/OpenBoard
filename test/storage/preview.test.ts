import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import type { IncomingMessage, ServerResponse } from "node:http"
import { previewPath, servePreview } from "../../src/attachments/preview.ts"
import { blobPath, putBytes, storeBytes } from "../../src/attachments/store.ts"
import { tmpProject } from "../helpers.ts"

const heif = Buffer.alloc(16)
heif.write("ftyp", 4, "ascii")
heif.write("heic", 8, "ascii")
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00])

function response() {
  const headers: Record<string, string | number | string[]> = {}
  const chunks: Buffer[] = []
  const res = {
    writeHead(status: number, extra: Record<string, string>) {
      res.status = status
      for (const [key, value] of Object.entries(extra)) headers[key.toLowerCase()] = value
    },
    end(body?: Buffer) { if (body) chunks.push(body); res.ended = true },
    status: 0,
    ended: false,
    headers,
    body: () => Buffer.concat(chunks),
  }
  return res
}

const req = { method: "GET" } as IncomingMessage

test("a HEIF blob is previewed once and a non-HEIF blob is 404", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const before = storeBytes(board)
  const blob = putBytes(board, heif)
  const plain = putBytes(board, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  let runs = 0
  const script = join(p.dir, "convert.mjs")
  writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], Buffer.from([0xff,0xd8,0xff,0]));\n`)
  const tools = [{ bin: process.execPath, args: (_blob: string, out: string) => { runs += 1; return [script, out] } }]
  const miss = response()
  await servePreview(req, miss as unknown as ServerResponse, board, plain.sha256, tools)
  assert.equal(miss.status, 404)
  assert.equal(miss.headers["cache-control"], "no-store")
  const hit = response()
  await servePreview(req, hit as unknown as ServerResponse, board, blob.sha256, tools)
  assert.equal(hit.status, 200)
  assert.equal(hit.headers["content-type"], "image/jpeg")
  assert.match(String(hit.headers["cache-control"]), /immutable/)
  assert.equal(hit.body().subarray(0, 3).toString("hex"), jpeg.subarray(0, 3).toString("hex"))
  assert.equal(readFileSync(join(board, "cache/.gitignore"), "utf8").trim(), "*")
  const again = response()
  await servePreview(req, again as unknown as ServerResponse, board, blob.sha256, tools)
  assert.equal(again.status, 200)
  assert.equal(runs, 1)
  assert.equal(storeBytes(board), before + heif.length + 8)
})

test("a missing converter or a bad image leaves no cache", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const blob = putBytes(board, heif)
  const none = response()
  await servePreview(req, none as unknown as ServerResponse, board, blob.sha256, [{ bin: "openboard-no-such-converter", args: () => [] }])
  assert.equal(none.status, 404)
  assert.equal(none.headers["cache-control"], "no-store")
  const bad = response()
  const script = join(p.dir, "bad.mjs")
  writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], Buffer.from("nope"));\n`)
  await servePreview(req, bad as unknown as ServerResponse, board, blob.sha256, [{ bin: process.execPath, args: (_b: string, out: string) => [script, out] }])
  assert.equal(bad.status, 404)
  const { readdirSync } = await import("node:fs")
  mkdirSync(join(board, "cache/previews"), { recursive: true })
  assert.deepEqual(readdirSync(join(board, "cache/previews")).filter((name) => !name.startsWith(".")), [])
})

test("a read-only preview serves only an existing jpeg and writes nothing", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const blob = putBytes(board, heif)
  let runs = 0
  const tools = [{ bin: process.execPath, args: () => { runs += 1; return [] } }]
  const miss = response()
  await servePreview(req, miss as unknown as ServerResponse, board, blob.sha256, tools, { readOnly: true })
  assert.equal(miss.status, 404)
  assert.equal(runs, 0)
  assert.equal(existsSync(join(board, "cache")), false)
  const dest = join(board, "cache", "previews", `${blob.sha256}.jpg`)
  mkdirSync(join(board, "cache", "previews"), { recursive: true })
  writeFileSync(dest, jpeg)
  const hit = response()
  await servePreview(req, hit as unknown as ServerResponse, board, blob.sha256, tools, { readOnly: true })
  assert.equal(hit.status, 200)
  assert.equal(hit.body().equals(jpeg), true)
  assert.equal(runs, 0)
  assert.equal(readFileSync(dest).equals(jpeg), true)
})

test("a read-only preview is 404 after the original blob is deleted", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const blob = putBytes(board, heif)
  const dest = join(board, "cache", "previews", `${blob.sha256}.jpg`)
  mkdirSync(join(board, "cache", "previews"), { recursive: true })
  writeFileSync(dest, jpeg)
  rmSync(blobPath(board, blob.sha256)!)
  const hit = response()
  await servePreview(req, hit as unknown as ServerResponse, board, blob.sha256, [], { readOnly: true })
  assert.equal(hit.status, 404)
  assert.equal(hit.headers["cache-control"], "no-store")
  assert.equal(existsSync(dest), true)
})

test("preview publish leaves a predictable staging symlink and its sentinel untouched", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = join(p.dir, ".board")
  const blob = putBytes(board, heif)
  const outside = join(p.dir, "sentinel.txt")
  writeFileSync(outside, "sentinel")
  const previews = join(board, "cache", "previews")
  mkdirSync(previews, { recursive: true })
  symlinkSync(outside, join(previews, `${blob.sha256}.${process.pid}.tmp.jpg`))
  const script = join(p.dir, "convert.mjs")
  writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], Buffer.from([0xff,0xd8,0xff,0]));\n`)
  const path = await previewPath(board, blob.sha256, [{ bin: process.execPath, args: (_blob: string, out: string) => [script, out] }])
  assert.equal(readFileSync(outside, "utf8"), "sentinel")
  assert.equal(path, join(previews, `${blob.sha256}.jpg`))
  assert.equal(readFileSync(path!).subarray(0, 3).equals(jpeg.subarray(0, 3)), true)
})
