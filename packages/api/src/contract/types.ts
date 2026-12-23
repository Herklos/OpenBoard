export type HealthState = "ok" | "warn" | "fail" | "na" | string

export type HealthCheck = { id: string; label: string; state: HealthState; sentence: string; ids?: string[] }

export type Health = { tag: string; checks: HealthCheck[]; stall?: unknown; blockers?: unknown }

export type Snapshot = {
  version: number
  seq?: number
  hash?: string
  generated_at?: string
  journal?: string
  write?: boolean
  project?: string
  views: Record<string, unknown>
  runner?: { state: string; why: string }
  error?: string
}

export type InboxItem = {
  requestId?: string
  action?: string
  targetId?: string
  state?: string
  ageMs?: number
  file?: string
  path?: string
  createdAt?: string
  error?: { code?: string; message?: string; next?: string }
  proposal?: unknown
  submitter?: string
  rejectedAt?: string
  ids?: string[]
}

export type Inbox = { items: InboxItem[]; [key: string]: unknown }

export type NeedSeen = { phase: string; step: string; pendingHash: string }

export type NeedOption = { id: string; label: string; recommended?: boolean; needs_note?: boolean }

export type NeedQuestion = { ref?: number; text?: string; why?: string; route?: string }

export type NeedItem = {
  id: string
  title?: string
  summary?: string
  kind?: string
  domain?: string
  owner_role?: string
  role?: string
  goal?: string
  gate?: boolean
  requeueable?: boolean
  blocked?: string
  version?: number
  sinceUtc?: string
  ageSeconds?: number
  parked?: { reason?: string; attempts?: number; error?: string; last?: string }
  seen?: NeedSeen
  question?: NeedQuestion
  options?: NeedOption[]
  acceptance?: { text?: string }[]
  blockers?: { kind?: string; cause?: string; since?: string }[]
  decision?: string
  sameAs?: string[]
  sameAsHash?: string
  commands?: string[]
}

export type SettledRow = {
  seq: number
  id: string
  title?: string
  ref?: number
  question?: string
  answer?: string
  askedBy?: string
  model?: string
  at?: string
  state?: "open" | "fine" | "overruled" | string
  overruledText?: string
  canSendBack?: boolean
  cardPhase?: string
}

export type SettledView = {
  mode?: "owner" | "planner_first" | string
  unacked?: number
  rows?: SettledRow[]
  week?: { settled?: number; overruled?: number; overruleRate?: number }
  stats?: { asked?: number; settled?: number; escalated?: number; overruled?: number; overruleRate?: number }
}

export type NeedsSuggestions = { count?: number; refs?: string[]; oldest?: string }

export type NeedsView = {
  items?: NeedItem[]
  suggestions?: NeedsSuggestions
  settled?: SettledView
  blockers?: unknown
}

export type ActivityRange = "24h" | "7d" | "30d"
export type ActivityFilter = "all" | "you" | "agents" | "problems"

export type ActivityQuery = {
  range?: ActivityRange
  filter?: ActivityFilter
  q?: string
  cursor?: string
}

export type ActivityChange = { field: string; from: string; to: string }
export type ActivityWho = { kind: "agent" | "you" | "system"; name: string }

export type ActivityRow = {
  ts: string
  day: string
  clock: string
  kind: string
  card: string | null
  actor: string
  summary: string
  eventCount: number
  title?: string
  outcome?: string
  role?: string
  updates?: number
  changes?: ActivityChange[]
  problem?: true
  who?: ActivityWho
  verb?: string
  pill?: { code: string; label: string }
  reason?: string
  events?: number
  tools?: { total: number; byName: Record<string, number> }
  signal?: string
  costUsd?: number
  session?: string
  icon?: string
}

export type ActivityDay = { day: string; items: number; costUsd: number }

export type ActivitySummary = {
  sessions: number
  cardsDone: number
  mostActiveRole: string | null
  perHour: number[]
  costUsd: number
  mostlyRole?: string | null
  cardsAdvanced?: number
  waitingOnYou?: number
  hours?: { count: number; minutes: number }[]
  peak?: { hour: number; minutes: number }
  lastActivityAt?: string
}

export type ActivityPayload = {
  range: string
  filter: string
  summary: ActivitySummary
  problems: number
  days: ActivityDay[]
  rows: ActivityRow[]
  cursor?: string
}

export type SessionLogQuery = { after?: number; gen?: string; fb?: number }

export type SessionLogLine = { ts: string; id: string } & (
  | { type: "text"; add?: string; end?: true; clipped?: true }
  | { type: "reasoning"; add?: string; start?: true; end?: true; ms?: number; clipped?: true }
  | { type: "tool"; tool: string; status: "running" | "completed" | "error" | string; target?: string; title?: string; meta?: string; add?: number; del?: number; exit?: number; ms?: number; err?: string; input?: string; output?: string; diff?: string; cmd?: string; clipped?: string }
  | { type: "step"; n: number; tokens?: { input?: number; output?: number; reasoning?: number }; cost?: number; reason?: string }
  | { type: "cap" }
)

export type SessionLogPage = {
  id: string
  head: {
    role?: string
    card?: string
    title?: string
    model?: string
    state?: string
    startedAt?: string
    endedAt?: string
    steps?: number
    tokens?: { input?: number; output?: number }
    cost?: number
  }
  gates: { text: boolean; reasoning: boolean; output: boolean }
  readOnly: boolean
  lines: SessionLogLine[]
  next: number
  legacy: boolean
  capped: boolean
  size: number
  more: boolean
  reset?: boolean
  gen?: string
  fb?: number
}

export type PulseDomain = {
  name: string
  title?: string
  metric?: { value: number; label: string }
  context?: string
  state?: string
  waiting?: number
  screen?: string
}

export type Pulse = { domains: PulseDomain[] }

export type { Agents, AgentsPayload, AgentLease, AgentRecentEvent, LiveAgent, SettingsPayload, ModelRole, ModelsPayload, StoragePayload, WorkspaceFile, ArchivedFile, FilesPayload, SignalItem, SignalsPayload, DecisionItem, DecisionsPayload, ContextNote, ContextSuggestion, ContextPayload, RuleItem, RulesPayload, StatsUsageRow, StatsPayload } from "./screens.ts"


export type CardEvent = {
  seq: number
  t?: string
  session?: string
  verb?: string
  target?: string
  durationMs?: number
  kind?: string
  card?: string
}

export type CardEvents = { id: string; events: CardEvent[]; next?: number; truncated?: boolean }

export type SettingsWrite = {
  changes: { key: string; value?: unknown; reset?: boolean }[]
  files?: Record<string, string>
  dryRun?: boolean
}

export type SettingsResult = { files: unknown[]; [key: string]: unknown }

export type PauseBody = { paused: boolean }

export type ActionBody = Record<string, unknown>

export type ActionResult = {
  status: number
  outcome: string
  queued?: string
  warning?: string
  code?: string
  sentence?: string
  next?: string
  requestId?: string
}

export type SseFrame = { id?: string; event?: string; data?: string; retry?: number }

export type BoardHello = { type: "hello"; seq: number }
export type BoardReset = { type: "reset"; seq: number }
export type BoardChanged = { type: "changed"; seq: number; ids: string[]; views: string[]; journal: string; chat?: boolean }
export type BoardInbox = { type: "inbox"; payload: unknown }
export type BoardActivity = { type: "activity"; payload: unknown }
export type BoardCardEvent = { type: "event"; event: unknown }
export type BoardErrorEvent = { type: "error"; error: string }
export type BoardSessionLog = { type: "log"; session: string; from: number; next: number; lines: SessionLogLine[]; gen?: string }

export type BoardLiveEvent = BoardHello | BoardReset | BoardChanged | BoardInbox | BoardActivity | BoardCardEvent | BoardErrorEvent | BoardSessionLog

export type LiveState = "open" | "retry" | "closed"

export type TokenSource = string | null | (() => string | null)

export type Query = { signal?: AbortSignal }

export type BoardScope = "all" | "features" | "bugs" | "ops"
export type BoardDonePeriod = "24h" | "7d" | "30d" | "all"
export type BoardSeen = { phase: string; step: string; pendingHash: string }
export type BoardQuery = {
  scope?: BoardScope
  q?: string
  epic?: string
  agent?: string
  type?: string
  blocked?: boolean
  done?: BoardDonePeriod
  archived?: boolean
}
export type BoardCardAttention = {
  tone: "needs" | "blocked" | "fail" | "warn"
  text: string
  action?: { verb: string; label: string; oneTap: boolean; option?: string; hash?: string; seen?: BoardSeen }
  moreOptions?: number
}
export type BoardCardProgress =
  | { mode: "steps"; steps: string[]; current: number; stepName: string; loop?: { n: number; max: number }; subtasks?: { done: number; total: number } }
  | { mode: "children"; done: number; total: number; checks?: { done: number; total: number } }
export type BoardCard = {
  id: string
  type: string
  title: string
  stage: string
  ctx?: { area?: { name: string; color?: string }; parent?: { id: string; title: string; kind: string }; release?: { name: string } }
  progress?: BoardCardProgress
  attention?: BoardCardAttention
  repeat?: { cadence: string; run: number }
  whoLine?: { role?: string; verb: string; since: string; live: boolean }
  cost: { usd: number; partial?: boolean; budgetUsd?: number } | null
  attachments?: number
  version?: number
  parked?: { reason?: string; attempts?: number; error?: string; last?: string }
  seen?: BoardSeen
}
export type BoardColumn = { stage: string; cards: BoardCard[] }
export type BoardEpicOption = { id: string; title: string; done: number; total: number; draft: boolean }
export type BoardPayload = {
  columns: BoardColumn[]
  offscreen: { failed: number; cancelled: number; columns: BoardColumn[] }
  counts: Record<string, number>
  total: number
  options?: { epics: BoardEpicOption[]; agents: string[]; types: string[]; noEpic: number }
  done?: { period: BoardDonePeriod; hidden: number; total: number; counts: Record<BoardDonePeriod, number> }
  archivedCount?: number
  archived?: BoardCard[]
  stall?: unknown
}
export type RoadmapRow = { id: string; title: string; released: boolean; stages: Record<string, number>; toGo: number }
export type RoadmapPayload = { releases: RoadmapRow[] }
export type { DeviceAccess, DeviceStatus, InstanceCapabilities, InstanceInfo, PairedDevice, DevicesPayload, PairStartBody, PairStartResult, PairCancelBody, PairCancelResult, PairExchangeBody, PairExchangeResult, PairIdentity, SelfStatusResult, DeviceRevokeResult, SelfRevokeResult } from "./remote.ts"
