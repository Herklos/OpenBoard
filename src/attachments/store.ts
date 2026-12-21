import { createHash, randomBytes } from "node:crypto"
import { closeSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import type { Readable } from "node:stream"
import { BoardError } from "../store.ts"
import { MAX_FILE_BYTES, MAX_STORE_BYTES } from "./limits.ts"
import { extOf, sniff } from "./sniff.ts"

const SHA = /^[a-f0-9]{64}$/

export type PutResult = { sha256: string; type: string; bytes: number; created: boolean }

export function attachmentsDir(boardDir: string): string {
  return join(boardDir, "attachments")
}

export function storeUsage(boardDir: string): { bytes: number; files: number } {
  const dir = attachmentsDir(boardDir)
  let names: string[]
  try { names = readdirSync(dir) } catch { return { bytes: 0, files: 0 } }
  let bytes = 0
  let files = 0
  for (const name of names) {
    if (name === ".tmp" || name.startsWith(".")) continue
    const full = join(dir, name)
    let st
    try { st = lstatSync(full) } catch { continue }
    if (st.isSymbolicLink() || !st.isFile()) continue
    bytes += st.size
    files += 1
  }
  return { bytes, files }
}

export function storeBytes(boardDir: string): number {
  return storeUsage(boardDir).bytes
}

function commitTemp(boardDir: string, tmp: string, bytes: number, head: Buffer, sha256: string): PutResult {
  const fail = (error: BoardError) => { rmSync(tmp, { force: true }); throw error }
  if (bytes === 0) fail(new BoardError("empty", "File is empty."))
  if (bytes > MAX_FILE_BYTES) fail(new BoardError("too_large", "File is larger than 10 MiB."))
  let type: string
  try { type = sniff(head.subarray(0, Math.min(head.length, bytes))) } catch (error) { rmSync(tmp, { force: true }); throw error }
  const dest = join(attachmentsDir(boardDir), `${sha256}.${extOf(type)}`)
  let existing = false
  try { existing = lstatSync(dest).isFile() } catch { existing = false }
  if (existing) {
    rmSync(tmp, { force: true })
    return { sha256, type, bytes: statSync(dest).size, created: false }
  }
  if (storeBytes(boardDir) + bytes > MAX_STORE_BYTES) fail(new BoardError("store_full", "The attachment store is over 1 GiB."))
  renameSync(tmp, dest)
  return { sha256, type, bytes, created: true }
}

function begin(boardDir: string): string {
  const dir = join(attachmentsDir(boardDir), ".tmp")
  mkdirSync(dir, { recursive: true })
  return join(dir, randomBytes(16).toString("hex"))
}

export function putBytes(boardDir: string, source: Buffer): PutResult {
  if (source.length === 0) throw new BoardError("empty", "File is empty.")
  if (source.length > MAX_FILE_BYTES) throw new BoardError("too_large", "File is larger than 10 MiB.")
  const tmp = begin(boardDir)
  const fd = openSync(tmp, "w", 0o600)
  try { writeSync(fd, source) } finally { closeSync(fd) }
  return commitTemp(boardDir, tmp, source.length, source.subarray(0, 8192), createHash("sha256").update(source).digest("hex"))
}

export function putFile(boardDir: string, source: string): PutResult {
  let st
  try { st = lstatSync(source) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new BoardError("not_found", `No such file ${source}.`)
    throw error
  }
  if (st.isSymbolicLink() || !st.isFile()) throw new BoardError("not_found", `No such file ${source}.`)
  if (st.size === 0) throw new BoardError("empty", "File is empty.")
  if (st.size > MAX_FILE_BYTES) throw new BoardError("too_large", "File is larger than 10 MiB.")
  const tmp = begin(boardDir)
  const input = openSync(source, "r")
  const output = openSync(tmp, "w", 0o600)
  const buf = Buffer.alloc(64 * 1024)
  const head = Buffer.alloc(8192)
  const hash = createHash("sha256")
  let bytes = 0
  let headN = 0
  try {
    let n = 0
    while ((n = readSync(input, buf, 0, buf.length, null)) > 0) {
      writeSync(output, buf, 0, n)
      hash.update(buf.subarray(0, n))
      if (headN < 8192) {
        const take = Math.min(8192 - headN, n)
        buf.copy(head, headN, 0, take)
        headN += take
      }
      bytes += n
    }
  } finally {
    closeSync(input)
    closeSync(output)
  }
  return commitTemp(boardDir, tmp, bytes, head.subarray(0, headN), hash.digest("hex"))
}

export function putStream(boardDir: string, input: Readable, declared: number, allowCommit?: () => boolean): Promise<PutResult> {
  if (declared === 0) return Promise.reject(new BoardError("empty", "File is empty."))
  if (declared > MAX_FILE_BYTES) return Promise.reject(new BoardError("too_large", "File is larger than 10 MiB."))
  const tmp = begin(boardDir)
  const output = openSync(tmp, "w", 0o600)
  const head = Buffer.alloc(8192)
  const hash = createHash("sha256")
  let headN = 0
  let bytes = 0
  return new Promise((resolve, reject) => {
    let done = false
    const fail = (error: unknown, drain: boolean) => {
      if (done) return
      done = true
      if (drain) { input.pause(); input.resume() } else input.destroy()
      try { closeSync(output) } catch { /* closed */ }
      rmSync(tmp, { force: true })
      reject(error)
    }
    input.on("data", (chunk: Buffer) => {
      if (done) return
      const room = declared - bytes
      if (room <= 0) return
      if (allowCommit && !allowCommit()) { fail(new BoardError("read_only", "Read-only."), true); return }
      const part = chunk.subarray(0, room)
      try { writeSync(output, part) } catch (error) { fail(error, false); return }
      hash.update(part)
      if (headN < 8192) {
        const take = Math.min(8192 - headN, part.length)
        part.copy(head, headN, 0, take)
        headN += take
      }
      bytes += part.length
    })
    input.on("end", () => {
      if (done) return
      done = true
      try { closeSync(output) } catch { /* closed */ }
      try {
        if (allowCommit && !allowCommit()) { rmSync(tmp, { force: true }); reject(new BoardError("read_only", "Read-only.")); return }
        resolve(commitTemp(boardDir, tmp, bytes, head.subarray(0, headN), hash.digest("hex")))
      } catch (error) { reject(error) }
    })
    input.on("error", (error) => fail(error, false))
  })
}

export function blobPath(boardDir: string, sha: string): string | undefined {
  if (!SHA.test(sha)) return undefined
  const dir = resolve(attachmentsDir(boardDir))
  let names: string[]
  try { names = readdirSync(dir) } catch { return undefined }
  const name = names.find((entry) => entry.startsWith(`${sha}.`) && !entry.includes("/") && !entry.includes("\\"))
  if (!name) return undefined
  const full = join(dir, name)
  const resolved = resolve(full)
  if (resolved !== full && !resolved.startsWith(dir + sep)) return undefined
  let st
  try { st = lstatSync(full) } catch { return undefined }
  if (st.isSymbolicLink() || !st.isFile()) return undefined
  return resolved
}
