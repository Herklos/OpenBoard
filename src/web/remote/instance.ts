import { createHash, randomBytes, randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs"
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

export function resolveInstanceStateDir(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): string {
  const env = opts?.env ?? process.env
  const xdg = env.XDG_STATE_HOME
  const chosen = opts?.stateDir
    ? resolve(root, opts.stateDir)
    : xdg && isAbsolute(xdg)
      ? join(xdg, "openboard", "instances")
      : join(homedir(), ".local", "state", "openboard", "instances")
  const stateDir = canonical(chosen)
  const board = canonical(join(root, ".board"))
  if (stateDir === board || stateDir.startsWith(board + sep)) throw new Error("Refusing an instance state directory inside .board/.")
  const git = canonical(join(root, ".git"))
  if (stateDir === git || stateDir.startsWith(git + sep)) throw new Error("Refusing an instance state directory inside .git/.")
  return stateDir
}

export function loadInstanceIdentity(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): { id: string; fingerprint: string } {
  const dir = resolveInstanceStateDir(root, opts)
  const file = join(dir, createHash("sha256").update(canonical(root)).digest("hex") + ".json")
  if (existsSync(file)) {
    if (statSync(file).mode & 0o077) throw new Error("Refusing an instance identity that other users can read.")
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { id?: unknown; fingerprint?: unknown }
    if (typeof parsed.id !== "string" || !parsed.id || typeof parsed.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(parsed.fingerprint))
      throw new Error("Refusing an invalid instance identity.")
    return { id: parsed.id, fingerprint: parsed.fingerprint }
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  const identity = { version: 1, id: randomUUID(), fingerprint: createHash("sha256").update(randomBytes(32)).digest("hex") }
  const tmp = join(dir, `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`)
  writeFileSync(tmp, JSON.stringify(identity) + "\n", { mode: 0o600, flag: "wx" })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
  return { id: identity.id, fingerprint: identity.fingerprint }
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
