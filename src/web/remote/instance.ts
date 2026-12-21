import { createHash, randomBytes, randomUUID } from "node:crypto"
import { chmodSync, closeSync, constants, existsSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from "node:fs"
import { homedir } from "node:os"
import { basename, isAbsolute, join, resolve, sep } from "node:path"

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

function gitDirs(root: string): string[] {
  const link = join(root, ".git")
  let gitdir: string | undefined
  try {
    const st = lstatSync(link)
    if (st.isDirectory()) gitdir = canonical(link)
    else if (st.isFile()) {
      const raw = /^gitdir:\s*(.*)$/m.exec(readFileSync(link, "utf8"))?.[1]?.trim()
      if (raw) gitdir = canonical(resolve(root, raw))
    }
  } catch { return [] }
  if (!gitdir) return []
  const dirs = [gitdir]
  try {
    const common = join(gitdir, "commondir")
    if (lstatSync(common).isFile()) {
      const raw = readFileSync(common, "utf8").trim()
      if (raw) dirs.push(canonical(resolve(gitdir, raw)))
    }
  } catch { /* no commondir */ }
  return dirs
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
  const checkout = canonical(root)
  if (contained(stateDir, checkout)) throw new Error("Refusing an instance state directory inside the checkout.")
  const board = canonical(join(root, ".board"))
  if (contained(stateDir, board)) throw new Error("Refusing an instance state directory inside .board/.")
  for (const git of gitDirs(root)) {
    if (contained(stateDir, git)) throw new Error("Refusing an instance state directory inside Git metadata.")
  }
  return stateDir
}

function owned(uid: number): boolean {
  const me = process.getuid?.()
  return me === undefined || uid === me
}

function assertPrivateDir(dir: string): void {
  const st = lstatSync(dir)
  if (!st.isDirectory() || !owned(st.uid) || (st.mode & 0o077) !== 0)
    throw new Error("Refusing an instance state directory other users can access.")
}

function readIdentity(file: string): { id: string; fingerprint: string } {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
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
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  }
  assertPrivateDir(dir)
  if (existsSync(file)) return readIdentity(file)
  const identity = { version: 1, id: randomUUID(), fingerprint: createHash("sha256").update(randomBytes(32)).digest("hex") }
  const tmp = join(dir, `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
  const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
  try {
    fchmodSync(fd, 0o600)
    writeSync(fd, JSON.stringify(identity) + "\n")
  } finally { closeSync(fd) }
  try {
    try { linkSync(tmp, file) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return readIdentity(file)
      throw error
    }
    return { id: identity.id, fingerprint: identity.fingerprint }
  } finally {
    try { unlinkSync(tmp) } catch { /* published */ }
  }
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
