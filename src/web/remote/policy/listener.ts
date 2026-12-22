import { randomUUID } from "node:crypto"
import { chmodSync, closeSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs"
import { createConnection } from "node:net"
import { dirname, join, resolve, sep } from "node:path"
import type { Server } from "node:http"
import { liveShellLeases, openboardProtectedDirs, withRegistryLock } from "../pair-runtime.ts"

export type BoundWebListener = {
  unixSocket: boolean
  path?: string
  cleanup: () => void
  close: (server: Server) => Promise<void>
}

type SocketIdentity = { path: string; dev: number; ino: number }
type LockIdentity = { dev: number; ino: number }

function owned(uid: number): boolean {
  const self = process.getuid?.()
  return self === undefined || uid === self
}

function assertAncestor(path: string): void {
  let st
  try { st = lstatSync(path) }
  catch { throw new Error(`Unix socket ancestor is missing: ${path}`) }
  if (st.isSymbolicLink()) throw new Error(`Unix socket ancestor must not be a symlink: ${path}`)
  if (!st.isDirectory()) throw new Error(`Unix socket ancestor is not a directory: ${path}`)
  if (!(owned(st.uid) || st.uid === 0)) throw new Error(`Unix socket ancestor must be owned by the current user or root: ${path}`)
  const stickyRoot = st.uid === 0 && (st.mode & 0o1000) !== 0
  if ((st.mode & 0o022) !== 0 && !stickyRoot) throw new Error(`Unix socket ancestor must not be group/world-writable: ${path}`)
}

function assertPrivateParent(parent: string): void {
  let st
  try { st = lstatSync(parent) }
  catch { throw new Error(`Unix socket parent directory is missing: ${parent}`) }
  if (st.isSymbolicLink()) throw new Error(`Unix socket parent must not be a symlink: ${parent}`)
  if (!st.isDirectory()) throw new Error(`Unix socket parent is not a directory: ${parent}`)
  if (!owned(st.uid)) throw new Error(`Unix socket parent must be owned by the current user: ${parent}`)
  if ((st.mode & 0o077) !== 0) throw new Error(`Unix socket parent must be private (mode & 0o077 === 0): ${parent}`)
  let real: string
  try { real = realpathSync(parent) }
  catch { throw new Error(`Unix socket parent is not resolvable: ${parent}`) }
  if (real !== parent) throw new Error(`Unix socket parent resolves through a symlink: ${parent}`)
  let cur = dirname(parent)
  for (;;) {
    assertAncestor(cur)
    const next = dirname(cur)
    if (next === cur) break
    cur = next
  }
}

function assertProtectedDir(parent: string, registryParent?: string): void {
  const protectedDirs = openboardProtectedDirs(process.env, false, undefined, registryParent ? { parent: registryParent } : undefined)
  for (const entry of protectedDirs) {
    let dir: string
    try { dir = realpathSync(entry) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue
      throw error
    }
    if (parent === dir || parent.startsWith(dir + sep)) return
  }
  throw new Error(`Unix socket parent must live inside a sandbox-protected OpenBoard state directory: ${parent}`)
}

function assertShellLeaseCovers(parent: string, registryParent?: string): void {
  withRegistryLock(registryParent, (base) => {
    try { lstatSync(join(base, "shells")) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return
      throw new Error("Refusing to bind a Unix socket: shell lease registry is unavailable.")
    }
    const covers = (list: readonly string[]) => list.some((dir) => parent === dir || parent.startsWith(dir + sep))
    if (liveShellLeases(base).some((lease) => !covers(lease.protected) || !covers(lease.readDenied)))
      throw new Error(`Refusing to bind a Unix socket outside an active shell lease: ${parent}`)
  })
}

function resolveSocketPath(socketPath: string): string {
  if (!socketPath || socketPath.includes("\0") || socketPath.endsWith("/"))
    throw new Error("Unix socket path must be a non-empty absolute path without NUL or a trailing slash")
  return resolve(socketPath)
}

function probeActiveSocket(path: string): Promise<boolean> {
  return new Promise((resolveProbe) => {
    const socket = createConnection(path)
    const timer = setTimeout(() => { socket.destroy(); resolveProbe(true) }, 200)
    socket.once("connect", () => { clearTimeout(timer); socket.destroy(); resolveProbe(true) })
    socket.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolveProbe(!(error.code === "ECONNREFUSED" || error.code === "ENOENT"))
    })
  })
}

async function unlinkOwnedSocket(path: string): Promise<void> {
  let st
  try { st = lstatSync(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  if (st.isSymbolicLink()) throw new Error(`Refusing to replace a symlinked Unix socket path: ${path}`)
  if (!st.isSocket()) throw new Error(`Refusing to unlink a non-socket path for the web listener: ${path}`)
  if (!owned(st.uid)) throw new Error(`Refusing to unlink a Unix socket owned by another user: ${path}`)
  const probed = { path, dev: st.dev, ino: st.ino }
  if (await probeActiveSocket(path)) throw new Error(`Refusing to replace an active Unix socket: ${path}`)
  if (!sameIdentity(path, probed)) throw new Error(`Refusing to unlink a Unix socket that changed during probe: ${path}`)
  unlinkSync(path)
}

function sameLockFile(path: string, id: LockIdentity): boolean {
  let cur
  try { cur = lstatSync(path) }
  catch { return false }
  return !cur.isSymbolicLink() && cur.isFile() && cur.dev === id.dev && cur.ino === id.ino
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM" }
}

function lockIsStale(lockPath: string, st: { mtimeMs: number; size: number }): boolean {
  let pid = Number.NaN
  try { pid = Number(readFileSync(lockPath, "utf8").split("\n")[0]) } catch { /* unread */ }
  if (Number.isSafeInteger(pid) && pid > 0) return !pidAlive(pid)
  return st.size === 0 && Date.now() - st.mtimeMs > 5000
}

function eexist(): NodeJS.ErrnoException {
  const error = new Error("EEXIST") as NodeJS.ErrnoException
  error.code = "EEXIST"
  return error
}

/** Claim `slot`, chaining through a stale holder so a crashed taker cannot block the next one. */
function claimTake(candidate: string, slot: string, depth: number): boolean {
  if (depth > 8) return false
  try { linkSync(candidate, slot); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
  let st
  try { st = lstatSync(slot) }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" && claimTake(candidate, slot, depth + 1) }
  if (st.isSymbolicLink() || !st.isFile() || !lockIsStale(slot, st)) return false
  const nested = `${slot}.take-${st.dev}-${st.ino}`
  if (!claimTake(candidate, nested, depth + 1)) return false
  if (!sameLockFile(slot, { dev: st.dev, ino: st.ino })) return false
  try { renameSync(nested, slot); return true } catch { return false }
}

function claimLock(candidate: string, lockPath: string): boolean {
  try { linkSync(candidate, lockPath); return true }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
  let st
  try { st = lstatSync(lockPath) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false
    try { linkSync(candidate, lockPath); return true } catch (again) { if ((again as NodeJS.ErrnoException).code !== "EEXIST") throw again; return false }
  }
  if (st.isSymbolicLink() || !st.isFile() || !lockIsStale(lockPath, st)) return false
  const stale = { dev: st.dev, ino: st.ino }
  const slot = `${lockPath}.take-${stale.dev}-${stale.ino}`
  if (!claimTake(candidate, slot, 0)) return false
  if (!sameLockFile(lockPath, stale)) {
    try {
      const mine = lstatSync(candidate)
      if (sameLockFile(slot, { dev: mine.dev, ino: mine.ino })) unlinkSync(slot)
    } catch { /* gone */ }
    return false
  }
  try {
    renameSync(candidate, lockPath)
    try { unlinkSync(slot) } catch { /* leftover name */ }
    return true
  } catch { return false }
}

/** Exclusive bind lock with ownership-aware release and crash-recoverable stale takeover. */
export async function withSocketBindLock<T>(resolved: string, body: () => Promise<T>): Promise<T> {
  const lockPath = `${resolved}.lock`
  const deadline = Date.now() + 2000
  for (;;) {
    const candidate = `${lockPath}.${process.pid}.${randomUUID()}`
    let fd: number | undefined
    let id: LockIdentity | undefined
    try {
      fd = openSync(candidate, "wx", 0o600)
      const st = fstatSync(fd)
      id = { dev: st.dev, ino: st.ino }
      writeSync(fd, `${process.pid}\n${randomUUID()}\n`)
      if (!claimLock(candidate, lockPath)) throw eexist()
      try { return await body() }
      finally { if (id && sameLockFile(lockPath, id)) { try { unlinkSync(lockPath) } catch { /* gone */ } } }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      if (Date.now() > deadline) throw error
      await new Promise((r) => setTimeout(r, 5))
    } finally {
      if (fd !== undefined) try { closeSync(fd) } catch { /* closed */ }
      try { unlinkSync(candidate) } catch { /* renamed or gone */ }
    }
  }
}

function sameIdentity(path: string, identity: SocketIdentity): boolean {
  let cur
  try { cur = lstatSync(path) }
  catch { return false }
  return !cur.isSymbolicLink() && cur.isSocket() && cur.dev === identity.dev && cur.ino === identity.ino
}

async function closeUnixServer(server: Server, identity: SocketIdentity): Promise<void> {
  await withSocketBindLock(identity.path, async () => {
    let parked: string | undefined
    if (!sameIdentity(identity.path, identity)) {
      let cur
      try { cur = lstatSync(identity.path) } catch { cur = undefined }
      if (cur) {
        parked = `${identity.path}.ob-close-${process.pid}`
        renameSync(identity.path, parked)
      }
    }
    try {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        server.closeAllConnections?.()
      })
    } finally {
      if (!parked) return
      let free = false
      try { lstatSync(identity.path) } catch (error) { free = (error as NodeJS.ErrnoException).code === "ENOENT" }
      if (free) { try { renameSync(parked, identity.path) } catch { /* gone */ } }
      else { try { unlinkSync(parked) } catch { /* gone */ } }
    }
  })
}

export async function bindWebListener(server: Server, opts: { port: number; host: string; socketPath?: string; registryParent?: string }): Promise<BoundWebListener> {
  const raw = opts.socketPath
  if (!raw) {
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject)
      server.listen(opts.port, opts.host, () => resolveListen())
    })
    return {
      unixSocket: false,
      cleanup: () => {},
      close: (listening) => new Promise<void>((resolveClose) => {
        listening.close(() => resolveClose())
        listening.closeAllConnections?.()
      }),
    }
  }
  const resolved = resolveSocketPath(raw)
  const parent = dirname(resolved)
  assertPrivateParent(parent)
  assertProtectedDir(parent, opts.registryParent)
  assertShellLeaseCovers(parent, opts.registryParent)
  return withSocketBindLock(resolved, async () => {
    await unlinkOwnedSocket(resolved)
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject)
      server.listen(resolved, () => resolveListen())
    })
    chmodSync(resolved, 0o600)
    const st = lstatSync(resolved)
    if (st.isSymbolicLink()) throw new Error(`Bound Unix socket must not be a symlink: ${resolved}`)
    if (!st.isSocket()) throw new Error(`Bound path is not a Unix socket: ${resolved}`)
    if (!owned(st.uid)) throw new Error(`Bound Unix socket must be owned by the current user: ${resolved}`)
    if ((st.mode & 0o077) !== 0) throw new Error(`Bound Unix socket must be private: ${resolved}`)
    const identity = { path: resolved, dev: st.dev, ino: st.ino }
    return {
      unixSocket: true,
      path: resolved,
      cleanup() {
        let cur
        try { cur = lstatSync(identity.path) }
        catch { return }
        if (cur.isSymbolicLink() || !cur.isSocket() || !owned(cur.uid)) return
        if (cur.dev !== identity.dev || cur.ino !== identity.ino) return
        try { unlinkSync(identity.path) } catch { /* gone */ }
      },
      close: (listening) => closeUnixServer(listening, identity),
    }
  })
}
