import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { commitFlags, ignoreLines, type CommitFlags } from "./install.ts"
import { gitEnv } from "./root.ts"

export type AuditRow = { path: string; problem: "local_tracked" | "shared_ignored"; rule?: string }

const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&")

function matcher(pattern: string): RegExp {
  const body = pattern.replace(/\/$/, "").split("**/").map((part) => part.split("*").map(escape).join("[^/]*")).join("(?:.*/)?")
  return new RegExp(`^${body}${pattern.endsWith("/") ? "(?:/.*)?" : ""}$`)
}

/** Local means OpenBoard writes it for one machine or run, so git ignores it. Everything else under .board and .opencode is shared. */
export function isLocal(path: string, flags: CommitFlags = {}): boolean {
  return ignoreLines(flags).some((pattern) => matcher(pattern).test(path))
}

const files = (root: string, dir: string): string[] =>
  readdirSync(join(root, dir), { recursive: true, withFileTypes: true, encoding: "utf8" })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))

function git(root: string, args: string[], input?: string) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv(), input, timeout: 5000 })
}

const present = (root: string) => [".board", ".opencode"].flatMap((dir) => { try { return files(root, dir) } catch { return [] } })

/** Shared files on disk. A repair matches ignore patterns against these, not against git's last matching rule. */
export function sharedPaths(root: string): string[] {
  const flags = commitFlags(root)
  return present(root).filter((path) => !isLocal(path, flags))
}

function glob(pattern: string): string {
  let out = ""
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith("**/", i)) { out += "(?:.*/)?"; i += 2; continue }
    if (pattern.startsWith("**", i)) { out += ".*"; i += 1; continue }
    const char = pattern[i]!
    out += char === "*" ? "[^/]*" : escape(char)
  }
  return out
}

function hides(pattern: string, path: string): boolean {
  let body = pattern
  if (body.startsWith("\\") && (body[1] === "#" || body[1] === "!")) body = body.slice(1)
  const dir = body.endsWith("/")
  if (dir) body = body.slice(0, -1)
  const anchored = body.startsWith("/") || body.includes("/")
  if (body.startsWith("/")) body = body.slice(1)
  const rest = `${glob(body)}${dir ? "(?:/.*)?" : ""}`
  return new RegExp(anchored ? `^${rest}$` : `(?:^|/)${rest}$`).test(path)
}

/** Tracked local paths and ignored shared paths under .board and .opencode, or undefined when this is not a git checkout. */
export function auditGit(root: string): AuditRow[] | undefined {
  if (git(root, ["rev-parse", "--is-inside-work-tree"]).status !== 0) return
  const flags = commitFlags(root)
  const onDisk = present(root)
  const onDiskSet = new Set(onDisk)
  const tracked = new Set(git(root, ["ls-files", "-z", "--", ".board", ".opencode"]).stdout.split("\0").filter(Boolean))
  const ignored = new Map<string, string>()
  const fields = git(root, ["check-ignore", "--no-index", "-v", "-z", "--stdin"], onDisk.join("\0") + "\0").stdout.split("\0")
  for (let i = 0; i + 3 < fields.length; i += 4)
    if (!fields[i + 2]!.startsWith("!")) ignored.set(fields[i + 3]!, `${fields[i]}:${fields[i + 1]}`)
  return [...new Set([...onDisk, ...tracked])].sort().flatMap((path): AuditRow[] => {
    if (isLocal(path, flags)) return tracked.has(path) && path !== ".board/log/events.ndjson" ? [{ path, problem: "local_tracked" }] : []
    if (!onDiskSet.has(path)) return []
    const rule = ignored.get(path)
    return rule ? [{ path, problem: "shared_ignored", rule }] : []
  })
}

/** 1-based lines of a gitignore body that hide one of `shared`, including duplicates and overlapping patterns. */
export function sharedIgnoreLines(text: string, shared: string[]): number[] {
  const lines = text.split("\n")
  const out: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const pattern = lines[i]!.trim()
    if (!pattern || pattern.startsWith("#") || pattern.startsWith("!")) continue
    if (shared.some((path) => hides(pattern, path))) out.push(i + 1)
  }
  return out
}
