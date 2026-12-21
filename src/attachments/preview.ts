import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { closeSync, constants, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { blobPath } from "./store.ts"

const BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"])
const MAX_JPEG = 4 * 1024 * 1024
const TIMEOUT_MS = 20_000

export type PreviewTool = { bin: string; args: (blob: string, out: string) => string[] }

export const DEFAULT_PREVIEW_TOOLS: PreviewTool[] = [
  { bin: "sips", args: (blob, out) => ["-s", "format", "jpeg", "-Z", "2048", blob, "--out", out] },
  { bin: "heif-convert", args: (blob, out) => ["-q", "85", blob, out] },
]

export function isHeif(head: Buffer): boolean {
  return head.length >= 12 && head.subarray(4, 8).toString("ascii") === "ftyp" && BRANDS.has(head.subarray(8, 12).toString("ascii"))
}

const inflight = new Map<string, Promise<string | undefined>>()

function run(bin: string, args: string[]): Promise<"ok" | "enoent" | "fail"> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: "ignore" })
    let settled = false
    const done = (value: "ok" | "enoent" | "fail") => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
    const timer = setTimeout(() => { child.kill("SIGKILL"); done("fail") }, TIMEOUT_MS)
    child.on("error", (error) => done((error as NodeJS.ErrnoException).code === "ENOENT" ? "enoent" : "fail"))
    child.on("close", (code) => done(code === 0 ? "ok" : "fail"))
  })
}

function jpegOk(path: string): boolean {
  let fd: number | undefined
  try {
    const size = statSync(path).size
    if (size < 3 || size > MAX_JPEG) return false
    fd = openSync(path, "r")
    const head = Buffer.alloc(3)
    if (readSync(fd, head, 0, 3, 0) < 3) return false
    return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
  } catch { return false } finally { if (fd !== undefined) closeSync(fd) }
}

function ensureCache(boardDir: string) {
  const dir = join(boardDir, "cache")
  mkdirSync(join(dir, "previews"), { recursive: true })
  const ignore = join(dir, ".gitignore")
  try { if (lstatSync(ignore).isFile()) return } catch { /* write */ }
  writeFileSync(ignore, "*\n")
}

function heifBlob(boardDir: string, sha: string): string | undefined {
  const blob = blobPath(boardDir, sha)
  if (!blob) return
  let fd: number | undefined
  try {
    fd = openSync(blob, "r")
    const head = Buffer.alloc(16)
    const n = readSync(fd, head, 0, 16, 0)
    return isHeif(head.subarray(0, n)) ? blob : undefined
  } catch { return } finally { if (fd !== undefined) closeSync(fd) }
}

function cachedPreview(boardDir: string, sha: string): string | undefined {
  if (!heifBlob(boardDir, sha)) return
  const dest = join(boardDir, "cache", "previews", `${sha}.jpg`)
  try { if (lstatSync(dest).isFile() && jpegOk(dest)) return dest } catch { return }
}

async function convert(boardDir: string, sha: string, tools: PreviewTool[], opts?: { allowWrite?: () => boolean }): Promise<string | undefined> {
  const blob = heifBlob(boardDir, sha)
  if (!blob) return
  const dest = join(boardDir, "cache", "previews", `${sha}.jpg`)
  try { if (lstatSync(dest).isFile() && jpegOk(dest)) return dest } catch { /* convert */ }
  const stage = mkdtempSync(join(tmpdir(), "openboard-preview-"))
  const tmp = join(stage, "out.jpg")
  try {
    for (const tool of tools) {
      rmSync(tmp, { force: true })
      const result = await run(tool.bin, tool.args(blob, tmp))
      if (result === "enoent") continue
      if (result !== "ok" || !jpegOk(tmp)) break
      if (opts?.allowWrite && !opts.allowWrite()) return
      ensureCache(boardDir)
      const staged = join(boardDir, "cache", "previews", `.${sha}.${process.pid}.${randomBytes(6).toString("hex")}.tmp.jpg`)
      let fd: number | undefined
      let closed = false
      try {
        fd = openSync(staged, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
        const buf = readFileSync(tmp)
        let offset = 0
        while (offset < buf.length) {
          const wrote = writeSync(fd, buf, offset, buf.length - offset)
          if (wrote <= 0) throw new Error("short write")
          offset += wrote
        }
        closeSync(fd)
        closed = true
        renameSync(staged, dest)
      } catch {
        rmSync(staged, { force: true })
        return
      } finally { if (fd !== undefined && !closed) closeSync(fd) }
      return dest
    }
  } catch { /* discard */ } finally { rmSync(stage, { recursive: true, force: true }) }
  if (opts?.allowWrite && !opts.allowWrite()) return
  rmSync(dest, { force: true })
  return
}

export function previewPath(boardDir: string, sha: string, tools: PreviewTool[] = DEFAULT_PREVIEW_TOOLS, opts?: { readOnly?: boolean; allowWrite?: () => boolean }): Promise<string | undefined> {
  if (opts?.readOnly) return Promise.resolve(cachedPreview(boardDir, sha))
  const current = inflight.get(sha)
  if (current) return current
  const job = convert(boardDir, sha, tools, opts).finally(() => inflight.delete(sha))
  inflight.set(sha, job)
  return job
}

const secure = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'",
}

export async function servePreview(req: IncomingMessage, res: ServerResponse, boardDir: string, sha: string, tools: PreviewTool[] = DEFAULT_PREVIEW_TOOLS, opts?: { readOnly?: boolean; allowWrite?: () => boolean }): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(sha)) {
    res.writeHead(404, { ...secure, "Cache-Control": "no-store" })
    res.end()
    return
  }
  const path = await previewPath(boardDir, sha, tools, opts)
  if (!path) {
    res.writeHead(404, { ...secure, "Cache-Control": "no-store" })
    res.end()
    return
  }
  const body = readFileSync(path)
  res.writeHead(200, {
    ...secure,
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Type": "image/jpeg",
    "Content-Length": String(body.length),
  })
  if (req.method === "HEAD") { res.end(); return }
  res.end(body)
}
