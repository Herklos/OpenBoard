import { createHash } from "node:crypto"
import { chmodSync, closeSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { createConnection } from "node:net"
import { homedir, userInfo } from "node:os"
import { dirname, isAbsolute, join, sep } from "node:path"
import { acquireLock, LockHeld } from "../../lock.ts"
import { assertHeld, canonical, onMissingStateDir, openStateDir, owned, resolveInstanceStateDir } from "./instance.ts"
import { readRegisteredStateDirs, type RegistryReadOpts } from "./registry-dirs.ts"
import { scanShellLeases } from "./lease-scan.ts"
import { effectiveSandboxDirs } from "../../sandbox.ts"
import { instanceStateKey, processAlive, processStart, readPrivateFile, sameProcessStart, withPrivateStateDir, withStateLock, writePrivateFileAtomic } from "./state.ts"
export type { RegistryReadOpts }
export { readRegisteredStateDirs }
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
export function passwdHome(): string | undefined {
  try { const home = userInfo().homedir; return isAbsolute(home) ? home : undefined } catch { return undefined }
}
function privateOwnedDir(dir: string, create: boolean): string | undefined {
  const check = () => {
    const st = lstatSync(dir)
    if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid)) return undefined
    if ((st.mode & 0o077) !== 0) {
      if (!create) return undefined
      chmodSync(dir, 0o700)
      const again = lstatSync(dir)
      if (again.isSymbolicLink() || !again.isDirectory() || !owned(again.uid) || (again.mode & 0o077) !== 0) return undefined
    }
    return dir
  }
  try { return check() } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT" || !create) return undefined
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
    return check()
  } catch { return undefined }
}
export function safeFallbackSocketDir(create = false, fallbackBase?: string): string | undefined {
  const dir = shortSocketDir(fallbackBase)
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
export function openboardProtectedDirs(env: NodeJS.ProcessEnv, create = false, fallbackBase?: string, registry?: RegistryReadOpts): string[] {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir()
  const xdgState = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? join(env.XDG_STATE_HOME, "openboard") : undefined
  const defaultState = join(home, ".local", "state", "openboard")
  const passwd = passwdHome()
  const dirs = new Set<string>([defaultState, ...(passwd ? [join(passwd, ".local", "state", "openboard")] : []), ...(xdgState ? [xdgState] : [])])
  if (create) {
    for (const d of dirs) { try { mkdirSync(d, { recursive: true, mode: 0o700 }) } catch { /* ignore */ } }
  }
  const sock = safeFallbackSocketDir(create, fallbackBase)
  if (sock) dirs.add(sock)
  for (const extra of readRegisteredStateDirs(registry)) dirs.add(extra)
  return [...dirs]
}
function stableRegistryDir(create = false): string | undefined {
  const home = passwdHome()
  if (!home) return undefined
  const root = join(home, ".local", "state", "openboard")
  if (!privateOwnedDir(root, create)) return undefined
  return privateOwnedDir(join(root, "registry"), create)
}
function coveredByDefault(dir: string): boolean {
  const home = passwdHome()
  if (!home) return false
  const root = canonical(join(home, ".local", "state", "openboard"))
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
const UNSAFE_BOARD = "Refusing an unsafe board binding file."
function readBoardRows(file: string): BoardBinding[] {
  let st: ReturnType<typeof lstatSync>
  try { st = lstatSync(file) } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw new Error(UNSAFE_BOARD) }
  if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) throw new Error(UNSAFE_BOARD)
  let parsed: { version?: unknown; bindings?: unknown }
  try { parsed = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown; bindings?: unknown } } catch { throw new Error(UNSAFE_BOARD) }
  if (parsed.version !== 1 || !Array.isArray(parsed.bindings)) throw new Error(UNSAFE_BOARD)
  return parsed.bindings.map((item) => { const row = item as BoardBinding; if (!item || typeof item !== "object" || typeof row.runtime_id !== "string" || typeof row.pid !== "number" || typeof row.start !== "string" || typeof row.stateDir !== "string") throw new Error(UNSAFE_BOARD); return row })
}
function bindingLive(row: BoardBinding): boolean {
  if (!processAlive(row.pid)) return false
  const start = processStart(row.pid)
  return Boolean(start && sameProcessStart(start, row.start))
}
function holdDir(dir: string): ReturnType<typeof acquireLock> {
  const deadline = Date.now() + 2000
  for (;;) {
    try { return acquireLock(dir) } catch (err) {
      if (!(err instanceof LockHeld) || Date.now() >= deadline) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
}
let registryHeld: string | undefined
export function withRegistryLock<T>(parent: string | undefined, fn: (base: string) => T): T {
  if (registryHeld) {
    const base = parent ? privateOwnedDir(parent, true) : registryHeld
    if (base !== registryHeld) throw new Error("Refusing to proceed: shell lease registry is unavailable.")
    return fn(registryHeld)
  }
  const base = parent ? privateOwnedDir(parent, true) : stableRegistryDir(true)
  const lockDir = base ? privateOwnedDir(join(base, ".registry.lock"), true) : undefined
  if (!base || !lockDir) throw new Error("Refusing to proceed: shell lease registry is unavailable.")
  let lock: ReturnType<typeof holdDir>
  try { lock = holdDir(lockDir) } catch { throw new Error("Refusing to proceed: shell lease registry is unavailable.") }
  registryHeld = base
  try { return fn(base) } finally { registryHeld = undefined; lock.release() }
}

function withBoardBindings<T>(root: string, fn: (rows: BoardBinding[]) => { result: T; rows?: BoardBinding[] }, parent?: string): T {
  const base = parent ? privateOwnedDir(parent, true) : stableRegistryDir(true)
  if (!base) throw new Error("Refusing to start: board state directory cannot be recorded.")
  const dir = join(base, "boards")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0) throw new Error("Refusing an unsafe board binding directory.")
  const lock = holdDir(dir)
  try {
    const file = join(dir, `${instanceStateKey(root)}.json`)
    const out = fn(readBoardRows(file).filter(bindingLive))
    if (out.rows) {
      const tmp = join(dir, `.${instanceStateKey(root)}.${process.pid}.tmp`)
      writeFileSync(tmp, JSON.stringify({ version: 1, bindings: out.rows }) + "\n", { mode: 0o600 })
      renameSync(tmp, file)
    }
    return out.result
  } finally { lock.release() }
}

export function bindBoardStateDir(root: string, opts: { stateDir?: string; runtimeId: string; env?: NodeJS.ProcessEnv; registryParent?: string }): void {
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
  }, opts.registryParent)
}

export function releaseBoardStateDir(root: string, runtimeId: string): void {
  try {
    withBoardBindings(root, (rows) => ({ result: undefined, rows: rows.filter((row) => row.runtime_id !== runtimeId) }))
  } catch { return }
}

function covers(list: readonly string[], dir: string): boolean {
  return list.some((p) => dir === p || dir.startsWith(p + sep))
}

type ShellLease = { pid: number; start: string; protected: string[]; readDenied: string[] }

const shellReleases = new Set<() => void>()
let shellExitHooked = false

function shellDir(create: boolean, parent?: string): { ok: boolean; dir?: string } {
  const base = parent ?? stableRegistryDir(create)
  if (!base) return { ok: false }
  const dir = join(base, "shells")
  try {
    const st = lstatSync(dir)
    const safe = !st.isSymbolicLink() && st.isDirectory() && owned(st.uid) && (st.mode & 0o077) === 0
    return safe ? { ok: true, dir } : { ok: false }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { ok: false }
    if (!create) return { ok: false }
    return privateOwnedDir(dir, true) ? { ok: true, dir } : { ok: false }
  }
}

export function liveShellLeases(parent?: string): ShellLease[] {
  const placed = shellDir(false, parent)
  if (!placed.ok) throw new Error("Refusing to enable pairing: shell lease registry is unavailable.")
  if (!placed.dir) return []
  return scanShellLeases(placed.dir)
}

export function recordActiveShell(protectedDirs: readonly string[], readDeniedDirs: readonly string[], parent?: string): () => void {
  const placed = shellDir(true, parent)
  if (!placed.ok || !placed.dir) throw new Error("Refusing to launch shell: shell lease registry is unavailable.")
  const dir = placed.dir
  const canon = (list: readonly string[]) => (process.platform === "darwin" ? list : effectiveSandboxDirs(list)).map((item) => { try { return canonical(item) } catch { return item } })
  const lease: ShellLease = { pid: process.pid, start: processStart(process.pid) ?? "unknown", protected: canon(protectedDirs), readDenied: canon(readDeniedDirs) }
  const file = join(dir, `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  try { writeFileSync(file, JSON.stringify(lease) + "\n", { mode: 0o600 }) } catch { throw new Error("Refusing to launch shell: shell lease registry is unavailable.") }
  let released = false
  const release = () => {
    if (released) return
    released = true
    shellReleases.delete(release)
    try { unlinkSync(file) } catch { /* gone */ }
  }
  shellReleases.add(release)
  if (!shellExitHooked) { shellExitHooked = true; process.on("exit", () => { for (const fn of [...shellReleases]) fn() }) }
  return release
}

export function acquireShellLease<T>(build: () => { protectedDirs: readonly string[]; readDeniedDirs: readonly string[]; value: T }, parent?: string): { value: T; release: () => void } {
  return withRegistryLock(parent, () => { const built = build(); return { value: built.value, release: recordActiveShell(built.protectedDirs, built.readDeniedDirs, parent) } })
}

export { createShellLeaseTracker } from "./shell-lease.ts"

export function ensurePairingStateDir(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv; registryParent?: string }): void {
  let dir: string
  try { dir = canonical(resolveInstanceStateDir(root, opts)) } catch { return }
  if (coveredByDefault(dir)) { registerStateDir(dir, opts?.registryParent); return }
  withRegistryLock(opts?.registryParent, (base) => {
    withPrivateStateDir(root, opts, (opened) => { dir = canonical(opened.dir) })
    if (!registerStateDir(dir, base)) throw new Error("Refusing to enable pairing: custom state directory is not registered with the write guard.")
    if (liveShellLeases(base).some((lease) => !covers(lease.protected, dir) || !covers(lease.readDenied, dir)))
      throw new Error("Refusing to enable pairing: active sandboxed shells must drain before using a newly registered state directory.")
  })
}

export function shortSocketDir(fallbackBase?: string): string {
  const uid = process.getuid?.() ?? 0
  return join(canonTmp(fallbackBase ?? "/tmp"), `ob-p-${uid}`)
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

function readWebRuntimeAt(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): { record: WebRuntimeRecord; stateDir: string } | undefined {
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

export function liveBoundStateDirs(root: string): string[] {
  const base = stableRegistryDir(false)
  if (!base) return []
  return readBoardRows(join(base, "boards", `${instanceStateKey(root)}.json`)).filter(bindingLive).map((row) => row.stateDir)
}

export function readWebRuntime(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): { record: WebRuntimeRecord; stateDir: string } | undefined {
  if (opts?.stateDir !== undefined) return readWebRuntimeAt(root, opts)
  try { const local = readWebRuntimeAt(root, { env: opts?.env }); if (local) return local } catch { /* the default directory can miss a listener started elsewhere */ }
  let bound: string[]
  try { bound = liveBoundStateDirs(root) } catch { return }
  for (const stateDir of bound) {
    let resolved: string
    try { resolved = resolveInstanceStateDir(root, { stateDir, env: opts?.env }) } catch { continue }
    try { const found = readWebRuntimeAt(root, { stateDir: resolved, env: opts?.env }); if (found) return found } catch { /* try the next live binding */ }
  }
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

function assertStateDirMayReturn(dir: string, create: () => boolean): boolean {
  let canon: string
  try { canon = canonical(dir) } catch { return create() }
  if (coveredByDefault(canon)) return create()
  return withRegistryLock(undefined, (base) => {
    if (!registerStateDir(canon, base)) throw new Error("Refusing to enable pairing: custom state directory is not registered with the write guard.")
    if (liveShellLeases(base).some((lease) => !covers(lease.protected, canon) || !covers(lease.readDenied, canon)))
      throw new Error("Refusing to enable pairing: active sandboxed shells must drain before using a newly registered state directory.")
    return create()
  })
}
onMissingStateDir(assertStateDirMayReturn)
