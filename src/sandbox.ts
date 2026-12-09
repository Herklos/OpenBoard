// Tier 3: agent shell commands run inside bubblewrap with the board, the opencode project files and opencode's own
// config, data and state directories read-only (a plugin dropped there is code run by the unsandboxed server).
// Nothing here imports opencode, so it is tested with Node alone.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync } from "node:fs"
import { join, resolve, sep } from "node:path"

export type Rule = { action: string; resource: string; effect: "allow" | "deny" | "ask" }

export function bwrapUsable(): boolean {
  return spawnSync("bwrap", ["--dev-bind", "/", "/", "--unshare-pid", "--", "true"], { stdio: "ignore" }).status === 0
}

/** opencode's own config, data and state directories for this environment. */
export function opencodeDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? "/nonexistent"
  return [env.XDG_CONFIG_HOME ?? join(home, ".config"), env.XDG_DATA_HOME ?? join(home, ".local", "share"), env.XDG_STATE_HOME ?? join(home, ".local", "state")].map((d) => join(d, "opencode"))
}

/** Directories and files an agent's shell and file tools must not write. */
export function protectedPaths(root: string, env: NodeJS.ProcessEnv): string[] {
  const opencode = opencodeDirs(env)
  for (const d of opencode) mkdirSync(d, { recursive: true })
  return [join(root, ".board"), join(root, ".opencode"), join(root, "opencode.jsonc"), join(root, "opencode.json"), ...opencode]
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The command to run instead: same shell and cwd, read-only protected paths, own PID namespace. */
export function wrapShell(command: string, shell: string, protectedDirs: string[]): string {
  const ro = protectedDirs.filter((p) => existsSync(p)).map((p) => `--ro-bind ${q(p)} ${q(p)}`).join(" ")
  return `exec bwrap --dev-bind / / ${ro} --unshare-pid --die-with-parent -- ${q(shell)} -c ${q(command)}`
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

/** True when a file tool call would write a protected path. */
export function writesProtected(root: string, protectedDirs: string[], tool: string, input: unknown): boolean {
  if (!FILE_TOOLS.has(tool)) return false
  const o = (input ?? {}) as Record<string, unknown>
  const paths = [o.path, o.filePath, o.file_path].filter((v): v is string => typeof v === "string")
  for (const v of Object.values(o)) if (typeof v === "string") for (const m of v.matchAll(/^(?:\*\*\* \w+ File: |\+\+\+ b\/)(.+)$/gm)) paths.push(m[1]!)
  return paths.some((p) => protectedDirs.some((d) => resolve(root, p) === d || resolve(root, p).startsWith(d + sep)))
}
