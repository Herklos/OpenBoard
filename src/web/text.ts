import { countPhrase } from "../text.ts"
export { canonicalDomain, DOMAIN_ALIASES } from "../domain-alias.ts"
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
    text: "Actions queue in .board/inbox and apply when you run",
    command: "openboard up",
  },
  "token missing": {
    text: "No token. Open the URL printed by",
    command: "openboard web",
    after: "(the token is in the part after #, shown once).",
  },
  "token invalid": {
    text: "This link is invalid or expired. A new link is created each time openboard web starts.",
    command: "openboard web",
  },
}

const needsWorking = "Nothing needs you. The runner is working. New approvals appear here the moment an agent asks."

export const EMPTY: Record<ScreenName, string> = {
  needs: needsWorking,
  board: "No cards on this board.",
  agents: "No roles configured.",
  failures: "No failures recorded.",
  roadmap: "No phases on the roadmap.",
  release: "No release in progress.",
  activity: "No events yet.",
  stats: "No finished tasks in this window.",
}

export function emptyNeeds(runnerOn: boolean): string {
  return runnerOn
    ? needsWorking
    : "Nothing needs you. The runner is off. Start or resume it from the Agents screen when you want agents to work."
}

export const COLUMN_LABEL: Record<string, { label: string; icon: string }> = {
  queued: { label: "Backlog", icon: "clock" },
  in_progress: { label: "In progress", icon: "play" },
  in_review: { label: "In review", icon: "search" },
  needs_you: { label: "Needs you", icon: "alert" },
  done: { label: "Done", icon: "check" },
  held: { label: "Held", icon: "stop" },
  failed: { label: "Failed", icon: "x" },
}

export const AGENT_LOOK: Record<string, { label: string; icon: string; cls: string }> = {
  running: { label: "Running", icon: "play", cls: "in_progress" },
  waiting: { label: "Waiting", icon: "clock", cls: "queued" },
  suspended: { label: "Suspended", icon: "alert", cls: "needs_you" },
  off: { label: "Off", icon: "stop", cls: "held" },
}

export const copyLabel = "Copy"
export const allLabel = "All"
export const moreLabel = "More"
export const replyTitle = "Reply"
export const replyLead = "This page is read-only. Run this in your terminal or in opencode:"
export const remedyTitle = "Remedy"
export const remedyLead = "Read the cause, then run"
export const filtersLabel = "Filters"
export const screensLabel = "Screens"
export const historyTitle = "History"
export const blockersTitle = "Blockers"
export const unknownDate = "Unknown date"
export const unknownWhen = "some time ago"
export const modelLabel = "model"
export const listCut = "List truncated."
export const otherKind = "Other"
export const doneStep = "Done"
export const todoStep = "To do"
export const skipLabel = "Skip to content"
export const helpTitle = "Keyboard shortcuts"
export const helpNote = "Shortcuts do nothing while you type in a field, except ⌘K, ⌘J and Esc. On Windows and Linux use Ctrl for ⌘."
export const helpHint = "j k move · Enter open · ? all shortcuts"
export const HELP_GROUPS: { title: string; rows: { label: string; chords: string[][] }[] }[] = [
  { title: "Anywhere", rows: [
    { label: "New card", chords: [["N"]] },
    { label: "Search", chords: [["⌘", "K"], ["/"] ] },
    { label: "Orchestrator", chords: [["⌘", "J"]] },
    { label: "This sheet", chords: [["?"]] },
  ] },
  { title: "Lists", rows: [
    { label: "Next / previous", chords: [["j"], ["k"]] },
    { label: "Open", chords: [["Enter"]] },
    { label: "Leave the list", chords: [["Esc"]] },
  ] },
  { title: "Dialogs and drawers", rows: [
    { label: "Close", chords: [["Esc"]] },
    { label: "Submit", chords: [["⌘", "Enter"]] },
    { label: "Next field", chords: [["Tab"]] },
  ] },
]
export const jumpTitle = "Quick jump"
export const jumpInputLabel = "Search loaded cards and activity"
export const closeLabel = "Close"
export function searchLoadedLabel(n: number): string {
  return `Searching ${n} loaded items`
}
export const cancelLabel = "Cancel"
export const noteRequired = "Add a note so the next agent knows what to change."
export const decideHint = "Select Approve, Reject, or Requeue, then press Cmd or Ctrl+Enter."
export const takingLonger = "Taking longer than expected."
export const upCommand = "openboard up"
export const clearRejectedHint = "openboard inbox --clear-rejected"
export const todayLabel = "Today"
export const yesterdayLabel = "Yesterday"
export const oldestWaitingLabel = "Oldest waiting"
export const shellLang = "en"
export const SCHEME_KEY = "openboard-scheme"
export const schemeToLight = "Switch to light theme"
export const schemeToDark = "Switch to dark theme"
export const schemeToSystem = "Use system theme"
export const railSummary = "Runner"
export const runnerTitle = "Runner"
export const newLabel = "New"
export const composerReadOnly = "Read-only link"
export const readOnlyReason = "Read-only link: this page was opened with --read-only."
export const setupReadOnlyNote = "Read-only link: commands still copy; Dismiss needs a page opened without --read-only."
export const readOnlyNewTitle = `${composerReadOnly}. Restart with --write`
export const composerBodyHint = "What this is for and why it matters."
export const composerTitleError = "Enter a title."
export const composerQueuing = "Filing…"
export const composerQueued = "Queued for the board"
export const composerFileAnother = "File another"
export const composerSubmit = "File to inbox"
export const composerRemoveParent = "Remove parent"
export const composerParentRemoved = "Parent removed for this kind."
export const showMoreLabel = "Show more"
export const nothingHereYet = "Nothing here yet"
export const activityYou = "You"
export const stats7d = "7 d"
export const stats30d = "30 d"
export const activityAgents = "Agents"
export const activityFailures = "Failures"
export const activityProblems = "Problems"
export const showSystemEvents = "Show system events"
export const approvalType = "Approval"
export const questionType = "Question"
export const blockedType = "Blocked"
export const RECORD = {
  missingTitle: "Missing: title", goal: "Goal", acceptance: "Acceptance", scope: "Scope", in: "In", out: "Out",
  risks: "Risks", dependencies: "Dependencies", progress: "Progress", completedSpecs: "Completed specs", included: "Included",
  files: "Files", branch: "Branch", unstructured: "Unstructured", notes: "Notes", open: "Open record",
  details: "Details", history: "History", approveRelease: "Approve release", verdict: "verdict",
  approval: "Waiting for your approval", question: "Waiting for your reply", blocked: "Waiting to be requeued",
}
export const kpiCards = "Cards done"
export const kpiCycle = "Median cycle"
export const kpiTokens = "Tokens"
export const kpiSpend = "Spend"
export const throughputTitle = "Throughput"
export const timeTitle = "Where the time goes"
export const timeWorking = "Working"
export const timeYou = "Waiting on you"
export const timeMerge = "Waiting on a merge"
export const timeHeld = "Held"
export const usageByModel = "Usage by model"
export const statsDetails = "Details"
export const statsEmptyCharts = "Not enough data for charts yet."
export const maxParallelLabel = "Max parallelism"
export const statusLive = "Live"
export const statusOffline = "Offline"
export const statusStopped = "Runner stopped"
export const railJumpLabel = "Runner controls"
export const writerTitle = "Writer"
export const writerAliveLabel = "Writing"
export const writerStoppedLabel = "No writer"
export const recentActivityTitle = "Recent activity"
export const loadOlderLabel = "Load older"
export const ACTIVITY_LIMIT = 200

export function newEventsLabel(count: number): string {
  return count === 1 ? "1 new event" : `${count} new events`
}

export function composerKindLabel(kind: string): string {
  if (kind === "spec_row") return "Spec"
  return kind.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase())
}

export function composerHeading(kind: string, parent?: string, domain?: string): string {
  return `New ${composerKindLabel(kind).toLowerCase()}${domain ? ` in ${domain}` : ""}${parent ? ` · under ${parent}` : ""}`
}

export function composerParentLine(parent: string, domain?: string): string {
  return `Under ${parent}${domain ? ` · ${domain}` : ""}`
}

export function composerQueuedLine(kind: string, title: string): string {
  return `${composerKindLabel(kind)} · ${title}`
}

export function composerOpenId(id: string): string {
  return `Open ${id}`
}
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

export function invalidTokenText(): string {
  return STATE_TEXT["token invalid"]!.text
}

export function pasteUrlLabel(): string {
  return "Paste a new OpenBoard URL"
}

export function pasteUrlSubmit(): string {
  return "Connect"
}

export const authPasteHint = "127.0.0.1:…/#t=…"
export const authOrRun = "Or run"

/** Extract the board token from a pasted openboard web URL or bare #t= fragment. */
export function tokenFromPastedUrl(raw: string): string {
  const text = raw.trim()
  if (!text) return ""
  try {
    const url = new URL(text)
    const fromSearch = url.searchParams.get("t") || url.searchParams.get("token")
    if (fromSearch) return fromSearch
    const hash = url.hash.replace(/^#/, "")
    const params = new URLSearchParams(hash)
    const fromHash = params.get("t") || params.get("token")
    if (fromHash) return fromHash
    const compact = /^t=([^&]*)/.exec(hash)
    if (compact?.[1]) return decodeURIComponent(compact[1])
  } catch { /* not a full URL */ }
  const compact = /(?:^|[?#&])t=([^&]+)/.exec(text)
  if (compact?.[1]) return decodeURIComponent(compact[1])
  const legacy = /(?:^|[?#&])token=([^&]+)/.exec(text)
  if (legacy?.[1]) return decodeURIComponent(legacy[1])
  return ""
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

export const resumeRunner = "Resume runner"
export const startRunner = "Start runner"

export const ACTION_TEXT = {
  note: "Note",
  addNote: "Add note",
  approve: "Approve",
  reject: "Reject",
  requeue: "Requeue",
  kind: "Kind",
  title: "Title",
  body: "What and why",
  file: "File to inbox",
  stop: "Stop runner",
  start: "Start",
  resume: "Resume",
}

export type ThemeMode = "system" | "light" | "dark"

export function themeMode(stored: string | null): ThemeMode {
  if (stored === "light" || stored === "dark" || stored === "system") return stored
  return "system"
}

export function schemeChoice(stored: string | null, prefersLight: boolean): "light" | "dark" {
  const mode = themeMode(stored)
  if (mode === "light" || mode === "dark") return mode
  return stored === "system" && prefersLight ? "light" : "dark"
}

export function nextThemeMode(stored: string | null, prefersLight = false): ThemeMode {
  const mode = themeMode(stored)
  if (mode === "system") return schemeChoice(stored, prefersLight) === "light" ? "dark" : "light"
  if (mode === "light") return prefersLight ? "system" : "dark"
  return prefersLight ? "light" : "system"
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

export const needsSameCause = (ids: string[]) => `${ids.join(" · ")} same cause`
export const needsApplies = (ids: string[]) => `Applies to ${new Intl.ListFormat("en").format(ids)}`
export const needsRecommended = (label: string) => `${label} (recommended)`

export function actionVerb(action: string): string {
  if (action === "choose") return "Choice"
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
  return `${verb} queued for ${id}. Waiting for the board server.`
}

export function toastRefused(verb: string, id: string, reason: string): string {
  return `${verb} refused for ${id}: ${reason}.`
}

export function stalledNoWriter(verb: string, id: string): string {
  return `${verb} queued, but no board server is running. It applies when opencode starts, and only if ${id} is unchanged.`
}

export function refusedLine(reason: string): string {
  return `Not applied: ${reason}`
}

export function staleApprovalReason(id: string): string {
  return `${id} changed since you looked. Review it again.`
}

export function alreadyQueuedLine(id: string, verb: string): string {
  return `${id} already has ${verb} queued.`
}

export function unreadableLine(file: string): string {
  return `Could not read ${file} in .board/inbox/.`
}

export function queuedCountLabel(count: number): string {
  return `${count} queued`
}

export function oldestWaitingLine(age: string): string {
  return `${oldestWaitingLabel} · ${age}`
}

export function driftBanner(installed: string, current: string): string {
  return `This project's plugin is ${installed}, the CLI is ${current}. Run openboard doctor --fix, then restart openboard up.`
}

export function rejectedStatusLine(count: number, reason: string): string {
  return `${count} rejected · ${reason}`
}

export function localDayKey(ms: number): string {
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function localDayHeading(ms: number, now: number): string {
  const day = localDayKey(ms)
  const today = localDayKey(now)
  if (day === today) return todayLabel
  const yest = new Date(now)
  yest.setHours(0, 0, 0, 0)
  yest.setDate(yest.getDate() - 1)
  if (day === localDayKey(yest.getTime())) return yesterdayLabel
  const d = new Date(ms)
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]!
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()]!
  return `${weekday} ${d.getDate()} ${month}`
}

export function localDayTitle(ms: number): string {
  const d = new Date(ms)
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} local`
  return `${local} · ${formatUtc(ms)}`
}

export function relativeFromTs(dataTs: string, now: number): string | null {
  const ms = Number(dataTs)
  if (!Number.isFinite(ms)) return null
  return ago((now - ms) / 1000)
}

export function statsSpan(since: string, until: string): string {
  return `since ${since} until ${until}`
}

export function statsRoleMeta(sessions: string, idle: string, limit: string, failures: string): string {
  const n = Number(sessions)
  const label = Number.isInteger(n) && sessions === String(n) ? countPhrase(n, "session") : `${sessions} sessions`
  return `${label}, ${idle} idle, limit ${limit}, failures ${failures}`
}

export function schemeFromHash(hash: string): "" | "light" | "dark" {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  if (params.get("debug") !== "layout") return ""
  const scheme = params.get("scheme")
  return scheme === "light" || scheme === "dark" ? scheme : ""
}

export const openSessionLabel = "Open session"

export const HOME = {
  title: "Home",
  pulse: "Pulse",
  primary: "Primary",
  model: "xai/grok-4.5",
  promise: "Proposes. You confirm. Nothing runs before that.",
  starters: ["What needs me?", "Plan a spec for…", "Summarise today"],
  message: "Message Primary",
  send: "Send",
  sending: "Sending",
  readOnly: "This board link is read-only.",
  proposal: "Proposal",
  steps: "What will happen",
  confirm: "Confirm",
  edit: "Edit",
  dismiss: "Dismiss",
  dismissed: "Nothing was written.",
  stale: "The target changed. Ask again.",
  needs: "Needs you",
  noneWaiting: "Nothing needs you right now.",
  openAll: "Open all",
  today: "Today",
  working: "Working now",
  idle: "Nothing running.",
  sessions: "Sessions",
  cardsDone: "Done",
  failed: "Failed",
  spend: "Spend",
  stepCount: "steps",
} as const
