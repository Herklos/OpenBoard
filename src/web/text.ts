export type ScreenName = "needs" | "board" | "agents" | "failures" | "roadmap" | "release" | "activity"

export const SCREEN_LABEL: Record<ScreenName, string> = {
  needs: "Needs me",
  board: "Board",
  agents: "Agents",
  failures: "Failures",
  roadmap: "Roadmap",
  release: "Release",
  activity: "Activity",
}

export const NAV_MAIN = ["needs", "board", "agents", "activity"] as const
export const NAV_MORE = ["failures", "roadmap", "release"] as const

export const KIND_LABEL: Record<string, string> = {
  task: "Tasks",
  spec_row: "Spec rows",
  epic: "Epics",
  milestone: "Milestones",
  roadmap_phase: "Phases",
  release: "Releases",
  bug: "Bugs",
  risk: "Risks",
  idea: "Ideas",
}
export const KIND_KEYS = Object.keys(KIND_LABEL)

export const STATE_TEXT: Record<string, { text: string; command: string; after?: string }> = {
  live: { text: "Live · updated {when}", command: "" },
  reconnecting: { text: "Reconnecting… the page updates when the stream returns.", command: "" },
  "journal stopped": {
    text: "No opencode server is writing this board. You are seeing the last known state (last event {when}). To resume: open opencode in this project, or run",
    command: "openboard status",
  },
  "token missing": {
    text: "No token. Open the URL printed by",
    command: "openboard web",
    after: "(the token is in the part after #, shown once).",
  },
}

export const EMPTY: Record<ScreenName, string> = {
  needs: "Nothing is waiting on you. The agents are working on their own.",
  board: "No cards on this board.",
  agents: "No roles configured.",
  failures: "No failures recorded.",
  roadmap: "No phases on the roadmap.",
  release: "No release in progress.",
  activity: "No events yet.",
}

export const COLUMN_LABEL: Record<string, { label: string; mark: string }> = {
  queued: { label: "Queued", mark: "○" },
  in_progress: { label: "In progress", mark: "▶" },
  in_review: { label: "In review", mark: "◆" },
  needs_you: { label: "Needs you", mark: "!" },
  done: { label: "Done", mark: "✓" },
  held: { label: "Held", mark: "–" },
  failed: { label: "Failed", mark: "×" },
}

export const AGENT_LOOK: Record<string, { label: string; mark: string; cls: string }> = {
  running: { label: "Running", mark: "▶", cls: "in_progress" },
  waiting: { label: "Waiting", mark: "○", cls: "queued" },
  suspended: { label: "Suspended", mark: "!", cls: "needs_you" },
  off: { label: "Off", mark: "–", cls: "held" },
}

export const copyLabel = "Copy"
export const backLabel = "Back"
export const allLabel = "All"
export const moreLabel = "More"
export const replyTitle = "Reply"
export const replyLead = "This page is read-only. Run this in your terminal or in opencode:"
export const replyWriteLead = "Use the buttons below, or run this in your terminal or in opencode:"
export const remedyTitle = "Remedy"
export const remedyLead = "Read the cause, then run"
export const filtersLabel = "Filters"
export const screensLabel = "Screens"
export const historyTitle = "History"
export const blockersTitle = "Blockers"
export const unknownDate = "Unknown date"
export const unknownWhen = "some time ago"
export const noDetail = "No detail."
export const modelLabel = "model"
export const listCut = "List truncated."
export const otherKind = "Other"
export const doneStep = "Done"
export const todoStep = "To do"
export const skipLabel = "Skip to content"
export const helpText = "Keys 1 to 7: screens. ?: this help. Escape: close the detail."
export const closeLabel = "Close"
export const shellLang = "en"

export function showMore(count: number): string {
  return `Show ${count} more`
}

export function waitingChip(id: string): string {
  return `waits for ${id}`
}

export function progressLabel(done: number, total: number): string {
  return `${done} of ${total} done`
}

export function missingTokenText(): string {
  const entry = STATE_TEXT["token missing"]!
  return `${entry.text} ${entry.command} ${entry.after ?? ""}`.trim()
}

export function ago(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 5) return "just now"
  if (s < 60) return `${s} s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  const rem = m % 60
  if (h < 48) return rem ? `${h} h ${rem} min ago` : `${h} h ago`
  return `${Math.floor(h / 24)} d ago`
}

export function formatUtc(ms: number): string {
  const iso = new Date(ms).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
}

export function kindLabel(kind: string): string {
  if (KIND_LABEL[kind]) return KIND_LABEL[kind]
  const clean = kind.replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  if (!clean) return otherKind
  return clean.charAt(0).toUpperCase() + clean.slice(1)
}

export const ACTION_TEXT = {
  note: "Note",
  approve: "Approve",
  reject: "Reject",
  requeue: "Requeue",
  kind: "Kind",
  title: "Title",
  body: "Body",
  file: "File",
  stop: "Stop runner",
  start: "Start",
  resume: "Resume",
}

export const WRITE_TTL_MS = 30 * 60 * 1000

export function storeWriteToken(token: string, now: number): string {
  return JSON.stringify({ token, expires: now + WRITE_TTL_MS })
}

export function readWriteToken(raw: string | null, now: number): string {
  if (!raw) return ""
  try {
    const parsed = JSON.parse(raw) as { token?: unknown; expires?: unknown }
    if (!parsed || typeof parsed.token !== "string" || typeof parsed.expires !== "number") return ""
    if (!(now < parsed.expires)) return ""
    return parsed.token
  } catch {
    return ""
  }
}

export function schemeFromHash(hash: string): "" | "light" | "dark" {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  if (params.get("debug") !== "layout") return ""
  const scheme = params.get("scheme")
  return scheme === "light" || scheme === "dark" ? scheme : ""
}
