import { chmodSync, lstatSync, realpathSync, unlinkSync } from "node:fs"
import { dirname, resolve } from "node:path"
import type { Server } from "node:http"

export type BoundWebListener = {
  unixSocket: boolean
  path?: string
  cleanup: () => void
}

function owned(uid: number): boolean {
  const self = process.getuid?.()
  return self === undefined || uid === self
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
}

function resolveSocketPath(socketPath: string): string {
  if (!socketPath || socketPath.includes("\0") || socketPath.endsWith("/"))
    throw new Error("Unix socket path must be a non-empty absolute path without NUL or a trailing slash")
  return resolve(socketPath)
}

function unlinkOwnedSocket(path: string): void {
  let st
  try { st = lstatSync(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  if (st.isSymbolicLink()) throw new Error(`Refusing to replace a symlinked Unix socket path: ${path}`)
  if (!st.isSocket()) throw new Error(`Refusing to unlink a non-socket path for the web listener: ${path}`)
  if (!owned(st.uid)) throw new Error(`Refusing to unlink a Unix socket owned by another user: ${path}`)
  unlinkSync(path)
}

export async function bindWebListener(server: Server, opts: { port: number; host: string; socketPath?: string }): Promise<BoundWebListener> {
  const raw = opts.socketPath
  if (!raw) {
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject)
      server.listen(opts.port, opts.host, () => resolveListen())
    })
    return { unixSocket: false, cleanup: () => {} }
  }
  const resolved = resolveSocketPath(raw)
  assertPrivateParent(dirname(resolved))
  unlinkOwnedSocket(resolved)
  const prev = process.umask(0o177)
  try {
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject)
      server.listen(resolved, () => resolveListen())
    })
  } finally { process.umask(prev) }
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
  }
}
