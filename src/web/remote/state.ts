import { createHash, randomBytes } from "node:crypto"
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs"
import { basename, join } from "node:path"
import { assertHeld, assertPublishDir, canonical, openStateDir, owned, resolveInstanceStateDir } from "./instance.ts"

export type PrivateStateCtx = { dir: string; dirFd: number; key: string; assertPublish: () => void }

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
