import { createHash, randomBytes, randomUUID } from "node:crypto"
import { closeSync, constants, existsSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"

declare const OPENBOARD_VERSION: string | undefined

export type InstanceCapabilities = {
  write: boolean
  remote_hosts: boolean
  pairing: boolean
  device_tokens: boolean
  notifications: boolean
}

export type InstanceInfo = {
  id: string
  name: string
  version: string
  fingerprint: string
  capabilities: InstanceCapabilities
}

function canonical(path: string): string {
  const abs = resolve(path)
  let end = abs.length
  const missing: string[] = []
  while (end > 1 && !existsSync(abs.slice(0, end))) {
    const slash = abs.lastIndexOf(sep, end - 1)
    if (slash <= 0) break
    missing.push(abs.slice(slash + 1, end))
    end = slash
  }
  let base = abs.slice(0, end)
  try { base = realpathSync(base) } catch { /* keep the path we have */ }
  return [base, ...missing.reverse()].join(sep)
}

function contained(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent + sep)
}

function remember(dirs: string[], path: string): void {
  if (!path || dirs.includes(path)) return
  dirs.push(path)
  try {
    const real = realpathSync(path)
    if (real !== path && !dirs.includes(real)) dirs.push(real)
  } catch { /* keep the unresolved path */ }
}

function gitPointer(link: string): string {
  return /^gitdir:\s*(.*)$/m.exec(readFileSync(link, "utf8"))?.[1]?.trim() ?? ""
}

function noteCommon(dirs: string[], base: string): void {
  if (!base) return
  const common = join(base, "commondir")
  try {
    if (!statSync(common).isFile()) return
    remember(dirs, common)
    const raw = readFileSync(common, "utf8").trim()
    if (!raw) return
    remember(dirs, resolve(dirname(common), raw))
    try { remember(dirs, resolve(dirname(realpathSync(common)), raw)) } catch { /* unresolved */ }
  } catch { /* no commondir */ }
}

function gitDirs(root: string): string[] {
  const dirs: string[] = []
  let current = canonical(root)
  for (;;) {
    const link = join(current, ".git")
    let hit = false
    try {
      const st = statSync(link)
      if (st.isDirectory() || st.isFile()) {
        hit = true
        remember(dirs, link)
        if (st.isDirectory()) noteCommon(dirs, realpathSync(link))
        else {
          const raw = gitPointer(link)
          if (raw) {
            remember(dirs, resolve(current, raw))
            noteCommon(dirs, resolve(current, raw))
            try {
              const via = dirname(realpathSync(link))
              if (via !== current) {
                remember(dirs, resolve(via, raw))
                noteCommon(dirs, resolve(via, raw))
              }
            } catch { /* pointer only */ }
          }
        }
      }
    } catch { /* keep walking */ }
    if (hit) break
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

function assertOutside(stateDir: string, root: string): void {
  if (contained(stateDir, canonical(root))) throw new Error("Refusing an instance state directory inside the checkout.")
  if (contained(stateDir, canonical(join(root, ".board")))) throw new Error("Refusing an instance state directory inside .board/.")
  for (const git of gitDirs(root)) {
    if (contained(stateDir, git)) throw new Error("Refusing an instance state directory inside Git metadata.")
  }
}

export function resolveInstanceStateDir(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): string {
  const env = opts?.env ?? process.env
  const xdg = env.XDG_STATE_HOME
  const chosen = opts?.stateDir
    ? resolve(root, opts.stateDir)
    : xdg && isAbsolute(xdg)
      ? join(xdg, "openboard", "instances")
      : join(homedir(), ".local", "state", "openboard", "instances")
  const stateDir = canonical(chosen)
  assertOutside(stateDir, root)
  return stateDir
}

function owned(uid: number): boolean {
  const me = process.getuid?.()
  return me === undefined || uid === me
}

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const PRIVATE_DIR = "Refusing an instance state directory other users can access."

function mkdirChain(dir: string): boolean {
  const pending: string[] = []
  let cursor = dir
  while (!existsSync(cursor)) {
    pending.push(cursor)
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  let created = false
  for (const segment of pending.reverse()) {
    try {
      mkdirSync(segment, { mode: 0o700 })
      if (segment === dir) created = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
  }
  return created
}

function openStateDir(dir: string): number {
  let fd: number
  try {
    fd = openSync(dir, DIR_FLAGS)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    const created = mkdirChain(dir)
    fd = openSync(dir, DIR_FLAGS)
    const st = fstatSync(fd)
    if (!st.isDirectory() || !owned(st.uid)) { closeSync(fd); throw new Error(PRIVATE_DIR) }
    if (created && (st.mode & 0o077) !== 0) fchmodSync(fd, 0o700)
    return fd
  }
  return fd
}

function assertHeld(dir: string, fd: number, root: string): void {
  const st = fstatSync(fd)
  const lst = lstatSync(dir)
  if (!st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0 || !lst.isDirectory() || lst.dev !== st.dev || lst.ino !== st.ino)
    throw new Error(PRIVATE_DIR)
  assertOutside(realpathSync(dir), root)
}

function readIdentity(file: string): { id: string; fingerprint: string } {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (!st.isFile() || !owned(st.uid) || (st.mode & 0o077) !== 0)
      throw new Error("Refusing an instance identity that other users can read.")
    const parsed = JSON.parse(readFileSync(fd, "utf8")) as { id?: unknown; fingerprint?: unknown }
    if (typeof parsed.id !== "string" || !parsed.id || typeof parsed.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(parsed.fingerprint))
      throw new Error("Refusing an invalid instance identity.")
    return { id: parsed.id, fingerprint: parsed.fingerprint }
  } finally { closeSync(fd) }
}

export function loadInstanceIdentity(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): { id: string; fingerprint: string } {
  const dir = resolveInstanceStateDir(root, opts)
  const file = join(dir, createHash("sha256").update(canonical(root)).digest("hex") + ".json")
  const dirFd = openStateDir(dir)
  try {
    assertHeld(dir, dirFd, root)
    if (existsSync(file)) return readIdentity(file)
    const identity = { version: 1, id: randomUUID(), fingerprint: createHash("sha256").update(randomBytes(32)).digest("hex") }
    const tmp = join(dir, `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
    const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
    try {
      fchmodSync(fd, 0o600)
      writeSync(fd, JSON.stringify(identity) + "\n")
    } finally { closeSync(fd) }
    try {
      assertHeld(dir, dirFd, root)
      try { linkSync(tmp, file) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return readIdentity(file)
        throw error
      }
      return { id: identity.id, fingerprint: identity.fingerprint }
    } finally {
      try { unlinkSync(tmp) } catch { /* published */ }
    }
  } finally { closeSync(dirFd) }
}

let packageVersion: string | undefined

function versionOf(override?: string): string {
  if (override !== undefined) return override
  if (packageVersion === undefined) {
    if (typeof OPENBOARD_VERSION === "string") packageVersion = OPENBOARD_VERSION
    else {
      try { packageVersion = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version as string }
      catch { packageVersion = "dev" }
    }
  }
  return packageVersion || "dev"
}

export function instancePayload(opts: { root: string; version?: string; write: boolean; remoteHosts: readonly string[]; identity: { id: string; fingerprint: string } }): InstanceInfo {
  return {
    id: opts.identity.id,
    name: basename(canonical(opts.root)),
    version: versionOf(opts.version),
    fingerprint: opts.identity.fingerprint,
    capabilities: {
      write: opts.write,
      remote_hosts: opts.remoteHosts.length > 0,
      pairing: false,
      device_tokens: false,
      notifications: false,
    },
  }
}
