import { createHash } from "node:crypto"
import { chmodSync, closeSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { createConnection } from "node:net"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, sep } from "node:path"
import { acquireLock, LockHeld } from "../../lock.ts"
import { assertHeld, canonical, openStateDir, owned, resolveInstanceStateDir } from "./instance.ts"
import { instanceStateKey, processAlive, processStart, readPrivateFile, sameProcessStart, withPrivateStateDir, withStateLock, writePrivateFileAtomic } from "./state.ts"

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
  if (sock) dirs.add(sock)
  for (const extra of readRegisteredStateDirs()) dirs.add(extra)
  return [...dirs]
}

function stableRegistryDir(create = false): string | undefined {
  const dir = join(homedir(), ".local", "state", "openboard", "registry")
  const safe = () => {
    const st = lstatSync(dir)
    return !st.isSymbolicLink() && st.isDirectory() && owned(st.uid) && (st.mode & 0o077) === 0
  }
  try { if (safe()) return dir; return undefined } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" || !create) return undefined
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    return safe() ? dir : undefined
  } catch { return undefined }
}

function coveredByDefault(dir: string): boolean {
  const root = join(homedir(), ".local", "state", "openboard")
  return dir === root || dir.startsWith(root + sep)
}

export function registerStateDir(stateDir: string, parent?: string): boolean {
  if (!stateDir || !isAbsolute(stateDir) || /[\0\r\n]/.test(stateDir)) return false
  const base = parent ?? stableRegistryDir(true)
  if (!base) return false
  const regDir = join(base, "dirs")
  try {
    mkdirSync(regDir, { recursive: true, mode: 0o700 })
    const st = lstatSync(regDir)
    if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0) return false
    const key = createHash("sha256").update(stateDir, "utf8").digest("hex").slice(0, 16)
    const target = join(regDir, `${key}.txt`)
    const tmp = join(regDir, `.${key}.${process.pid}.tmp`)
    writeFileSync(tmp, JSON.stringify({ dir: stateDir }) + "\n", { mode: 0o600 })
    renameSync(tmp, target)
    return true
  } catch { return false }
}

type BoardBinding = { runtime_id: string; pid: number; start: string; stateDir: string }

function readBoardRows(file: string): BoardBinding[] {
  try {
    const st = lstatSync(file)
    if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) return []
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; bindings?: unknown }
    if (parsed.version !== 1 || !Array.isArray(parsed.bindings)) return []
    return parsed.bindings.filter((item): item is BoardBinding => Boolean(item && typeof item === "object" && typeof item.runtime_id === "string" && typeof item.pid === "number" && typeof item.start === "string" && typeof item.stateDir === "string"))
  } catch { return [] }
}

function bindingLive(row: BoardBinding): boolean {
  if (!processAlive(row.pid)) return false
  const start = processStart(row.pid)
  return Boolean(start && sameProcessStart(start, row.start))
}

function withBoardBindings<T>(root: string, fn: (rows: BoardBinding[]) => { result: T; rows?: BoardBinding[] }): T {
  const base = stableRegistryDir(true)
  if (!base) throw new Error("Refusing to start: board state directory cannot be recorded.")
  const dir = join(base, "boards")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0) throw new Error("Refusing an unsafe board binding directory.")
  const deadline = Date.now() + 2000
  let lock: ReturnType<typeof acquireLock> | undefined
  for (;;) {
    try { lock = acquireLock(dir); break }
    catch (err) {
      if (!(err instanceof LockHeld) || Date.now() >= deadline) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  try {
    const file = join(dir, `${instanceStateKey(root)}.json`)
    const out = fn(readBoardRows(file).filter(bindingLive))
    if (out.rows) {
      const tmp = join(dir, `.${instanceStateKey(root)}.${process.pid}.tmp`)
      writeFileSync(tmp, JSON.stringify({ version: 1, bindings: out.rows }) + "\n", { mode: 0o600 })
      renameSync(tmp, file)
    }
    return out.result
  } finally { lock!.release() }
}

export function bindBoardStateDir(root: string, opts: { stateDir?: string; runtimeId: string; env?: NodeJS.ProcessEnv }): void {
  let dir: string
  try { dir = resolveInstanceStateDir(root, opts) } catch { return }
  const canon = canonical(dir)
  withBoardBindings(root, (rows) => {
    const others = rows.filter((row) => row.runtime_id !== opts.runtimeId)
    for (const row of others) {
      if (canonical(row.stateDir) !== canon) throw new Error("Refusing to start with a conflicting state directory.")
    }
    others.push({ runtime_id: opts.runtimeId, pid: process.pid, start: processStart(process.pid) ?? "unknown", stateDir: dir })
    return { result: undefined, rows: others }
  })
}

export function releaseBoardStateDir(root: string, runtimeId: string): void {
  try {
    withBoardBindings(root, (rows) => ({ result: undefined, rows: rows.filter((row) => row.runtime_id !== runtimeId) }))
  } catch { return }
}

export function ensurePairingStateDir(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): void {
  let dir: string
  try { dir = resolveInstanceStateDir(root, opts) } catch { return }
  if (coveredByDefault(dir)) {
    registerStateDir(dir)
    return
  }
  if (!registerStateDir(dir)) throw new Error("Refusing to enable pairing: custom state directory is not registered with the write guard.")
}

function readRegisteredStateDirs(): string[] {
  const base = stableRegistryDir(false)
  if (!base) return []
  const regDir = join(base, "dirs")
  try {
    const st = lstatSync(regDir)
    if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0) return []
    const out: string[] = []
    for (const name of readdirSync(regDir)) {
      if (!name.endsWith(".txt")) continue
      const entry = join(regDir, name)
      try {
        const fst = lstatSync(entry)
        if (fst.isSymbolicLink() || !fst.isFile() || !owned(fst.uid)) continue
        const raw = readFileSync(entry, "utf8")
        let dir = ""
        try {
          const parsed = JSON.parse(raw) as { dir?: unknown }
          if (parsed && typeof parsed === "object" && typeof parsed.dir === "string") dir = parsed.dir
        } catch { dir = "" }
        if (!dir) dir = raw.replace(/\r?\n$/, "")
        if (!dir || !isAbsolute(dir)) continue
        const dst = lstatSync(dir)
        if (!dst.isSymbolicLink() && dst.isDirectory() && owned(dst.uid)) out.push(dir)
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
      let unregistered = false
      withStateLock(root, opts, (ctx) => {
        if (!registerStateDir(ctx.dir) && !coveredByDefault(ctx.dir)) { unregistered = true; return }
        const file = join(ctx.dir, `${ctx.key}.web.json`)
        const existing = parseRuntimeList(readPrivateFile(file)).filter((r) => r.runtime_id !== record.runtime_id && processAlive(r.pid))
        existing.push({ version: 1, ...record, started_at: new Date().toISOString() })
        writePrivateFileAtomic(ctx, file, JSON.stringify({ version: 2, records: existing }) + "\n")
      })
      if (unregistered) {
        opts?.warn?.("pairing discovery unavailable: custom state directory is not registered with the write guard")
        return
      }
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
    for (let i = 0; i < records.length; i++) {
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
