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

export type Inbox = { items: unknown[]; [key: string]: unknown }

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

export type Agents = { agents: unknown[]; usageToday?: string; version?: number; error?: string }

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

export type BoardLiveEvent = BoardHello | BoardReset | BoardChanged | BoardInbox | BoardActivity | BoardCardEvent | BoardErrorEvent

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
  stall?: unknown
}
export type RoadmapRow = { id: string; title: string; released: boolean; stages: Record<string, number>; toGo: number }
export type RoadmapPayload = { releases: RoadmapRow[] }
