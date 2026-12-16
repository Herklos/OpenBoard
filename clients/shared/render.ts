// Pure text of a views() JSON value. No color, no board access. Cells that do not fit end with ….
import { relationLines } from "../../src/relations.ts"

const ELLIPSIS = "…"
const VISIBLE = "\uFFFD"
export const VIEW_MENU = [
  ["needs", "Needs me"],
  ["board", "Board"],
  ["agents", "Agents"],
  ["failures", "Failures"],
  ["roadmap", "Roadmap"],
  ["release", "Release"],
  ["activity", "Activity"],
] as const

export type SharedView = (typeof VIEW_MENU)[number][0]

export const COLUMN_LABELS: Record<string, string> = {
  queued: "Queued",
  in_progress: "In progress",
  in_review: "In review",
  needs_you: "Needs you",
  done: "Done",
  held: "Held",
  failed: "Failed",
}

type HistoryLine = { ts: string; event: string; reason?: string; by?: { role?: string }; milestone?: string }

function neutralize(text: string): string {
  return text
    .replace(/\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, VISIBLE)
    .replace(/[\u0000-\u001F\u007F\u0080-\u009F]/g, VISIBLE)
}

export function blockerText(blocker: unknown, fallbackSince?: string): string {
  if (typeof blocker === "string") return blocker
  if (!blocker || typeof blocker !== "object" || !("cause" in blocker) || typeof blocker.cause !== "string") return ""
  return [("kind" in blocker && blocker.kind) || "other", blocker.cause, ("since" in blocker ? blocker.since : undefined) ?? fallbackSince].filter(Boolean).join(" · ")
}

function historyLine(entry: HistoryLine): string {
  if (entry.milestone) return `${entry.ts} ${entry.milestone}`
  if (entry.event === "requeued") return `${entry.ts} requeued by owner${entry.reason ? ` ${entry.reason}` : ""}`
  const name = entry.event === "filed" ? "filed" : entry.event === "claimed" ? "claim" : entry.event === "submitted" ? "submit" : entry.event === "accepted" || entry.event === "rejected" ? "verify" : entry.event === "approved" ? "decision" : entry.event
  return `${entry.ts} ${name}${entry.by?.role ? ` ${entry.by.role}` : ""}${entry.reason ? ` ${entry.reason}` : ""}`
}

function fitWidth(text: string, width: number): string {
  const chars = [...text]
  if (chars.length <= width) return text
  if (width <= 1) return ELLIPSIS
  return chars.slice(0, width - 1).join("") + ELLIPSIS
}

function line(text: string, width: number): string {
  return fitWidth(neutralize(text), width)
}

/** Text render of a views() result. No color. Cells that do not fit end with …. */
export function renderViews(result: Record<string, unknown>, width = 80): string {
  const lines: string[] = []
  const push = (text: string) => lines.push(line(text, width))
  if (result.needs && typeof result.needs === "object") {
    const needs = result.needs as { items?: { id: string; kind: string; ageSeconds: number; title: string; blockers?: unknown[] }[]; truncated?: boolean }
    push(`needs${needs.truncated ? " (truncated)" : ""}`)
    if (!needs.items?.length) push("  (none)")
    for (const item of needs.items ?? []) {
      push(`  ${item.id}  ${item.kind}  ${item.ageSeconds}s  ${item.title}`)
      for (const blocker of item.blockers ?? []) push(`    ${blockerText(blocker)}`)
    }
  }
  if (result.board && typeof result.board === "object") {
    const board = result.board as { kind?: string; columns?: { id: string; cards?: { id: string; step: string; role: string | null; title: string; tags: string[]; blocked: string | null; lease: { role: string; session: string; expiresAt: string } | null; work?: { branch: string | null; worktree: string | null; commit: string | null } | null }[]; truncated?: boolean }[]; truncated?: boolean }
    push(`board ${board.kind ?? "task"}${board.truncated ? " (truncated)" : ""}`)
    for (const column of board.columns ?? []) {
      push(`  ${COLUMN_LABELS[column.id] ?? column.id}${column.truncated ? " (truncated)" : ""}`)
      if (!column.cards?.length) push("    (none)")
      for (const card of column.cards ?? []) {
        const lease = card.lease ? `  lease ${card.lease.role} ${card.lease.session} until ${card.lease.expiresAt}` : ""
        const blocked = card.blocked ? `  ${card.blocked}` : ""
        const tags = card.tags.length ? `  ${card.tags.join(",")}` : ""
        const work = card.work?.branch ? `  work: ${card.work.branch}` : card.work?.commit ? `  work: commit ${card.work.commit}` : card.work?.worktree ? `  work: ${card.work.worktree}` : ""
        push(`    ${card.id}  ${card.step}  ${card.role ?? "-"}  ${card.title}${tags}${lease}${blocked}${work}`)
      }
    }
  }
  if (result.agents && typeof result.agents === "object") {
    const agents = result.agents as { roles?: { role: string; class: string; family: string; model: string; state: { kind: string; detail: string }; lastExit: { outcome: string } | null; consecutiveFailures: number; startsToday: number; dailyLimit: number }[] }
    push("agents")
    for (const agent of agents.roles ?? []) {
      const exit = agent.lastExit ? agent.lastExit.outcome : "none"
      push(`  ${agent.role}  ${agent.class}  ${agent.family}  ${agent.model}  ${agent.state.kind}  ${agent.state.detail}  exit ${exit}  failures ${agent.consecutiveFailures}  starts ${agent.startsToday}/${agent.dailyLimit}`)
    }
  }
  if (result.failures && typeof result.failures === "object") {
    const failures = result.failures as { events?: { ts: string; role: string; causeKind: string; message: string; record: string | null }[]; records?: { id: string; reason: string }[]; truncated?: boolean }
    push(`failures${failures.truncated ? " (truncated)" : ""}`)
    for (const event of failures.events ?? []) push(`  ${event.ts}  ${event.role}  ${event.causeKind}  ${event.record ?? "-"}  ${event.message}`)
    for (const record of failures.records ?? []) push(`  record ${record.id}  ${record.reason}`)
    if (!failures.events?.length && !failures.records?.length) push("  (none)")
  }
  if (result.roadmap && typeof result.roadmap === "object") {
    const roadmap = result.roadmap as { nodes?: { id: string; title: string; percent: number; children?: { id: string; title: string; percent?: number; children?: never[] }[] }[]; risks?: { id: string; title: string }[]; ideas?: { id: string; title: string }[]; truncated?: boolean }
    push(`roadmap${roadmap.truncated ? " (truncated)" : ""}`)
    const walk = (nodes: { id: string; title: string; percent: number; children?: { id: string; title: string; percent?: number; children?: never[] }[] }[] | undefined, indent: string) => {
      for (const node of nodes ?? []) {
        push(`${indent}${node.id}  ${node.percent}%  ${node.title}`)
        walk(node.children as never, indent + "  ")
      }
    }
    walk(roadmap.nodes, "  ")
    for (const risk of roadmap.risks ?? []) push(`  risk ${risk.id}  ${risk.title}`)
    for (const idea of roadmap.ideas ?? []) push(`  idea ${idea.id}  ${idea.title}`)
    if (!roadmap.nodes?.length && !roadmap.risks?.length && !roadmap.ideas?.length) push("  (none)")
  }
  if (result.release && typeof result.release === "object") {
    const release = result.release as { releases?: { id: string; title: string; status: string; blockers: { id: string }[] }[]; truncated?: boolean }
    push(`release${release.truncated ? " (truncated)" : ""}`)
    if (!release.releases?.length) push("  (none)")
    for (const item of release.releases ?? []) push(`  ${item.id}  ${item.status}  ${item.title}  blockers ${item.blockers.length}`)
  }
  if (result.activity && typeof result.activity === "object") {
    const activity = result.activity as { events?: { ts: string; actor: string; verb: string; record: string | null; detail: string }[]; truncated?: boolean }
    push(`activity${activity.truncated ? " (truncated)" : ""}`)
    if (!activity.events?.length) push("  (none)")
    for (const event of activity.events ?? []) push(`  ${event.ts}  ${event.actor}  ${event.verb}  ${event.record ?? "-"}  ${event.detail}`)
  }
  if (result.record && typeof result.record === "object") {
    const record = result.record as {
      id: string; title: string; kind: string; status: string; phase: string; step: string; body: string
      tags: string[]; links: { type: string; target: string }[]; cites?: string[]
      relations?: Parameters<typeof relationLines>[0]["relations"]
      rollup?: { done: number; total: number }
      lease?: { role: string; session: string; expiresAt: string } | null
      reason?: string | null; pending?: string | null; blockers?: unknown[]
      lastVerdict?: { verdict: string; role: string | null; reason: string | null } | null
      history?: HistoryLine[]
      branch?: { name: string; head: string; ahead: number; merged: boolean } | null
    }
    push(`${record.id}  ${record.title}`)
    push(`kind: ${record.kind}  status: ${record.status}  phase: ${record.phase}  step: ${record.step}`)
    if (record.cites?.length) push(`cites: ${record.cites.join(", ")}`)
    if (record.tags.length) push(`tags: ${record.tags.join(", ")}`)
    if (record.relations) for (const row of relationLines(record)) push(row)
    else for (const link of record.links) push(`${link.type}: ${link.target}`)
    if (record.lease) push(`lease: ${record.lease.role} ${record.lease.session} until ${record.lease.expiresAt}`)
    if (record.reason) push(`reason: ${record.reason}`)
    if (record.pending) push(`pending: ${record.pending}`)
    for (const blocker of record.blockers ?? []) push(`  ${blockerText(blocker)}`)
    if (record.branch) push(`branch: ${record.branch.name}  ${record.branch.head}  ahead ${record.branch.ahead}  merged ${record.branch.merged ? "yes" : "no"}`)
    if (record.lastVerdict) push(`last verdict: ${record.lastVerdict.verdict} by ${record.lastVerdict.role ?? "unknown"}${record.lastVerdict.reason ? ` — ${record.lastVerdict.reason}` : ""}`)
    if (record.body) push(record.body)
    const history = record.history ?? []
    if (history.length) {
      push("history:")
      const shown = history.length > 20 ? history.slice(-20) : history
      if (history.length > 20) push(`  ${ELLIPSIS}`)
      for (const entry of shown) push(`  ${historyLine(entry)}`)
    }
  }
  if (result.truncated === true) push("(truncated)")
  return lines.join("\n")
}
