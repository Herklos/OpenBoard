import { createHash, randomBytes, randomUUID } from "node:crypto"
import { closeSync, constants, existsSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync, unlinkSync, writeSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"

declare const OPENBOARD_VERSION: string | undefined

export type InstanceCapabilities = {
  write: boolean
  decide: boolean
  http_decisions: boolean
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

export function canonical(path: string): string {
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

function readSmallFile(path: string, limit = 4096): string | undefined {
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
    if (!fstatSync(fd).isFile()) return
    const buf = Buffer.alloc(limit)
    return buf.toString("utf8", 0, readSync(fd, buf, 0, limit, 0))
  } catch {
    return
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function gitPointer(link: string): string {
  return /^gitdir:\s*(.*)$/m.exec(readSmallFile(link) ?? "")?.[1]?.trim() ?? ""
}

function noteCommon(dirs: string[], base: string): void {
  if (!base) return
  const common = join(base, "commondir")
  try {
    if (!statSync(common).isFile()) return
    remember(dirs, common)
    const raw = readSmallFile(common)?.trim() ?? ""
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

function linkedWorktreeRoots(gits: Iterable<string>): Set<string> {
  const roots: string[] = []
  for (const git of gits) {
    const dir = join(git, "worktrees")
    let names: string[]
    try {
      if (!statSync(dir).isDirectory()) continue
      names = readdirSync(dir)
    } catch { continue }
    for (const name of names) {
      const entryDir = join(dir, name)
      const raw = readSmallFile(join(entryDir, "gitdir"))?.trim() ?? ""
      if (!raw) continue
      remember(roots, dirname(resolve(entryDir, raw)))
    }
    if (basename(git) === ".git") remember(roots, dirname(git))
  }
  return new Set(roots)
}

function assertOutside(stateDir: string, root: string): void {
  if (contained(stateDir, canonical(root))) throw new Error("Refusing an instance state directory inside the checkout.")
  if (contained(stateDir, canonical(join(root, ".board")))) throw new Error("Refusing an instance state directory inside .board/.")
  const gits = gitDirs(root)
  for (const git of gits) {
    if (contained(stateDir, git)) throw new Error("Refusing an instance state directory inside Git metadata.")
  }
  for (const wt of linkedWorktreeRoots(gits)) {
    if (contained(stateDir, wt)) throw new Error("Refusing an instance state directory inside a linked worktree.")
  }
  let cur = stateDir
  while (true) {
    if (basename(cur) === ".board") throw new Error("Refusing an instance state directory inside .board/.")
    if (existsSync(join(cur, ".git"))) throw new Error("Refusing an instance state directory inside a Git checkout.")
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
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
  const abs = resolve(chosen)
  let end = abs.length
  while (end > 1 && !existsSync(abs.slice(0, end))) {
    const slash = abs.lastIndexOf(sep, end - 1)
    if (slash <= 0) break
    end = slash
  }
  if (existsSync(abs.slice(0, end))) assertSafeAncestors(abs.slice(0, end))
  const stateDir = canonical(chosen)
  assertOutside(stateDir, root)
  return stateDir
}

export function isTrustedAncestorUid(uid: number, me = process.getuid?.(), rootUid = 0): boolean {
  return uid === 0 || me === undefined || uid === me || (rootUid === 65534 && uid === 65534)
}

export function owned(uid: number): boolean {
  const me = process.getuid?.()
  return me === undefined || uid === me
}

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
const PRIVATE_DIR = "Refusing an instance state directory other users can access."
let missingStateGuard: ((dir: string, create: () => boolean) => boolean) | undefined
export function onMissingStateDir(guard: (dir: string, create: () => boolean) => boolean): void { missingStateGuard = guard }

function assertSafeAncestors(dir: string): void {
  const chain: string[] = []
  let walk = dir
  for (;;) {
    chain.push(walk)
    const parent = dirname(walk)
    if (parent === walk) break
    walk = parent
  }
  const rootUid = lstatSync(chain[chain.length - 1]!).uid
  let underSticky = false
  for (const current of chain.reverse()) {
    const st = lstatSync(current)
    const sticky = (st.mode & 0o1000) !== 0
    const trusted = isTrustedAncestorUid(st.uid, process.getuid?.(), rootUid)
    if (st.isSymbolicLink() || !st.isDirectory() || !trusted) throw new Error(PRIVATE_DIR)
    if (underSticky ? !owned(st.uid) || (st.mode & 0o077) !== 0 : !sticky && (st.mode & 0o022) !== 0) throw new Error(PRIVATE_DIR)
    if (sticky) underSticky = true
  }
}

export function assertPublishDir(dir: string, dirFd: number, root: string): void {
  assertSafeAncestors(dir)
  assertHeld(dir, dirFd, root)
  if (realpathSync(dir) !== dir) throw new Error(PRIVATE_DIR)
}

function ensurePrivateDir(dir: string): boolean {
  const pending: string[] = []
  let cursor = dir
  while (!existsSync(cursor)) {
    pending.push(cursor)
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  assertSafeAncestors(cursor)
  let created = false
  for (const next of pending.reverse()) {
    if (!lstatSync(dirname(next)).isDirectory()) throw new Error(PRIVATE_DIR)
    try {
      mkdirSync(next, { mode: 0o700 })
      if (next === dir) created = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    }
    assertSafeAncestors(next)
  }
  const fd = openSync(dir, DIR_FLAGS)
  try {
    const st = fstatSync(fd)
    if (!st.isDirectory() || !owned(st.uid)) throw new Error(PRIVATE_DIR)
    if ((st.mode & 0o077) !== 0) fchmodSync(fd, 0o700)
    if ((fstatSync(fd).mode & 0o077) !== 0 || realpathSync(dir) !== canonical(dir)) throw new Error(PRIVATE_DIR)
  } finally { closeSync(fd) }
  return created
}

export function openStateDir(dir: string): number {
  let fd: number
  try {
    fd = openSync(dir, DIR_FLAGS)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    const created = missingStateGuard ? missingStateGuard(dir, () => ensurePrivateDir(dir)) : ensurePrivateDir(dir)
    assertSafeAncestors(dir)
    fd = openSync(dir, DIR_FLAGS)
    const st = fstatSync(fd)
    if (!st.isDirectory() || !owned(st.uid)) { closeSync(fd); throw new Error(PRIVATE_DIR) }
    if (created && (st.mode & 0o077) !== 0) fchmodSync(fd, 0o700)
    return fd
  }
  try { assertSafeAncestors(dir) } catch (error) { closeSync(fd); throw error }
  return fd
}

export function assertHeld(dir: string, fd: number, root: string): void {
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
    assertPublishDir(dir, dirFd, root)
    const identity = { version: 1, id: randomUUID(), fingerprint: createHash("sha256").update(randomBytes(32)).digest("hex") }
    const tmp = join(dir, `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
    const buf = Buffer.from(JSON.stringify(identity) + "\n")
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
      closeSync(fd)
      closed = true
      assertPublishDir(dir, dirFd, root)
      try { linkSync(tmp, file) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return readIdentity(file)
        throw error
      }
      return { id: identity.id, fingerprint: identity.fingerprint }
    } finally {
      if (!closed) try { closeSync(fd) } catch { /* closed */ }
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

export function instancePayload(opts: { root: string; version?: string; write: boolean; decide?: boolean; httpDecisions?: boolean; remoteHosts: readonly string[]; identity: { id: string; fingerprint: string }; pairingReady?: boolean; deviceTokensReady?: boolean; notificationsReady?: boolean }): InstanceInfo {
  return {
    id: opts.identity.id,
    name: basename(canonical(opts.root)),
    version: versionOf(opts.version),
    fingerprint: opts.identity.fingerprint,
    capabilities: {
      write: opts.write,
      decide: opts.decide ?? opts.write,
      http_decisions: opts.httpDecisions ?? false,
      remote_hosts: opts.remoteHosts.length > 0,
      pairing: opts.pairingReady ?? true,
      device_tokens: opts.deviceTokensReady ?? true,
      notifications: opts.notificationsReady ?? true,
    },
  }
}
