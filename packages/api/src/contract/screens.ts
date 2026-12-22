export type AgentLease = { expiresAt?: string; session?: string }

export type AgentRecentEvent = {
  seq?: number
  t?: string
  verb?: string
  target?: string
  session?: string
  reason?: string
}

export type LiveAgent = {
  role: string
  state?: string
  why?: string
  card?: { id?: string; title?: string }
  model?: string
  provider?: string
  startedAt?: string
  lastEventAt?: string
  lease?: AgentLease
  recentEvents?: AgentRecentEvent[]
  session?: string
  reason?: string
}

export type AgentsPayload = {
  agents: LiveAgent[]
  usageToday?: string
  /** Seed for the generated avatars: avatar_seed in .board/config.yaml. Absent on servers before 0.13. */
  avatarSeed?: string
  version?: number
  error?: string
}

export type Agents = AgentsPayload

export type SettingsPayload = {
  version?: string
  path?: string
  write?: boolean
  paused?: boolean
  stop?: { paused?: boolean }
  values?: Record<string, unknown>
  defaults?: Record<string, unknown>
  models?: Record<string, string | { model?: string; family?: string; version?: string }>
}

export type ModelRole = {
  class?: string
  description?: string
  model?: string
  family?: string
  providers?: string[] | null
  independent_of?: string
}

export type ModelsPayload = {
  models?: string[] | null
  families?: Record<string, string>
  familyRules?: { contains: string; family: string }[]
  checkedAt?: string
  pausedProviders?: { provider: string; until: string; cause?: string }[]
  overrides?: { role: string; until?: string; model?: string }[]
  roles?: Record<string, ModelRole>
}

export type StoragePayload = {
  commit?: boolean
  bytes?: number
  files?: number
  limit?: number
  lfs?: boolean
  version?: string
  write?: boolean
}

export type SignalItem = {
  id: string
  kind: string
  title: string
  domain: string | null
  age: number
  status: string
  statusDrivenBy?: string
  links: string[]
  note?: string
}

export type SignalsPayload = {
  counts?: { new: number; progress: number; shipped: number; closed: number }
  items?: SignalItem[]
  error?: string
}

export type DecisionItem = {
  id: string
  title: string
  status: string
  from?: string
  date: string
}

export type DecisionsPayload = {
  counts?: { all: number; needs: number; decided: number; superseded: number }
  items?: DecisionItem[]
  error?: string
}

export type ContextNote = { id: string; title: string; author?: string; date?: string; text: string }

export type ContextSuggestion = {
  id: string
  target?: string
  kind?: string
  status?: string
  summary?: string
  reason?: string
  to?: string
  from?: string | null
  title?: string
  field?: string | null
  ref?: string | null
  source?: string
  batch?: string | null
  baseVersion?: number
}

export type ContextPayload = {
  version?: number
  pitch?: string | null
  stage?: string | null
  focus?: string | null
  guidance?: string | null
  notes?: ContextNote[]
  suggestions?: ContextSuggestion[]
  refused?: ContextSuggestion[]
  updatedAt?: string | null
}

export type RuleItem = { id: string; text: string; scope?: string; source?: string; status?: string; note?: string }

export type RulesPayload = {
  version?: string
  versionNum?: number
  rules?: RuleItem[]
  suggestions?: ContextSuggestion[]
  refused?: ContextSuggestion[]
}

export type StatsUsageRow = { total?: number | string; cost?: number | string; missingTokens?: number; missingCost?: number }

export type StatsPayload = {
  window?: { since?: string; until?: string } | string
  finished?: { count?: number; medianMs?: number; byKind?: Record<string, number> }
  chart?: {
    days?: number[]
    timeMs?: { working?: number; you?: number; merge?: number; held?: number }
    occupancy?: number[]
    maxParallel?: number
  }
  held?: number | string
  requeued?: number | string
  usage?: { byModel?: Record<string, StatsUsageRow>; total?: StatsUsageRow } | string
}

export type InstanceCapabilities = {
  write: boolean
  decide: boolean
  http_decisions: boolean
  remote_hosts: boolean
  pairing: boolean
  device_tokens: boolean
  notifications: boolean
}

export type InstanceInfo = {
  id: string
  name: string
  version: string
  fingerprint: string
  capabilities: InstanceCapabilities
}

export type PairExchangeBody = {
  code: string
  device_name: string
  platform: "web" | "ios" | "android"
  origin?: string
}

export type PairExchangeResult = {
  token: string
  device: { id: string; name: string; platform: string; access: "read" | "decide"; origin?: string }
  instance: { id: string; name: string; fingerprint: string }
}

export type NotificationTier = 0 | 1 | 2

export type NotificationKind =
  | "approval_needed"
  | "card_held"
  | "question_open"
  | "question_escalated"
  | "runner_suspended"
  | "runner_breaker_tripped"
  | "session_failed"
  | "runner_refused"
  | "card_blocked"
  | "card_failed"
  | "lease_expired"

export type NotificationItem = {
  seq: number
  ts: string
  tier: 1 | 2
  kind: NotificationKind
  category: "needs_you" | "problem"
}

export type NotificationsPayload = {
  version: 1
  board: string
  tier: NotificationTier
  cursor: number
  has_more: boolean
  counts: {
    needs_you: number
    problems: number
    total: number
  }
  items: NotificationItem[]
  error?: string
}

export type NotificationsQuery = {
  since?: number | string
  tier?: NotificationTier
  limit?: number
}
