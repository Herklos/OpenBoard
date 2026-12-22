import { spawnSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"; import { acquireShellLease, createShellLeaseTracker, openboardProtectedDirs, recordActiveShell } from "./web/remote/pair-runtime.ts"
export { acquireShellLease, createShellLeaseTracker, recordActiveShell }

export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export type SandboxOptions = { network?: "allow" | "deny"; env_allow?: string[] }

export function sandboxUsable(platform = process.platform, opts: SandboxOptions = {}): boolean {
  if (platform !== "darwin" && platform !== "linux") return false
  const marker = "ob-sb-ok"
  const wrapped = wrapShell(`printf '%s\\n' ${marker}`, "/bin/sh", [], platform, [], opts)
  const r = spawnSync("/bin/sh", ["-c", wrapped], { encoding: "utf8", env: { ...process.env, ...sandboxEnv([], platform, [], opts) } })
  return r.status === 0 && r.stdout.trim() === marker
}

const sandboxProbe = new Map<string, boolean>()

export function sandboxStatus(sb: SandboxOptions = {}): "off" | "on" | "unavailable" {
  if (process.env.OPENBOARD_UNSAFE_NO_SANDBOX === "1") return "off"
  const key = `${process.platform}\0${sb.network ?? "allow"}`
  let ok = sandboxProbe.get(key)
  if (ok === undefined) {
    ok = sandboxUsable(process.platform, { network: sb.network })
    sandboxProbe.set(key, ok)
  }
  return ok ? "on" : "unavailable"
}
/** opencode's own config, data and state directories for this environment. */
export function opencodeDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? "/nonexistent"
  const dir = (xdg: string | undefined, fallback: string) => join(xdg && isAbsolute(xdg) ? xdg : join(home, fallback), "opencode")
  return [dir(env.XDG_CONFIG_HOME, ".config"), dir(env.XDG_DATA_HOME, ".local/share"), dir(env.XDG_STATE_HOME, ".local/state")]
}
export const openboardStateDir = (env: NodeJS.ProcessEnv): string => join(env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(env.HOME ?? "/nonexistent", ".local/state"), "openboard")

export function credentialReadPaths(env: NodeJS.ProcessEnv, platform = process.platform, registry?: { strict?: boolean; parent?: string }): string[] {
  const home = env.HOME ?? "/nonexistent"
  const paths = [
    ...opencodeDirs(env), ...openboardProtectedDirs(env, false, undefined, registry),
    ...[".ssh", ".gnupg", ".aws", ".kube", ".netrc", ".npmrc", ".pypirc"].map((p) => join(home, p)),
    join(home, ".config", "gh"), join(home, ".config", "gcloud"), join(home, ".docker", "config.json"),
  ]
  if (platform === "darwin") paths.push(join(home, "Library", "Keychains"))
  return paths
}

const expandHome = (path: string, env: NodeJS.ProcessEnv) =>
  path === "~" || path.startsWith("~/") ? join(env.HOME ?? "/nonexistent", path.slice(2)) : path

export function readDenies(env: NodeJS.ProcessEnv, extra: string[] = [], allow: string[] = [], platform = process.platform, registry?: { strict?: boolean; parent?: string }): { active: string[]; removed: string[] } {
  const allowAbs = allow.map((p) => resolve(expandHome(p, env)))
  const mandatory = openboardProtectedDirs(env, false, undefined, registry)
  const listed = [...new Set([...credentialReadPaths(env, platform, registry), ...mandatory, ...extra.map((p) => resolve(expandHome(p, env)))])]
  const removed: string[] = []
  const active = listed.filter((path) => {
    if (mandatory.includes(path)) return true
    const hit = allowAbs.some((a) => a === path || a.startsWith(path + sep))
    if (hit) removed.push(path)
    return !hit
  })
  return { active, removed }
}

/** Directories and files an agent's shell and file tools must not write. */
export function protectedPaths(root: string, env: NodeJS.ProcessEnv, registry?: { strict?: boolean; parent?: string }): string[] {
  const opencode = opencodeDirs(env), obDirs = openboardProtectedDirs(env, true, undefined, registry)
  for (const d of opencode) mkdirSync(d, { recursive: true })
  return [join(root, ".board"), join(root, ".opencode"), join(root, "opencode.jsonc"), join(root, "opencode.json"), ...opencode, ...obDirs]
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

function realPath(path: string): string {
  try { return realpathSync(path) }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    return join(realPath(dirname(path)), basename(path))
  }
}

function isLink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink() } catch { return false }
}

function seatbeltPaths(paths: string[], followLinks = true): string[] {
  const literal = (path: string) => {
    if (/\p{Cc}/u.test(path)) throw new Error("Seatbelt path contains a control character")
    return JSON.stringify(path)
  }
  const out = new Set<string>()
  for (const path of paths) {
    const absolute = resolve(path)
    if (!followLinks && isLink(absolute)) continue
    out.add(literal(path))
    const real = realPath(absolute)
    if (real !== absolute || !path.startsWith("/")) out.add(literal(real))
  }
  return [...out]
}

export function seatbeltProfile(protectedPaths: string[], denyRead: string[] = [], opts: SandboxOptions = {}): string {
  const writes = seatbeltPaths(protectedPaths).map((p) => `  (subpath ${p})\n`).join("")
  const reads = seatbeltPaths(denyRead)
  const readDeny = reads.length ? `(deny file-read*\n${reads.map((p) => `  (subpath ${p})\n`).join("")})\n` : ""
  const net = opts.network === "deny" ? "(deny network*)\n" : ""
  return `(version 1)\n(allow default)\n(deny file-write*\n${writes})\n${readDeny}${net}`
}

/** POSIX unset of OPENCODE and OPENCODE_*. No apostrophe: one single-quoted script for bash, dash, zsh and fish. */
const stripOpencode = `eval $(env | sed -n "s/^\\(OPENCODE[A-Za-z0-9_]*\\)=.*/unset \\1;/p"); unset OPENBOARD_PROXY_TOKEN; `

// SHELLOPTS and BASHOPTS are read-only in bash; OB_SB_* are read by the wrapper after the unset.
export const ENV_ALLOW = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "PWD", "SHLVL", "HOSTNAME", "TERM", "COLORTERM", "NO_COLOR", "FORCE_COLOR", "LANG", "LANGUAGE", "LC_*", "TZ", "TMPDIR", "TMP", "TEMP", "EDITOR", "VISUAL", "PAGER", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "CI", "SHELLOPTS", "BASHOPTS", "OB_SB_PROFILE", "OB_SB_ARGS", "OB_SB_ARGS_*", "GIT_AUTHOR_*", "GIT_COMMITTER_*", "NVM_DIR", "VOLTA_HOME", "CARGO_HOME", "RUSTUP_HOME", "GOPATH", "GOROOT", "HOMEBREW_PREFIX"]
export const ENV_NAME = /^(?:[A-Za-z_][A-Za-z0-9_]*\*?|\*)$/

function stripUnlisted(extra: string[] = []): string {
  for (const name of extra) if (!ENV_NAME.test(name)) throw new Error(`sandbox.env_allow: not a variable name: ${name}`)
  if (extra.includes("*")) return ""
  const alt = [...ENV_ALLOW, ...extra].map((name) => name.endsWith("*") ? `${name.slice(0, -1)}[A-Za-z0-9_]*` : name).join("|")
  return `eval $(env | sed -nE -e "/^((${alt}))=/d" -e "s/^([A-Za-z_][A-Za-z0-9_]*)=.*/unset \\1;/p"); `
}

export function effectiveSandboxDirs(dirs: readonly string[], platform = process.platform): string[] {
  return platform === "darwin" ? [...dirs] : dirs.filter((dir) => existsSync(dir))
}

function readMaskArgs(paths: string[]): string[] {
  const args: string[] = [], seen = new Set<string>()
  for (const path of paths) {
    if (!existsSync(path)) continue
    let real = path; try { real = realpathSync(path) } catch { /* keep */ }
    if (seen.has(real)) continue
    let dir = false; try { dir = statSync(real).isDirectory() } catch { continue }
    seen.add(real); args.push(...(dir ? ["--tmpfs", real] : ["--ro-bind", "/dev/null", real]))
  }
  return args
}

export const SB_PROFILE = "OB_SB_PROFILE"
export const SB_ARGS = "OB_SB_ARGS"
const SB_ARGS_CHUNK_BYTES = 65_536
function packBwrapArgs(args: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  let cur: string[] = [], bytes = 0, idx = 0
  for (const a of args) {
    const len = Buffer.byteLength(a); if (!len || len > SB_ARGS_CHUNK_BYTES) throw new Error("invalid bubblewrap argument size")
    if (cur.length && bytes + len + 1 > SB_ARGS_CHUNK_BYTES) { out[idx ? `${SB_ARGS}_${idx}` : SB_ARGS] = cur.join("\n"); idx++; cur = [a]; bytes = len }
    else { cur.push(a); bytes += len + (cur.length > 1 ? 1 : 0) }
  }
  out[idx ? `${SB_ARGS}_${idx}` : SB_ARGS] = cur.join("\n"); out[`${SB_ARGS}_N`] = String(idx + 1); out[`${SB_ARGS}_C`] = String(args.length); return out
}

export function bwrapArgs(protectedDirs: string[], denyRead: string[], opts: SandboxOptions = {}): string[] {
  const hidden = new Set(denyRead.filter((p) => existsSync(p)).map((p) => { try { return realpathSync(p) } catch { return p } }))
  const binds = [...new Set(protectedDirs)].filter((p) => existsSync(p) && !hidden.has(p) && !hidden.has((() => { try { return realpathSync(p) } catch { return p } })())).flatMap((p) => ["--ro-bind", p, p])
  const args = ["--dev-bind", "/", "/", "--unshare-pid", ...(opts.network === "deny" ? ["--unshare-net"] : []), ...binds, ...readMaskArgs(denyRead), "--die-with-parent"]
  if (args.some((a) => a.includes("\n") || a.includes("\0"))) throw new Error("bubblewrap argument contains a newline")
  return args
}

export function sandboxEnv(protectedDirs: string[], platform = process.platform, denyRead: string[] = [], opts: SandboxOptions = {}): Record<string, string> {
  return platform === "darwin" ? { [SB_PROFILE]: seatbeltProfile(protectedDirs, denyRead, opts) } : packBwrapArgs(bwrapArgs(protectedDirs, denyRead, opts))
}

/**
 * A worktree session may write its tree and the git paths a commit needs.
 * The main checkout is read-only except those git paths. Seatbelt keeps the last matching rule.
 * `refs/heads/board` is one directory: a session can write another card's `board/*` ref. Seatbelt has no per-file prefix.
 */
function underAny(path: string, roots: string[]): boolean {
  const abs = resolve(path)
  return roots.some((root) => abs === resolve(root) || abs.startsWith(resolve(root) + sep))
}

export function worktreeSandboxEnv(principal: string, allowWrite: string[], protectedDirs: string[], platform = process.platform, denyRead: string[] = [], worktreesDir?: string, opts: SandboxOptions = {}): Record<string, string> {
  const writable = allowWrite.filter((path) => !isLink(path))
  const locked = protectedDirs.filter((path) => underAny(path, writable))
  if (platform === "darwin") {
    const deny = seatbeltPaths([principal, ...(worktreesDir ? [worktreesDir] : [])]).map((p) => `  (subpath ${p})\n`).join("")
    const allow = seatbeltPaths(writable, false).map((p) => `  (subpath ${p})\n`).join("")
    const again = seatbeltPaths(locked).map((p) => `  (subpath ${p})\n`).join("")
    const profile = seatbeltProfile(protectedDirs, denyRead, opts) + `(deny file-write*\n${deny})\n(allow file-write*\n${allow})\n` + (again ? `(deny file-write*\n${again})\n` : "")
    return { [SB_PROFILE]: profile }
  }
  const args = ["--dev-bind", "/", "/", "--unshare-pid", ...(opts.network === "deny" ? ["--unshare-net"] : []), "--ro-bind", principal, principal]
  if (worktreesDir && existsSync(worktreesDir) && !isLink(worktreesDir)) args.push("--ro-bind", worktreesDir, worktreesDir)
  for (const path of writable) if (existsSync(path) && !isLink(path)) args.push("--bind", path, path)
  const hidden = new Set(denyRead.filter((p) => existsSync(p)).map((p) => { try { return realpathSync(p) } catch { return p } }))
  for (const path of protectedDirs) {
    if (!existsSync(path) || hidden.has(path)) continue
    let real = path
    try { real = realpathSync(path) } catch { /* keep */ }
    if (hidden.has(real)) continue
    if ((real.startsWith(principal + sep) || real === principal) && !underAny(real, allowWrite)) continue
    args.push("--ro-bind", path, path)
  }
  args.push(...readMaskArgs(denyRead), "--die-with-parent")
  if (args.some((a) => a.includes("\n") || a.includes("\0"))) throw new Error("bubblewrap argument contains a newline")
  return packBwrapArgs(args)
}

export function sandboxReadsCheck(active: string[], platform = process.platform): "ok" | "empty" | "incomplete" | "not verified" {
  try { return sandboxReadsCheckUnchecked(active, platform) }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === "EPERM" || code === "EACCES") return "not verified"
    throw e
  }
}

function sandboxReadsCheckUnchecked(active: string[], platform: string): "ok" | "empty" | "incomplete" | "not verified" {
  if (!active.length) return "empty"
  if (platform === "darwin") {
    const profile = seatbeltProfile([], active)
    return active.every((p) => profile.includes(p)) ? "ok" : "incomplete"
  }
  if (platform === "linux") {
    let args: string[]
    try { args = bwrapArgs([], active) } catch { return "incomplete" }
    const existing = active.filter((p) => existsSync(p))
    if (!existing.length) return "not verified"
    return existing.every((p) => {
      let real = p
      try { real = realpathSync(p) } catch { /* the path that exists */ }
      return args.includes(real)
    }) ? "ok" : "incomplete"
  }
  return "not verified"
}

const stripSbArgs = `nl=$(printf "\\nx"); nl=\${nl%x}; u=$(env) || exit 126; u=$(printf "%s\\n" "$u" | sed -n "s/^\\(${SB_ARGS}[A-Za-z0-9_]*\\)=.*/unset \\1;/p") || exit 126; eval "$u" || exit 126; u=$(env) || exit 126; case "\${nl}\${u}" in *"\${nl}${SB_ARGS}"*=*) exit 126;; esac; unset u nl; `
export function wrapShell(command: string, shell: string, protectedDirs: string[], platform = process.platform, _denyRead: string[] = [], opts: SandboxOptions = {}): string {
  const strip = stripOpencode + stripUnlisted(opts.env_allow)
  if (platform === "darwin") return `exec /bin/sh -c '${strip}${stripSbArgs}exec /usr/bin/sandbox-exec -p "$${SB_PROFILE}" "$1" -c "$2"' sh ${q(shell)} ${q(command)}`
  return `exec /bin/sh -c '${strip}shell=$1; cmd=$2; n=\${${SB_ARGS}_N:-}; c=\${${SB_ARGS}_C:-}; case "$n" in ""|*[!0-9]*|0*|?????*) exit 126;; esac; case "$c" in ""|*[!0-9]*|0*|????????*) exit 126;; esac; [ -n "\${${SB_ARGS}:-}" ] || exit 126; set -f; IFS=$(printf "\\nx"); IFS=\${IFS%x}; set -- $${SB_ARGS}; i=1; while [ "$i" -lt "$n" ]; do eval "[ -n \\"\\\${${SB_ARGS}_$i:-}\\" ] || exit 126; set -- \\"\\$@\\" \\$${SB_ARGS}_$i"; i=$((i+1)); done; [ "$i" -eq "$n" ] && [ "$#" -eq "$c" ] || exit 126; eval "last=\\\${$#}"; [ "$last" = "--die-with-parent" ] || exit 126; ${stripSbArgs}exec bwrap "$@" -- "$shell" -c "$cmd"' sh ${q(shell)} ${q(command)}`
}

const wild = (p: string) => {
  const open = p.endsWith(" *") // "git status *" also matches "git status"
  const re = (open ? p.slice(0, -2) : p).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
  return new RegExp(`^${re}${open ? "( .*)?" : ""}$`, "s")
}
const effectOf = (rules: Rule[], s: string) => rules.filter((r) => wild(r.action).test("shell") && wild(r.resource).test(s)).at(-1)?.effect ?? "ask"

/**
 * The effect of the agent's own shell rules on the command as the agent wrote it. The wrapper rewrite runs before
 * opencode evaluates permissions, so opencode would match "git status *" against `exec bwrap ...` and never allow it.
 * A deny on any part wins. A command with substitution, redirection or background parts is never allowed here:
 * undefined leaves opencode's own decision (usually ask).
 */
export function shellEffect(rules: Rule[], command: string): Rule["effect"] | undefined {
  const parts = command.split(/&&|\|\||;|\|/).map((s) => s.trim()).filter(Boolean)
  const effects = [command.trim(), ...parts].map((s) => effectOf(rules, s))
  if (effects.includes("deny")) return "deny"
  if (parts.some((p) => /[`$<>()&\n\\]/.test(p))) return undefined
  return parts.map((p) => effectOf(rules, p)).every((e) => e === "allow") ? "allow" : "ask"
}

const FILE_TOOLS = new Set(["edit", "write", "patch", "apply_patch", "multiedit"])

function fileToolPaths(input: unknown): string[] {
  const o = (input ?? {}) as Record<string, unknown>
  const paths = [o.path, o.filePath, o.file_path].filter((v): v is string => typeof v === "string")
  for (const v of Object.values(o)) if (typeof v === "string") for (const m of v.matchAll(/^(?:\*\*\* \w+ File: |\+\+\+ b\/)(.+)$/gm)) paths.push(m[1]!)
  return paths
}

/** True when a file tool call would write a protected path. */
export function writesProtected(root: string, protectedDirs: string[], tool: string, input: unknown): boolean {
  if (!FILE_TOOLS.has(tool)) return false
  return fileToolPaths(input).some((p) => protectedDirs.some((d) => resolve(root, p) === d || resolve(root, p).startsWith(d + sep)))
}

/** Builder, reviewer and planner file reads. No outside exception: none was required. */
export const FILE_READ_TOOLS = new Set(["read", "grep", "glob"])
export const READ_ROLES = new Set(["builder", "reviewer", "planner"])

export function readToolAllow(root?: string): string[] {
  return root ? [join(root, ".board", "attachments")] : []
}

const WORKTREE_ACTIONS = ["read", "grep", "glob", "edit", "external_directory"] as const

export function worktreeReadPermissions(directory: string): Rule[] {
  const dir = directory.replace(/[\\/]+$/, "")
  const resources = [dir, `${dir}/*`, `${dir}/**`]
  return WORKTREE_ACTIONS.flatMap((action) =>
    resources.map((resource) => ({ action, resource, effect: "allow" as const })),
  )
}

/** Session create fields for an isolated card. `permission` is what opencode stores; `permissions` matches the plugin field name. */
export function isolatedSessionConfig(directory: string): { directory: string; location: { directory: string }; permission: Rule[]; permissions: Rule[] } {
  const rules = worktreeReadPermissions(directory)
  return { directory, location: { directory }, permission: rules, permissions: rules }
}

export function worktreeResource(directory: string, resource: string): boolean {
  const base = resolve(directory)
  const target = resolve(base, resource)
  return target === base || target.startsWith(base + sep)
}

export type ReadProbe = {
  lstat(path: string): { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }
  readdir(path: string): string[]
  readFile(path: string): string
  readlink(path: string): string
  realpath(path: string): string
}

const nodeReadProbe: ReadProbe = {
  lstat: (path) => lstatSync(path),
  readdir: (path) => readdirSync(path).map(String),
  readFile: (path) => readFileSync(path, "utf8"),
  readlink: (path) => readlinkSync(path),
  realpath: (path) => realpathSync(path),
}

function contained(real: string, base: string): boolean {
  return real === base || real.startsWith(base + sep)
}

function canonicalWith(path: string, fs: ReadProbe): string {
  const abs = resolve(path)
  try { return fs.realpath(abs) }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== "ENOENT") throw e
    const parent = dirname(abs)
    if (parent === abs) return abs
    return join(canonicalWith(parent, fs), basename(abs))
  }
}

/** One line for the refusal and for `openboard doctor`. They call this, so they cannot disagree. */
export function readConfinementLine(sandbox: "on" | "off" | "unavailable", root: string, allow: readonly string[] = readToolAllow(), fs: ReadProbe = nodeReadProbe): string {
  if (sandbox !== "on") return `read, grep and glob are not confined (sandbox ${sandbox})`
  const base = canonicalWith(root, fs)
  const extras = allow.map((entry) => canonicalWith(entry, fs))
  const scope = extras.length ? `${base} and ${extras.join(", ")}` : base
  return `read, grep and glob are confined to ${scope}, and may also open opencode's saved shell output files (shell/<id>/*.out under opencode's data directory)`
}

function opencodeShellOutput(real: string, fs: ReadProbe): boolean {
  const data = opencodeDirs(process.env)[1]
  if (!data) return false
  const shell = join(canonicalWith(data, fs), "shell")
  if (!contained(real, shell)) return false
  const parts = real.slice(shell.length + 1).split(sep).filter((p) => p.length > 0)
  if (parts.length < 2 || parts.some((p) => p === "." || p === "..")) return false
  if (!parts[parts.length - 1]!.endsWith(".out")) return false
  try {
    const st = fs.lstat(real)
    if (st.isSymbolicLink() || st.isDirectory()) return false
  } catch {
    return true
  }
  return true
}

export function pathAllowed(root: string, path: string, allow: readonly string[] = readToolAllow(), fs: ReadProbe = nodeReadProbe): boolean {
  const base = canonicalWith(root, fs)
  const real = canonicalWith(resolve(root, path), fs)
  if (contained(real, base)) return true
  if (opencodeShellOutput(real, fs)) return true
  return allow.some((entry) => contained(real, canonicalWith(entry, fs)))
}

export function confineReadEffect(current: "allow" | "deny" | "ask", outside: boolean): "allow" | "deny" | "ask" {
  if (current === "deny") return "deny"
  return outside ? "deny" : current
}

function readToolPaths(tool: string, root: string, input: unknown): string[] {
  const o = (input ?? {}) as Record<string, unknown>
  const found: string[] = []
  for (const key of ["path", "filePath", "file_path", "cwd", "directory"]) {
    if (typeof o[key] === "string" && o[key]) found.push(o[key])
  }
  if (Array.isArray(o.paths)) for (const p of o.paths) if (typeof p === "string" && p) found.push(p)
  if (tool === "glob" && typeof o.pattern === "string" && isAbsolute(o.pattern)) {
    const cut = o.pattern.split(/[*?{[]/)[0] || o.pattern
    found.push(cut.endsWith(sep) ? cut.slice(0, -1) || sep : cut)
  }
  if (tool === "read") return found
  return found.length ? found : [root]
}

export class SandboxError extends Error { readonly code = "outside_project"; constructor(message: string) { super(message); this.name = "SandboxError" } }

function linkTargetOutside(root: string, linkPath: string, allow: readonly string[], fs: ReadProbe): boolean {
  let target: string
  try { target = fs.readlink(linkPath) } catch { return false }
  return !pathAllowed(root, resolve(dirname(linkPath), target), allow, fs)
}

function walkRead(root: string, start: string, allow: readonly string[], fs: ReadProbe, seen: Set<string>, line: string, origin = start): void {
  const abs = resolve(root, start)
  let st: ReturnType<ReadProbe["lstat"]> | undefined
  try { st = fs.lstat(abs) } catch { /* missing: the canonical check still runs */ }
  if (st?.isSymbolicLink() && linkTargetOutside(root, abs, allow, fs)) throw new SandboxError(line)
  if (!pathAllowed(root, abs, allow, fs)) throw new SandboxError(line)
  if (!st) return
  let real: string
  try { real = fs.realpath(abs) } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ELOOP") return
    throw err
  }
  if (!pathAllowed(root, real, allow, fs)) throw new SandboxError(line)
  if (seen.has(real)) return
  let dir = st.isDirectory()
  if (st.isSymbolicLink()) try { dir = fs.lstat(real).isDirectory() } catch { return }
  if (!dir) return
  seen.add(real)
  let names: string[]
  try { names = fs.readdir(real) } catch { return }
  for (const name of names) {
    if ((name === "node_modules" || name === ".git") && !relative(resolve(root), resolve(root, origin)).split(sep).includes(name)) continue
    walkRead(root, join(real, name), allow, fs, seen, line, origin)
  }
}

export function enforceReadTools(opts: {
  sandbox: "on" | "off" | "unavailable"
  role: string
  tool: string
  root: string
  input: unknown
  allow?: readonly string[]
  fs?: ReadProbe
}): void {
  if (opts.sandbox !== "on" || !READ_ROLES.has(opts.role) || !FILE_READ_TOOLS.has(opts.tool)) return
  const allow = opts.allow ?? readToolAllow()
  const fs = opts.fs ?? nodeReadProbe
  const line = readConfinementLine("on", opts.root, allow, fs)
  for (const p of readToolPaths(opts.tool, opts.root, opts.input)) {
    const abs = resolve(opts.root, p)
    let linked = false
    try { linked = fs.lstat(abs).isSymbolicLink() } catch { /* missing path: canonical check below */ }
    if (linked && linkTargetOutside(opts.root, abs, allow, fs)) throw new SandboxError(line)
    if (!pathAllowed(opts.root, p, allow, fs)) throw new SandboxError(line)
    if (opts.tool === "read") {
      let dir = false
      try { dir = fs.lstat(abs).isDirectory() } catch { dir = false }
      if (!dir) continue
    }
    walkRead(opts.root, p, allow, fs, new Set(), line)
  }
}

export function readTargetsOutside(root: string, tool: string, input: unknown, resources: readonly string[] = [], allow: readonly string[] = readToolAllow(), fs: ReadProbe = nodeReadProbe): boolean {
  if (!FILE_READ_TOOLS.has(tool)) return false
  const paths = [...readToolPaths(tool, root, input), ...resources.filter((r) => r)]
  return paths.some((p) => !pathAllowed(root, p, allow, fs))
}

export function outsideProject(root: string, tool: string, input: unknown): boolean {
  if (!FILE_TOOLS.has(tool)) return false
  let base = resolve(root)
  try { base = realpathSync(base) } catch { /* the root itself is missing */ }
  return fileToolPaths(input).some((p) => {
    const abs = resolve(root, p)
    let real = abs
    try { real = realpathSync(abs) } catch { real = join(realPath(dirname(abs)), basename(abs)) }
    return real !== base && !real.startsWith(base + sep)
  })
}
