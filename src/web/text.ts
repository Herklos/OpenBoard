export type ScreenName = "needs" | "board" | "agents" | "failures" | "roadmap" | "release" | "activity" | "stats"

export const SCREEN_LABEL: Record<ScreenName, string> = {
  needs: "Needs me",
  board: "Board",
  agents: "Agents",
  failures: "Failures",
  roadmap: "Roadmap",
  release: "Release",
  activity: "Activity",
  stats: "Stats",
}

export const NAV_MAIN = ["needs", "board", "agents", "activity", "stats"] as const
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
  stats: "No finished tasks in this window.",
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
export const replyWriteLead = "Add a note if you like, then choose an action."
export const commandsLabel = "CLI commands"
export const commandsLead = "Run one of these in your terminal or in opencode:"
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
export const helpText = "Keys 1 to 8: screens. ?: this help. Escape: close the detail."
export const closeLabel = "Close"
export const shellLang = "en"
export const SCHEME_KEY = "openboard-scheme"
export const schemeToLight = "Switch to light theme"
export const schemeToDark = "Switch to dark theme"
export const schemeLightWord = "Light"
export const schemeDarkWord = "Dark"
export const schemeGlyph = "◐"
export const moreCaret = "▾"
export const railSummary = "Runner"
export const runnerTitle = "Runner"
export const fileTitle = "File a spec"
export const newLabel = "+ New"
export const composerTitle = "New record"
export const composerSpecHint = "A spec row goes to the planner, then waits for your approval."
export const composerTaskHint = "A task goes straight to the builder, then the reviewer."
export const composerBodyHint = "Plain text; new lines become spaces."
export const composerTitleError = "Enter a title."
export const composerQueuing = "Queuing…"
export const composerQueued = "Queued for the board"
export const composerFileAnother = "File another"
export const composerSubmit = "Queue"
export const composerSpecLabel = "Spec"
export const composerTaskLabel = "Task"

export function composerKindLabel(kind: string): string {
  return kind === "task" ? composerTaskLabel : composerSpecLabel
}

export function composerQueuedLine(kind: string, title: string): string {
  return `${composerKindLabel(kind)} · ${title}`
}

export function composerOpenId(id: string): string {
  return `Open ${id}`
}
export const detailsLabel = "Details"
export const parallelTitle = "Parallelism"
export const occupancyTitle = "Occupancy"
export const latestTitle = "Latest tasks"
export const taskIdLabel = "Task"
export const toastExpired = "session expired: open the URL printed by openboard web again"

export const STAT_COL = {
  wait: "Wait",
  build: "Build",
  reviewWait: "Review wait",
  review: "Review",
  total: "Total",
  human: "Human",
} as const

const amountFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 2 })

export function countText(value: number): string {
  return amountFormat.format(value)
}

export function percentText(value: number): string {
  return `${amountFormat.format(value * 100)}%`
}

export function startRole(role: string): string {
  return `${ACTION_TEXT.start} ${role}`
}

export function resumeRole(role: string): string {
  return `${ACTION_TEXT.resume} ${role}`
}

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
  body: "Description",
  file: "File it",
  stop: "Stop runner",
  start: "Start",
  resume: "Resume",
}

export function schemeChoice(stored: string | null, prefersLight: boolean): "light" | "dark" {
  if (stored === "light" || stored === "dark") return stored
  return prefersLight ? "light" : "dark"
}

export function duration(ms: number | string): string {
  if (typeof ms === "string") return ms
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rem = minutes % 60
  return rem ? `${hours} h ${rem} min` : `${hours} h`
}

export function actionVerb(action: string): string {
  if (action === "approve") return ACTION_TEXT.approve
  if (action === "reject") return ACTION_TEXT.reject
  if (action === "requeue") return ACTION_TEXT.requeue
  if (action === "file") return ACTION_TEXT.file
  if (action === "start") return ACTION_TEXT.start
  if (action === "runner_stop") return ACTION_TEXT.stop
  if (action === "runner_resume") return ACTION_TEXT.resume
  return action
}

export function toastQueued(verb: string, id: string, role = ""): string {
  if (!id && verb === ACTION_TEXT.file) return "Filed: queued."
  if (!id && role) return `${verb} ${role} queued.`
  if (!id) return `${verb} queued.`
  return `${verb} queued for ${id}. The board applies it in a moment.`
}

export function toastRefused(verb: string, id: string, reason: string): string {
  return `${verb} refused for ${id}: ${reason}.`
}

export function statsThroughput(rate: string, held: string, requeued: string, window: string): string {
  return `${rate} tasks an hour, ${held} held, ${requeued} requeued, window ${window}.`
}

export function statsSpan(since: string, until: string): string {
  return `since ${since} until ${until}`
}

export function statsParallel(max: string, average: string): string {
  return `max ${max}, average ${average}`
}

export function statsRoleMeta(sessions: string, idle: string, limit: string, failures: string): string {
  return `${sessions} sessions, ${idle} idle, limit ${limit}, failures ${failures}`
}

export function schemeFromHash(hash: string): "" | "light" | "dark" {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  if (params.get("debug") !== "layout") return ""
  const scheme = params.get("scheme")
  return scheme === "light" || scheme === "dark" ? scheme : ""
}
