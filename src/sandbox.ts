// Tier 3: agent shell commands run inside bubblewrap or Seatbelt with the board, the opencode project files and opencode's own
// config, data and state directories read-only (a plugin dropped there is code run by the unsandboxed server).
// Nothing here imports opencode, so it is tested with Node alone.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path"

export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export function sandboxUsable(platform = process.platform): boolean {
  if (platform === "darwin")
    return spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore" }).status === 0
  if (platform !== "linux") return false
  return spawnSync("bwrap", ["--dev-bind", "/", "/", "--unshare-pid", "--", "true"], { stdio: "ignore" }).status === 0
}

/** opencode's own config, data and state directories for this environment. */
export function opencodeDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? "/nonexistent"
  const dir = (xdg: string | undefined, fallback: string) => join(xdg && isAbsolute(xdg) ? xdg : join(home, fallback), "opencode")
  return [dir(env.XDG_CONFIG_HOME, ".config"), dir(env.XDG_DATA_HOME, ".local/share"), dir(env.XDG_STATE_HOME, ".local/state")]
}

/**
 * Paths an agent shell must not read. One list: opencode's directories (absolute XDG or the HOME default),
 * ssh, gnupg, cloud and kube credentials, gh, docker, netrc, npm and pypi tokens, and macOS keychains.
 */
export function credentialReadPaths(env: NodeJS.ProcessEnv, platform = process.platform): string[] {
  const home = env.HOME ?? "/nonexistent"
  const paths = [
    ...opencodeDirs(env),
    join(home, ".ssh"),
    join(home, ".gnupg"),
    join(home, ".aws"),
    join(home, ".config", "gh"),
    join(home, ".config", "gcloud"),
    join(home, ".kube"),
    join(home, ".docker", "config.json"),
    join(home, ".netrc"),
    join(home, ".npmrc"),
    join(home, ".pypirc"),
  ]
  if (platform === "darwin") paths.push(join(home, "Library", "Keychains"))
  return paths
}

const expandHome = (path: string, env: NodeJS.ProcessEnv) =>
  path === "~" || path.startsWith("~/") ? join(env.HOME ?? "/nonexistent", path.slice(2)) : path

/** Credential paths plus config extras, minus any list entry that an explicit allow_read sits on or under. */
export function readDenies(env: NodeJS.ProcessEnv, extra: string[] = [], allow: string[] = [], platform = process.platform): { active: string[]; removed: string[] } {
  const allowAbs = allow.map((p) => resolve(expandHome(p, env)))
  const listed = [...credentialReadPaths(env, platform), ...extra.map((p) => resolve(expandHome(p, env)))]
  const removed: string[] = []
  const active = listed.filter((path) => {
    const hit = allowAbs.some((a) => a === path || a.startsWith(path + sep))
    if (hit) removed.push(path)
    return !hit
  })
  return { active, removed }
}

/** Directories and files an agent's shell and file tools must not write. */
export function protectedPaths(root: string, env: NodeJS.ProcessEnv): string[] {
  const opencode = opencodeDirs(env)
  for (const d of opencode) mkdirSync(d, { recursive: true })
  return [join(root, ".board"), join(root, ".opencode"), join(root, "opencode.jsonc"), join(root, "opencode.json"), ...opencode]
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

function realPath(path: string): string {
  try { return realpathSync(path) }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    return join(realPath(dirname(path)), basename(path))
  }
}

function seatbeltPaths(paths: string[]): string[] {
  const literal = (path: string) => {
    if (/\p{Cc}/u.test(path)) throw new Error("Seatbelt path contains a control character")
    return JSON.stringify(path)
  }
  const out = new Set<string>()
  for (const path of paths) {
    out.add(literal(path))
    const absolute = resolve(path)
    const real = realPath(absolute)
    if (real !== absolute || !path.startsWith("/")) out.add(literal(real))
  }
  return [...out]
}

export function seatbeltProfile(protectedPaths: string[], denyRead: string[] = []): string {
  const writes = seatbeltPaths(protectedPaths).map((p) => `  (subpath ${p})\n`).join("")
  const reads = seatbeltPaths(denyRead)
  const readDeny = reads.length ? `(deny file-read*\n${reads.map((p) => `  (subpath ${p})\n`).join("")})\n` : ""
  const ps = `(allow process-exec (with no-sandbox)\n  (literal "/bin/ps")\n)\n`
  return `(version 1)\n(allow default)\n(deny file-write*\n${writes})\n${readDeny}${ps}`
}

/** POSIX unset of OPENCODE and OPENCODE_*. No apostrophe: one single-quoted script for bash, dash, zsh and fish. */
const stripOpencode = `eval $(env | sed -n "s/^\\(OPENCODE[A-Za-z0-9_]*\\)=.*/unset \\1;/p"); `

function scratchFile(body: string | Buffer): string {
  const file = join(mkdtempSync(join(tmpdir(), "ob-sb-")), "args")
  writeFileSync(file, body)
  return file
}

function readMaskArgs(paths: string[]): string[] {
  const args: string[] = []
  for (const path of paths) {
    if (!existsSync(path)) continue
    let real = path
    try { real = realpathSync(path) } catch { /* keep the path that exists */ }
    let dir = false
    try { dir = statSync(real).isDirectory() } catch { continue }
    if (dir) args.push("--tmpfs", real)
    else args.push("--ro-bind", "/dev/null", real)
  }
  return args
}

/** The command to run instead. Protected paths stay in a side file, not in this string, so an opencode deny on those paths matches only a command that cites them. */
export function wrapShell(command: string, shell: string, protectedDirs: string[], platform = process.platform, denyRead: string[] = []): string {
  if (platform === "darwin") {
    const file = scratchFile(seatbeltProfile(protectedDirs, denyRead))
    return `exec /bin/sh -c '${stripOpencode}exec /usr/bin/sandbox-exec -f "$1" "$2" -c "$3"' sh ${q(file)} ${q(shell)} ${q(command)}`
  }
  const hidden = new Set(denyRead.filter((p) => existsSync(p)).map((p) => { try { return realpathSync(p) } catch { return p } }))
  const binds = protectedDirs.filter((p) => existsSync(p) && !hidden.has(p) && !hidden.has((() => { try { return realpathSync(p) } catch { return p } })())).flatMap((p) => ["--ro-bind", p, p])
  const args = ["--dev-bind", "/", "/", ...binds, ...readMaskArgs(denyRead), "--unshare-pid", "--die-with-parent"]
  const file = scratchFile(Buffer.from(args.join("\0") + "\0"))
  return `exec /bin/sh -c '${stripOpencode}exec bwrap --args 3 3<"$1" -- "$2" -c "$3"' sh ${q(file)} ${q(shell)} ${q(command)}`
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

/** True when a file tool would write outside the project root, after resolving symlinks. */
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
