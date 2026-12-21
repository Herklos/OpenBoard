import { closeSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs"
import { createConnection } from "node:net"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { assertHeld, openStateDir, owned } from "./instance.ts"
import { LockHeld, processAlive, readPrivateFile, withPrivateStateDir, withStateLock, writePrivateFileAtomic } from "./state.ts"

export type WebRuntimeRecord = {
  version: 1
  runtime_id: string
  pid: number
  host: string
  port: number
  token: string
  socket?: string
  socket_error?: string
  started_at: string
}

function canonTmp(dir: string): string {
  try { return realpathSync(dir) } catch { return dir }
}

export function safeFallbackSocketDir(create = false): string | undefined {
  const dir = shortSocketDir()
  try {
    const st = lstatSync(dir)
    if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0) return undefined
    return dir
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return undefined
    if (!create) return dir
    try { mkdirSync(dir, { mode: 0o700 }); return dir } catch { return undefined }
  }
}

export function openboardProtectedDirs(env: NodeJS.ProcessEnv, create = false): string[] {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir()
  const xdgState = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? join(env.XDG_STATE_HOME, "openboard") : undefined
  const defaultState = join(home, ".local", "state", "openboard")
  const dirs = new Set<string>([defaultState, ...(xdgState ? [xdgState] : [])])
  if (create) {
    for (const d of dirs) { try { mkdirSync(d, { recursive: true, mode: 0o700 }) } catch { /* ignore */ } }
  }
  const sock = safeFallbackSocketDir(create)
  if (sock) {
    dirs.add(sock)
    for (const extra of readRegisteredStateDirs(sock)) dirs.add(extra)
  }
  return [...dirs]
}

function registerStateDir(stateDir: string): void {
  const sock = safeFallbackSocketDir(true)
  if (!sock) return
  const regFile = join(sock, "state-dirs.json")
  try {
    let entries: { dir: string; pid: number }[] = []
    try {
      const st = lstatSync(regFile)
      if (!st.isSymbolicLink() && st.isFile() && owned(st.uid)) {
        const parsed = JSON.parse(readFileSync(regFile, "utf8")) as unknown
        if (Array.isArray(parsed)) entries = parsed.filter((e): e is { dir: string; pid: number } => Boolean(e && typeof e.dir === "string" && typeof e.pid === "number" && processAlive(e.pid)))
      }
    } catch { /* fresh */ }
    if (!entries.some((e) => e.dir === stateDir && e.pid === process.pid)) entries.push({ dir: stateDir, pid: process.pid })
    writeFileSync(regFile, JSON.stringify(entries) + "\n", { mode: 0o600 })
  } catch { /* best-effort registry */ }
}

function readRegisteredStateDirs(sockDir: string): string[] {
  const regFile = join(sockDir, "state-dirs.json")
  try {
    const st = lstatSync(regFile)
    if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) return []
    const parsed = JSON.parse(readFileSync(regFile, "utf8")) as unknown
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    for (const e of parsed) {
      if (!e || typeof e.dir !== "string" || typeof e.pid !== "number" || !processAlive(e.pid)) continue
      try {
        const dst = lstatSync(e.dir)
        if (!dst.isSymbolicLink() && dst.isDirectory() && owned(dst.uid)) out.push(e.dir)
      } catch { /* gone */ }
    }
    return out
  } catch { return [] }
}

export function shortSocketDir(): string {
  const uid = process.getuid?.() ?? 0
  return join(canonTmp("/tmp"), `ob-p-${uid}`)
}

export function isPrivateSocket(socketPath: string, stateDir: string): boolean {
  const parent = dirname(socketPath)
  const fallbackDir = shortSocketDir()
  if (parent !== stateDir && parent !== fallbackDir) return false
  try {
    if (parent === fallbackDir) {
      const pst = lstatSync(parent)
      if (!pst.isDirectory() || !owned(pst.uid) || (pst.mode & 0o077) !== 0) return false
    }
    const st = lstatSync(socketPath)
    return st.isSocket() && owned(st.uid) && (st.mode & 0o077) === 0
  } catch { return false }
}

export function probeUnixSocket(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection(socketPath)
    const done = (alive: boolean) => { sock.removeAllListeners(); sock.destroy(); resolve(alive) }
    sock.setTimeout(200, () => done(false))
    sock.once("connect", () => done(true))
    sock.once("error", () => done(false))
  })
}

function parseRuntimeList(raw: string | undefined): WebRuntimeRecord[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; records?: unknown }
    const list = parsed.version === 2 && Array.isArray(parsed.records) ? parsed.records : parsed.version === 1 ? [parsed] : []
    return list.filter((item): item is WebRuntimeRecord =>
      Boolean(item && typeof item === "object" && typeof item.runtime_id === "string" && typeof item.pid === "number" && typeof item.host === "string" && typeof item.port === "number" && typeof item.token === "string"),
    )
  } catch { return [] }
}

export function writeWebRuntime(root: string, record: Omit<WebRuntimeRecord, "version" | "started_at">, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv; warn?: (msg: string) => void }): void {
  let lastErr: unknown
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      withStateLock(root, opts, (ctx) => {
        const file = join(ctx.dir, `${ctx.key}.web.json`)
        const existing = parseRuntimeList(readPrivateFile(file)).filter((r) => r.runtime_id !== record.runtime_id && processAlive(r.pid))
        existing.push({ version: 1, ...record, started_at: new Date().toISOString() })
        writePrivateFileAtomic(ctx, file, JSON.stringify({ version: 2, records: existing }) + "\n")
        registerStateDir(ctx.dir)
      })
      return
    } catch (err) {
      lastErr = err
      if (!(err instanceof LockHeld) || attempt === 3) break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1))
    }
  }
  opts?.warn?.(`pairing discovery unavailable: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`)
}

export function removeWebRuntime(root: string, runtimeId: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): void {
  try {
    withStateLock(root, opts, (ctx) => {
      const file = join(ctx.dir, `${ctx.key}.web.json`)
      const remaining = parseRuntimeList(readPrivateFile(file)).filter((r) => r.runtime_id !== runtimeId && processAlive(r.pid))
      if (!remaining.length) unlinkSync(file)
      else writePrivateFileAtomic(ctx, file, JSON.stringify({ version: 2, records: remaining }) + "\n")
    })
  } catch { /* best effort cleanup */ }
}

export function readWebRuntime(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): { record: WebRuntimeRecord; stateDir: string } | undefined {
  return withPrivateStateDir(root, opts, (ctx) => {
    const records = parseRuntimeList(readPrivateFile(join(ctx.dir, `${ctx.key}.web.json`)))
    let fallback: WebRuntimeRecord | undefined
    for (let i = records.length - 1; i >= 0; i--) {
      const rec = records[i]!
      if (!processAlive(rec.pid)) continue
      if (typeof rec.socket === "string" && isPrivateSocket(rec.socket, ctx.dir)) return { record: rec, stateDir: ctx.dir }
      if (!fallback) fallback = rec
    }
    return fallback ? { record: fallback, stateDir: ctx.dir } : undefined
  })
}

export function resolvePairSocketPath(opts: { root: string; stateDir?: string; runtimeId: string; maxBytes: number }): { path?: string; error?: string } {
  let path: string | undefined
  let error: string | undefined
  try {
    withPrivateStateDir(opts.root, { stateDir: opts.stateDir }, (ctx) => {
      const name = `${opts.runtimeId.slice(0, 12)}.sock`
      const candidate = join(ctx.dir, name)
      if (Buffer.byteLength(candidate) <= opts.maxBytes) { path = candidate; return }
      const fallback = shortSocketDir()
      const fd = openStateDir(fallback)
      try { assertHeld(fallback, fd, opts.root) } finally { closeSync(fd) }
      const shortPath = join(fallback, name)
      if (Buffer.byteLength(shortPath) <= opts.maxBytes) path = shortPath
      else error = `pairing socket path exceeds ${opts.maxBytes} bytes`
    })
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  return path ? { path } : { error: error ?? "could not resolve private pairing socket path" }
}

export function isPrimaryRuntime(root: string, runtimeId: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): boolean {
  try {
    const found = readWebRuntime(root, opts)
    return !found || found.record.runtime_id === runtimeId
  } catch { return true }
}
