import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { gitBin, gitEnv } from "./root.ts"
import type { BoardRecord } from "./store.ts"

function git(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const run = spawnSync(gitBin(), args, { cwd, encoding: "utf8", timeout: 8000, env: gitEnv() })
  return { status: run.status ?? 1, stdout: run.stdout ?? "", stderr: run.stderr ?? "" }
}

export function decisionSlug(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "")
  return slug || "decision"
}

export function domainTag(tags: readonly string[], domains: readonly string[]): string | null {
  const names = new Set(domains)
  return tags.find((tag) => names.has(tag)) ?? null
}

export function decisionMarkdown(record: BoardRecord, tag: string | null, approved: string): string {
  const acceptance = record.fields.acceptance
  const acceptanceLines = Array.isArray(acceptance)
    ? acceptance.map((item) => {
      const row = item as { id?: string; text?: string; state?: string }
      const state = typeof row.state === "string" && row.state ? row.state : (record.status === "approved" || record.status === "done") ? "x" : "todo"
      return `- [${state}] ${row.id ?? ""}: ${row.text ?? ""}`
    }).join("\n")
    : typeof acceptance === "string" ? acceptance : ""
  const scope = record.fields.scope as { in?: string[]; out?: string[] } | undefined
  const list = (items?: string[]) => (items ?? []).map((item) => `- ${item}`).join("\n")
  const risks = Array.isArray(record.fields.risks)
    ? record.fields.risks.map((item) => {
      const row = item as { level?: string; text?: string }
      return `- ${row.level ? `[${row.level}] ` : ""}${row.text ?? ""}`
    }).join("\n")
    : ""
  return [
    `# ${record.title}`,
    "",
    `- id: ${record.id}`,
    `- domain: ${tag ?? "none"}`,
    `- status: ${record.status}`,
    `- approved: ${approved}`,
    "",
    record.body ?? "",
    "",
    "## Goal",
    "",
    typeof record.fields.goal === "string" ? record.fields.goal : "",
    "",
    "## Acceptance",
    "",
    acceptanceLines,
    "",
    "## Scope",
    "",
    "In:",
    list(scope?.in),
    "",
    "Out:",
    list(scope?.out),
    "",
    "## Risks",
    "",
    risks,
    "",
  ].join("\n")
}

function existingName(dir: string, id: string): string | undefined {
  if (!existsSync(dir)) return
  return readdirSync(dir).filter((name) => name.startsWith(`${id}-`) && name.endsWith(".md")).sort()[0]
}

function ownWorkTree(project: string): boolean {
  const run = git(project, ["rev-parse", "--show-toplevel"])
  if (run.status !== 0) return false
  try { return realpathSync(run.stdout.trim()) === realpathSync(project) } catch { return false }
}

function busyReason(project: string): string | undefined {
  for (const [name, reason] of [["MERGE_HEAD", "merge in progress"], ["rebase-merge", "rebase in progress"], ["rebase-apply", "rebase in progress"]] as const) {
    const path = git(project, ["rev-parse", "--git-path", name])
    if (path.status !== 0) continue
    if (existsSync(resolve(project, path.stdout.trim()))) return reason
  }
}

export function publishDecision(project: string, record: BoardRecord, tag: string | null, when: Date, commit: boolean):
  { ok: true; path: string; commit?: string } | { ok: false; path?: string; reason: string } {
  const dir = join(project, "decisions")
  mkdirSync(dir, { recursive: true })
  const name = existingName(dir, record.id) ?? `${record.id}-${decisionSlug(record.title)}.md`
  const rel = join("decisions", name)
  writeFileSync(join(project, rel), decisionMarkdown(record, tag, when.toISOString().slice(0, 10)))
  if (!commit) return { ok: true, path: rel }
  if (!ownWorkTree(project)) return { ok: false, path: rel, reason: "not a git work tree" }
  const busy = busyReason(project)
  if (busy) return { ok: false, path: rel, reason: busy }
  const added = git(project, ["add", "--", rel])
  if (added.status !== 0) return { ok: false, path: rel, reason: (added.stderr || added.stdout).trim().slice(0, 200) || "git add failed" }
  const title = record.title.replace(/[\r\n]+/g, " ").replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 72)
  const committed = git(project, ["commit", "--only", "-m", `Record decision ${record.id}: ${title}`, "--", rel])
  if (committed.status !== 0) {
    git(project, ["restore", "--staged", "--", rel])
    return { ok: false, path: rel, reason: (committed.stderr || committed.stdout).trim().slice(0, 200) || "git commit failed" }
  }
  const head = git(project, ["rev-parse", "HEAD"])
  if (head.status !== 0) return { ok: false, path: rel, reason: "git commit did not produce a revision" }
  return { ok: true, path: rel, commit: head.stdout.trim() }
}
