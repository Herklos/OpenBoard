import assert from "node:assert/strict"
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { BoardError } from "../../src/store.ts"
import { MAX_FILE_BYTES } from "../../src/attachments/limits.ts"
import { blobPath, putBytes, putFile } from "../../src/attachments/store.ts"
import { tmp } from "../helpers.ts"

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x11])

test("the same bytes are stored once and the extension comes from the sniff", () => {
  const boardDir = tmp()
  const first = putBytes(boardDir, png)
  const second = putBytes(boardDir, Buffer.from(png))
  assert.equal(first.sha256, second.sha256)
  assert.equal(first.created, true)
  assert.equal(second.created, false)
  assert.equal(first.type, "image/png")
  const names = readdirSync(join(boardDir, "attachments")).filter((name) => name !== ".tmp")
  assert.deepEqual(names, [`${first.sha256}.png`])
  const named = join(tmp(), "x.png")
  writeFileSync(named, "<svg></svg>")
  const text = putFile(boardDir, named)
  assert.equal(text.type, "text/plain")
  assert.ok(blobPath(boardDir, text.sha256)?.endsWith(".txt"))
})

test("a file over 10 MiB is refused and blobPath stays inside the store", () => {
  const boardDir = tmp()
  assert.throws(() => putBytes(boardDir, Buffer.alloc(MAX_FILE_BYTES + 1)), (error: unknown) => error instanceof BoardError && (error as BoardError).code === "too_large")
  const put = putBytes(boardDir, Buffer.from("abc"))
  assert.equal(blobPath(boardDir, "../x"), undefined)
  assert.equal(blobPath(boardDir, put.sha256.slice(0, 16)), undefined)
  assert.equal(blobPath(boardDir, put.sha256.toUpperCase()), undefined)
  const real = blobPath(boardDir, put.sha256)!
  rmSync(real)
  symlinkSync("/etc/hostname", real)
  assert.equal(blobPath(boardDir, put.sha256), undefined)
  mkdirSync(join(boardDir, "attachments", ".tmp"), { recursive: true })
  writeFileSync(join(boardDir, "attachments", ".tmp", `${put.sha256}.bin`), "abc")
  assert.equal(readdirSync(join(boardDir, "attachments")).includes(`${put.sha256}.bin`), false)
})
