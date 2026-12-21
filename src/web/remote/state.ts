import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs"
import { basename, join } from "node:path"
import { assertHeld, assertPublishDir, canonical, openStateDir, owned, resolveInstanceStateDir } from "./instance.ts"

export type PrivateStateCtx = { dir: string; dirFd: number; key: string; assertPublish: () => void }

const LOCK_WAIT_MS = 2000
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4))

export function instanceStateKey(root: string): string {
  return createHash("sha256").update(canonical(root)).digest("hex")
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM" }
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

export function writePrivateFileAtomic(ctx: PrivateStateCtx, file: string, content: string): void {
  ctx.assertPublish()
  const tmp = join(ctx.dir, `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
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
    ctx.assertPublish()
    try {
      const st = lstatSync(file)
      if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) throw new Error("Refusing to overwrite an unsafe state file.")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    renameSync(tmp, file)
  } catch (error) {
    if (!closed) try { closeSync(fd) } catch { /* closed */ }
    try { unlinkSync(tmp) } catch { /* gone */ }
    throw error
  }
}

function maybeBreakDeadLock(lockPath: string): void {
  try {
    const st = lstatSync(lockPath)
    if (st.isSymbolicLink() || !st.isFile() || !owned(st.uid)) return
    const raw = readPrivateFile(lockPath)
    if (!raw) return
    const pid = Number(raw.split(":")[0]?.trim())
    if (Number.isInteger(pid) && pid > 0 && !pidAlive(pid)) {
      const check = lstatSync(lockPath)
      if (check.dev === st.dev && check.ino === st.ino) {
        try { unlinkSync(lockPath) } catch { /* raced */ }
      }
    }
  } catch { /* gone */ }
}

export function withStateLock<T>(
  root: string,
  opts: { stateDir?: string; env?: NodeJS.ProcessEnv } | undefined,
  fn: (ctx: PrivateStateCtx) => T,
): T {
  return withPrivateStateDir(root, opts, (ctx) => {
    const lockPath = join(ctx.dir, `${ctx.key}.state.lock`)
    const deadline = Date.now() + LOCK_WAIT_MS
    let lockDev = 0
    let lockIno = 0
    let lockFd: number | undefined
    for (;;) {
      ctx.assertPublish()
      try {
        lockFd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
        fchmodSync(lockFd, 0o600)
        writeSync(lockFd, `${process.pid}:${randomBytes(8).toString("hex")}\n`)
        const st = fstatSync(lockFd)
        lockDev = st.dev
        lockIno = st.ino
        closeSync(lockFd)
        lockFd = undefined
        break
      } catch (error) {
        if (lockFd !== undefined) { try { closeSync(lockFd) } catch { /* closed */ } lockFd = undefined }
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
        maybeBreakDeadLock(lockPath)
        if (Date.now() >= deadline) throw new Error("Timed out waiting for instance state lock.")
        Atomics.wait(SLEEP_BUF, 0, 0, 10)
      }
    }
    try { return fn(ctx) }
    finally {
      try {
        const cur = lstatSync(lockPath)
        if (cur.dev === lockDev && cur.ino === lockIno) unlinkSync(lockPath)
      } catch { /* already gone */ }
    }
  })
}
