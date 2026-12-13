import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { join, relative } from "node:path"
import { ignoreLines, journalCommit } from "./install.ts"
import { gitEnv } from "./root.ts"

export type AuditRow = { path: string; problem: "local_tracked" | "shared_ignored"; rule?: string }

const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&")

function matcher(pattern: string): RegExp {
  const body = pattern.replace(/\/$/, "").split("**/").map((part) => part.split("*").map(escape).join("[^/]*")).join("(?:.*/)?")
  return new RegExp(`^${body}${pattern.endsWith("/") ? "(?:/.*)?" : ""}$`)
}

/** Local means OpenBoard writes it for one machine or run, so git ignores it. Everything else under .board and .opencode is shared. */
export function isLocal(path: string, commitJournal: boolean): boolean {
  return ignoreLines(commitJournal).some((pattern) => matcher(pattern).test(path))
}

const files = (root: string, dir: string): string[] =>
  readdirSync(join(root, dir), { recursive: true, withFileTypes: true, encoding: "utf8" })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))

function git(root: string, args: string[], input?: string) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8", env: gitEnv(), input, timeout: 5000 })
}

/** Tracked local paths and ignored shared paths under .board and .opencode, or undefined when this is not a git checkout. */
export function auditGit(root: string): AuditRow[] | undefined {
  if (git(root, ["rev-parse", "--is-inside-work-tree"]).status !== 0) return
  const commit = journalCommit(root)
  const present = [".board", ".opencode"].flatMap((dir) => { try { return files(root, dir) } catch { return [] } })
  const tracked = new Set(git(root, ["ls-files", "-z", "--", ".board", ".opencode"]).stdout.split("\0").filter(Boolean))
  const ignored = new Map<string, string>()
  const fields = git(root, ["check-ignore", "--no-index", "-v", "-z", "--stdin"], present.join("\0") + "\0").stdout.split("\0")
  for (let i = 0; i + 3 < fields.length; i += 4)
    if (!fields[i + 2]!.startsWith("!")) ignored.set(fields[i + 3]!, `${fields[i]}:${fields[i + 1]}`)
  return present.sort().flatMap((path): AuditRow[] => {
    if (isLocal(path, commit)) return tracked.has(path) && path !== ".board/log/events.ndjson" ? [{ path, problem: "local_tracked" }] : []
    const rule = ignored.get(path)
    return rule ? [{ path, problem: "shared_ignored", rule }] : []
  })
}

/** Lines of the project .gitignore that hide a shared path. */
export function sharedIgnoreLines(rows: AuditRow[]): number[] {
  return [...new Set(rows.flatMap((row) => {
    const match = row.problem === "shared_ignored" ? /^\.gitignore:(\d+)$/.exec(row.rule ?? "") : null
    return match ? [Number(match[1])] : []
  }))]
}
