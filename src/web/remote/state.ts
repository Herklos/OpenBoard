import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, truncateSync, unlinkSync, writeSync } from "node:fs"
import { basename, join } from "node:path"
import { acquireLock, LockHeld, processAlive, processStart, sameProcessStart } from "../../lock.ts"
import { assertHeld, assertPublishDir, canonical, openStateDir, owned, resolveInstanceStateDir } from "./instance.ts"

export type PrivateStateCtx = { dir: string; dirFd: number; key: string; assertPublish: () => void }

const LOCK_WAIT_MS = 2000
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4))

export { LockHeld, processAlive, processStart, sameProcessStart }

export class PostRenameSyncError extends Error {
  constructor(cause?: unknown) {
    super("State file was renamed, but directory sync failed.", { cause })
    this.name = "PostRenameSyncError"
  }
}

export function instanceStateKey(root: string): string {
  return createHash("sha256").update(canonical(root)).digest("hex")
}

export function withPrivateStateDir<T>(
  root: string,
  opts: { stateDir?: string; env?: NodeJS.ProcessEnv } | undefined,
  fn: (ctx: PrivateStateCtx) => T,
): T {
  const dir = resolveInstanceStateDir(root, opts)
  const dirFd = openStateDir(dir)
  try {
    assertHeld(dir, dirFd, root)
    return fn({ dir, dirFd, key: instanceStateKey(root), assertPublish: () => assertPublishDir(dir, dirFd, root) })
  } finally { closeSync(dirFd) }
}

export function readPrivateFile(file: string): string | undefined {
  let fd: number
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || !owned(st.uid) || (st.mode & 0o077) !== 0)
      throw new Error("Refusing a private state file that other users can access.")
    return readFileSync(fd, "utf8")
  } finally { closeSync(fd) }
}

function writePrivateTmp(dir: string, name: string, content: string): string {
  const tmp = join(dir, `.${name}.${randomBytes(6).toString("hex")}.tmp`)
  const buf = Buffer.from(content, "utf8")
  const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
  let closed = false
  try {
    fchmodSync(fd, 0o600)
    let offset = 0
    while (offset < buf.length) {
      const wrote = writeSync(fd, buf, offset, buf.length - offset)
      if (wrote <= 0) throw new Error("short write")
      offset += wrote
    }
    fsyncSync(fd)
    closeSync(fd)
    closed = true
    return tmp
  } catch (error) {
    if (!closed) try { closeSync(fd) } catch { /* closed */ }
    try { unlinkSync(tmp) } catch { /* gone */ }
    throw error
  }
}

export function writePrivateFileAtomic(ctx: PrivateStateCtx, file: string, content: string, syncDir: (fd: number) => void = fsyncSync): void {
  ctx.assertPublish()
  const prev = readPrivateFile(file)
  const tmp = writePrivateTmp(ctx.dir, basename(file), content)
  try {
    ctx.assertPublish()
    try {
      const st = lstatSync(file)
      if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) throw new Error("Refusing to overwrite an unsafe state file.")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    renameSync(tmp, file)
    try { syncDir(ctx.dirFd) } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EINVAL" && code !== "EBADF" && code !== "EROFS" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") {
        try {
          if (prev !== undefined) {
            const rb = writePrivateTmp(ctx.dir, basename(file), prev)
            try { renameSync(rb, file) } catch (rbErr) { try { unlinkSync(rb) } catch { /* gone */ } throw rbErr }
          } else {
            unlinkSync(file)
          }
        } catch { /* best-effort rollback */ }
        throw new PostRenameSyncError(error)
      }
    }
  } catch (error) {
    try { unlinkSync(tmp) } catch { /* gone */ }
    throw error
  }
}

function prepareLockDir(ctx: PrivateStateCtx): string {
  const lockDir = join(ctx.dir, `${ctx.key}.lock.d`)
  ctx.assertPublish()
  if (!existsSync(lockDir)) {
    try { mkdirSync(lockDir, { mode: 0o700 }) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
  }
  const st = lstatSync(lockDir)
  if (st.isSymbolicLink() || !st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0)
    throw new Error("Refusing an unsafe state lock directory.")
  return lockDir
}

function assertSafeLockFile(lockDir: string): void {
  const lockFile = join(lockDir, ".lock")
  let fd: number
  try { fd = openSync(lockFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    throw error
  }
  try {
    const lst = fstatSync(fd)
    if (!lst.isFile() || !owned(lst.uid)) throw new Error("Refusing an unsafe state lock file.")
  } finally { closeSync(fd) }
}

export function withStateLock<T>(
  root: string,
  opts: { stateDir?: string; env?: NodeJS.ProcessEnv } | undefined,
  fn: (ctx: PrivateStateCtx) => T,
): T {
  return withPrivateStateDir(root, opts, (ctx) => {
    const lockDir = prepareLockDir(ctx)
    const deadline = Date.now() + LOCK_WAIT_MS
    let lock: ReturnType<typeof acquireLock>
    for (;;) {
      assertSafeLockFile(lockDir)
      try {
        lock = acquireLock(lockDir)
        break
      } catch (error) {
        if (!(error instanceof LockHeld) || Date.now() >= deadline) throw error
        Atomics.wait(SLEEP_BUF, 0, 0, 10)
      }
    }
    try { return fn(ctx) }
    finally {
      try { lock.release() } catch {
        try {
          const lf = join(lockDir, ".lock")
          if (readFileSync(lf, "utf8") === JSON.stringify(lock.owner)) truncateSync(lf, 0)
        } catch { /* best effort fallback */ }
      }
    }
  })
}

export async function withStateLockAsync<T>(
  root: string,
  opts: { stateDir?: string; env?: NodeJS.ProcessEnv } | undefined,
  fn: (ctx: PrivateStateCtx) => Promise<T> | T,
): Promise<T> {
  const dir = resolveInstanceStateDir(root, opts)
  const dirFd = openStateDir(dir)
  try {
    assertHeld(dir, dirFd, root)
    const ctx: PrivateStateCtx = { dir, dirFd, key: instanceStateKey(root), assertPublish: () => assertPublishDir(dir, dirFd, root) }
    const lockDir = prepareLockDir(ctx)
    const deadline = Date.now() + LOCK_WAIT_MS
    let lock: ReturnType<typeof acquireLock>
    for (;;) {
      assertSafeLockFile(lockDir)
      try {
        lock = acquireLock(lockDir)
        break
      } catch (error) {
        if (!(error instanceof LockHeld) || Date.now() >= deadline) throw error
        await new Promise((r) => setTimeout(r, 10))
      }
    }
    try { return await fn(ctx) }
    finally {
      try { lock.release() } catch {
        try {
          const lf = join(lockDir, ".lock")
          if (readFileSync(lf, "utf8") === JSON.stringify(lock.owner)) truncateSync(lf, 0)
        } catch { /* best effort fallback */ }
      }
    }
  } finally { closeSync(dirFd) }
}
