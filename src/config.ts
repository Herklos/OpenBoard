import { readdirSync, readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { isMap, isNode, isScalar, isSeq, parse, parseDocument } from "yaml"
import { canonicalDomain } from "./domain-alias.ts"
import { ENV_NAME } from "./sandbox.ts"
import { hasConfigFile, parseRemoteSafe, type RemoteConfig } from "./web/remote/config.ts"

export type RoleClass = "manager" | "executor" | "validator"
export type RoleLimits = { max_steps_per_session: number; idle_stop_seconds: number }
export type Role = {
  providers?: string[]
  class: RoleClass
  mode?: "interactive"
  description?: string
  skill?: string
  writes: string[]
  independent_of?: string
  check?: string
  /** New linked records one board_file call may create. Unset means the board limit (10). */
  max_children?: number
  /** Per-kind cap on new linked records in one call. A cap of 0 also refuses another record of that kind while this role holds one. */
  children?: Record<string, number>
  /** Wins over the global keys and the class defaults. */
  runner?: Partial<RoleLimits>
  /** Executor sessions get a git worktree. Other classes refuse it. */
  isolation?: "worktree"
}
export type Trigger = { kind?: string; status?: string; step?: string }
export type FlowEntry =
  | { step: string; requires?: string[]; on_reject?: string; max_loops?: number; on_exhausted?: "human" | "fail" }
  | { gate: string; then?: { status?: string } }
  | { file: { kind: string; into: string } }
export type Workflow = { name: string; applies_to: string; flow: FlowEntry[]; trigger?: string; label?: string; summary?: string; template?: string }
export type DomainScreen = {
  id: string
  title: string
  layout: "board" | "list" | "timeline" | "home" | "context"
  kinds?: string[]
  statuses?: string[]
  columns?: string[]
  builtin?: string
  new?: { kind: string; child_of?: Record<string, string> }
}
export type DomainHandoff = { kind: string; on: "approved" | "done"; to: string }
export type Domain = {
  name: string
  scope: "global" | "domain"
  version: number
  content: "full" | "skeleton"
  title: string
  summary: string
  icon: string
  workflows: string[]
  ready: string
  done: string
  skills: Record<Role["class"], string>
  grants: Record<"tools" | "reads" | "writes", string[]>
  roles?: Record<string, Role>
  owns?: string[]
  screens?: DomainScreen[]
  default_new?: string
  handoffs?: DomainHandoff[]
}
export type RunnerConfig = {
  enabled: boolean
  max_concurrent: number
  max_per_role: number
  max_sessions_per_day: number
  breaker: { max_failures_per_day: number }
  signals?: { incident_after?: number; sources?: string[] }
  max_steps_per_session: number
  idle_stop_seconds: number
  /** True when that global key is written. A written global key beats the class default. */
  global_steps: boolean
  global_idle: boolean
  class_limits: Record<RoleClass, RoleLimits>
  configured_limit_classes?: Record<keyof RoleLimits, RoleClass[]>
  triggers: Trigger[]
  /** When true, a runner session whose live model is not the agent model fails. Default true. */
  require_configured_model: boolean
  /** Directory of card worktrees. Default is a sibling of the main checkout. */
  worktrees_dir?: string
  /** Branch recorded when a card worktree is created. Default is the checkout's current branch. */
  base_branch?: string
  unknownKeys?: string[]
  error?: string
}

export const CLASS_LIMITS: Record<RoleClass, RoleLimits> = {
  manager: { max_steps_per_session: 60, idle_stop_seconds: 300 },
  executor: { max_steps_per_session: 400, idle_stop_seconds: 600 },
  validator: { max_steps_per_session: 60, idle_stop_seconds: 300 },
}

export const KINDS = ["task", "spec_row", "decision", "roadmap_phase", "epic", "release", "milestone", "risk", "idea", "feedback", "persona", "vision", "experience", "goal", "brief", "deployment", "incident", "audit", "report"] as const
const TRIGGER_KINDS: readonly string[] = KINDS

const positive = (value: unknown, idle: boolean) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && (idle || Number.isInteger(value))

export function limitsFor(cfg: RunnerConfig, role: Role | undefined): RoleLimits {
  const base = cfg.class_limits[role?.class ?? "executor"]
  return {
    max_steps_per_session: role?.runner?.max_steps_per_session ?? (cfg.global_steps ? cfg.max_steps_per_session : base.max_steps_per_session),
    idle_stop_seconds: role?.runner?.idle_stop_seconds ?? (cfg.global_idle ? cfg.idle_stop_seconds : base.idle_stop_seconds),
  }
}

/** An eligible record starts on its own when `triggers` is empty, or when one trigger matches (AND inside a trigger, OR across them). */
export function triggerMatches(record: { kind: string; status: string; flow: FlowEntry[]; run: { pos: number } }, triggers: Trigger[]): boolean {
  if (triggers.length === 0) return true
  const entry = record.flow[record.run.pos]
  const step = entry && "step" in entry ? entry.step : undefined
  return triggers.some((trigger) => {
    if (trigger.kind && trigger.kind !== record.kind) return false
    if (trigger.status && trigger.status !== record.status) return false
    if (trigger.step && trigger.step !== step) return false
    return true
  })
}

function parseLimits(raw: unknown, base: Record<RoleClass, RoleLimits>): {
  limits: Record<RoleClass, RoleLimits>
  configured?: Record<keyof RoleLimits, RoleClass[]>
  error?: string
} {
  const limits = {
    manager: { ...base.manager }, executor: { ...base.executor }, validator: { ...base.validator },
  }
  if (raw === undefined) return { limits }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { limits, error: "runner.limits must be an object" }
  const configured: Record<keyof RoleLimits, RoleClass[]> = { max_steps_per_session: [], idle_stop_seconds: [] }
  for (const [key, value] of Object.entries(raw)) {
    if (key !== "manager" && key !== "executor" && key !== "validator") return { limits, error: `runner.limits.${key} must be a recognized class` }
    if (!value || typeof value !== "object" || Array.isArray(value)) return { limits, error: `runner.limits.${key} must be an object` }
    for (const [field, n] of Object.entries(value)) {
      if (field !== "max_steps_per_session" && field !== "idle_stop_seconds") return { limits, error: `runner.limits.${key}.${field} must be a recognized key` }
      if (!positive(n, field === "idle_stop_seconds")) return { limits, error: `runner.limits.${key}.${field} must be a positive ${field === "idle_stop_seconds" ? "number" : "integer"}` }
      limits[key][field] = n as number
      configured[field].push(key)
    }
  }
  return { limits, configured }
}

function parseThreshold(raw: unknown, block: string, field: string, fallback: number): { count: number; error?: string } {
  if (raw === undefined) return { count: fallback }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { count: fallback, error: `runner.${block} must be an object` }
  let count = fallback
  for (const [key, value] of Object.entries(raw)) {
    if (key !== field) return { count: fallback, error: `runner.${block}.${key} must be a recognized key` }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0)
      return { count: fallback, error: `runner.${block}.${field} must be a non-negative integer` }
    count = value
  }
  return { count }
}

const SIGNAL_SOURCE = /^[a-z0-9][a-z0-9_-]{0,31}$/

function parseSignals(raw: unknown): NonNullable<RunnerConfig["signals"]> & { error?: string } {
  if (raw === undefined) return {}
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "runner.signals must be an object" }
  const { sources, ...threshold } = raw as Record<string, unknown>
  const { count, error } = parseThreshold(threshold, "signals", "incident_after", 0)
  if (error) return { error }
  if (sources !== undefined) {
    if (!Array.isArray(sources) || !sources.every((name) => typeof name === "string" && SIGNAL_SOURCE.test(name) && name !== "runner"))
      return { error: "runner.signals.sources must be a list of source names matching [a-z0-9][a-z0-9_-]{0,31} (runner is reserved)" }
    if (new Set(sources).size !== sources.length) return { error: "runner.signals.sources must be unique" }
  }
  return { ...(threshold.incident_after !== undefined ? { incident_after: count } : {}), ...(sources !== undefined ? { sources } : {}) }
}

function parseTriggers(raw: unknown): { triggers: Trigger[]; error?: string } {
  if (raw === undefined) return { triggers: [] }
  if (!Array.isArray(raw)) return { triggers: [], error: "runner.triggers must be a list" }
  const triggers: Trigger[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== "object" || Array.isArray(item)) return { triggers, error: `runner.triggers[${i}] must be an object` }
    const trigger: Trigger = {}
    for (const [key, value] of Object.entries(item)) {
      if (key !== "kind" && key !== "status" && key !== "step") return { triggers, error: `runner.triggers[${i}].${key} must be a recognized key` }
      if (typeof value !== "string" || !value) return { triggers, error: `runner.triggers[${i}].${key} must be a string` }
      trigger[key] = value
    }
    if (!trigger.kind && !trigger.status && !trigger.step) return { triggers, error: `runner.triggers[${i}] needs kind, status or step` }
    if (trigger.kind && !TRIGGER_KINDS.includes(trigger.kind)) return { triggers, error: `runner.triggers[${i}].kind is unknown` }
    if (trigger.step?.startsWith("owner.") || trigger.step === "owner") return { triggers, error: `runner.triggers[${i}].step is an owner step` }
    triggers.push(trigger)
  }
  return { triggers }
}

export function parseRunner(raw: unknown): RunnerConfig {
  const defaults = {
    enabled: true, max_concurrent: 1, max_per_role: 1,
    max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
    require_configured_model: true, global_steps: false, global_idle: false,
    class_limits: {
      manager: { ...CLASS_LIMITS.manager }, executor: { ...CLASS_LIMITS.executor }, validator: { ...CLASS_LIMITS.validator },
    },
    triggers: [] as Trigger[],
  }
  if (raw === undefined) return defaults
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...defaults, error: "runner must be an object" }
  const body = raw as Record<string, unknown>
  const scalarKeys = ["enabled", "require_configured_model", "max_concurrent", "max_per_role", "max_sessions_per_day", "max_steps_per_session", "idle_stop_seconds"]
  const knownKeys = [...scalarKeys, "limits", "triggers", "worktrees_dir", "base_branch", "breaker", "signals"]
  const unknownKeys = Object.keys(body).filter((key) => !knownKeys.includes(key))
  if (unknownKeys.length) return { ...defaults, unknownKeys, error: `runner.${unknownKeys[0]} must be a recognized key` }
  for (const [key, value] of Object.entries(body)) {
    if (!scalarKeys.includes(key)) continue
    if (key === "enabled" || key === "require_configured_model") {
      if (typeof value !== "boolean") return { ...defaults, error: `runner.${key} must be a boolean` }
    } else {
      const idle = key === "idle_stop_seconds"
      if (!positive(value, idle))
        return { ...defaults, error: `runner.${key} must be a positive ${idle ? "number" : "integer"}` }
    }
  }
  const limits = parseLimits(body.limits, defaults.class_limits)
  if (limits.error) return { ...defaults, error: limits.error }
  const breaker = parseThreshold(body.breaker, "breaker", "max_failures_per_day", defaults.breaker.max_failures_per_day)
  if (breaker.error) return { ...defaults, error: breaker.error }
  const signals = parseSignals(body.signals)
  if (signals.error) return { ...defaults, error: signals.error }
  const triggers = parseTriggers(body.triggers)
  if (triggers.error) return { ...defaults, error: triggers.error }
  const out: RunnerConfig = { ...defaults, breaker: { max_failures_per_day: breaker.count }, class_limits: limits.limits, triggers: triggers.triggers }
  if (body.signals !== undefined) out.signals = signals
  if (typeof body.enabled === "boolean") out.enabled = body.enabled
  if (typeof body.require_configured_model === "boolean") out.require_configured_model = body.require_configured_model
  if (typeof body.max_concurrent === "number") out.max_concurrent = body.max_concurrent
  if (typeof body.max_per_role === "number") out.max_per_role = body.max_per_role
  if (typeof body.max_sessions_per_day === "number") out.max_sessions_per_day = body.max_sessions_per_day
  if (typeof body.max_steps_per_session === "number") out.max_steps_per_session = body.max_steps_per_session
  if (typeof body.idle_stop_seconds === "number") out.idle_stop_seconds = body.idle_stop_seconds
  if (body.worktrees_dir !== undefined) {
    if (typeof body.worktrees_dir !== "string" || !body.worktrees_dir) return { ...defaults, error: "runner.worktrees_dir must be a path" }
    out.worktrees_dir = body.worktrees_dir
  }
  if (body.base_branch !== undefined) {
    if (typeof body.base_branch !== "string" || !/^(?!-)[\w./-]+$/.test(body.base_branch)) return { ...defaults, error: "runner.base_branch must be a branch name" }
    out.base_branch = body.base_branch
  }
  out.global_steps = Object.hasOwn(body, "max_steps_per_session")
  out.global_idle = Object.hasOwn(body, "idle_stop_seconds")
  if (limits.configured) out.configured_limit_classes = limits.configured
  return out
}

function validProviders(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((model) => typeof model === "string" && /^[^/\s]+\/\S+$/.test(model))
}

const ROLE_KEYS = ["description", "skill", "independent_of", "check"] as const

/** Role fields the board keeps. `isolation: worktree` is only valid on an executor. */
export function parseRole(name: string, r: any): Role & { error?: string } {
  if (!r || !["manager", "executor", "validator"].includes(r.class))
    return { class: "executor", writes: [], error: `invalid role ${name}` }
  if (r.providers !== undefined && !validProviders(r.providers))
    return { class: r.class, writes: [], error: `roles.${name}.providers must be a list of provider/model strings` }
  if (r.mode !== undefined && r.mode !== "interactive")
    return { class: r.class, writes: [], error: `roles.${name}.mode is unknown` }
  if (r.isolation !== undefined && r.isolation !== "worktree")
    return { class: r.class, writes: [], error: `roles.${name}.isolation is unknown` }
  if (r.isolation === "worktree" && r.class !== "executor")
    return { class: r.class, writes: [], error: `roles.${name}.isolation worktree is only for an executor` }
  for (const key of ROLE_KEYS) if (r[key] !== undefined && typeof r[key] !== "string")
    return { class: r.class, writes: [], error: `invalid role ${name}` }
  if (r.max_children !== undefined && !(Number.isInteger(r.max_children) && r.max_children >= 0 && r.max_children <= 10))
    return { class: r.class, writes: [], error: `roles.${name}.max_children must be an integer from 0 to 10` }
  let children: Record<string, number> | undefined
  if (r.children !== undefined) {
    if (!r.children || typeof r.children !== "object" || Array.isArray(r.children))
      return { class: r.class, writes: [], error: `roles.${name}.children must be an object` }
    children = {}
    for (const [kind, value] of Object.entries(r.children)) {
      if (!(Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 10))
        return { class: r.class, writes: [], error: `roles.${name}.children.${kind} must be an integer from 0 to 10` }
      children[kind] = value as number
    }
  }
  let runner: Partial<RoleLimits> | undefined
  if (r.runner !== undefined) {
    if (!r.runner || typeof r.runner !== "object" || Array.isArray(r.runner))
      return { class: r.class, writes: [], error: `roles.${name}.runner must be an object` }
    runner = {}
    for (const [key, value] of Object.entries(r.runner)) {
      if (key !== "max_steps_per_session" && key !== "idle_stop_seconds")
        return { class: r.class, writes: [], error: `roles.${name}.runner.${key} must be a recognized key` }
      if (!positive(value, key === "idle_stop_seconds"))
        return { class: r.class, writes: [], error: `roles.${name}.runner.${key} must be a positive ${key === "idle_stop_seconds" ? "number" : "integer"}` }
      runner[key] = value as number
    }
  }
  return {
    class: r.class, description: r.description, skill: r.skill, writes: r.writes ?? [], independent_of: r.independent_of, check: r.check,
    ...(r.max_children !== undefined ? { max_children: r.max_children as number } : {}),
    ...(children ? { children } : {}),
    ...(r.providers !== undefined ? { providers: r.providers } : {}),
    ...(r.mode ? { mode: "interactive" as const } : {}), ...(runner ? { runner } : {}), ...(r.isolation === "worktree" ? { isolation: "worktree" as const } : {}),
  }
}

/** `server.lock_retry_seconds`, default 5, clamped to 1..60. Anything else is the default. */
export function retrySeconds(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return 5
  if (raw < 1) return 1
  if (raw > 60) return 60
  return raw
}

export type SandboxConfig = { deny_read: string[]; allow_read: string[]; network: "allow" | "deny"; env_allow: string[] }

export function parseSandbox(raw: unknown): SandboxConfig & { error?: string } {
  const empty: SandboxConfig = { deny_read: [], allow_read: [], network: "allow", env_allow: [] }
  if (raw === undefined) return empty
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...empty, error: "sandbox must be an object" }
  const o = raw as Record<string, unknown>
  const list = (key: string): string[] | string => {
    if (o[key] === undefined) return []
    if (!Array.isArray(o[key]) || !(o[key] as unknown[]).every((item) => typeof item === "string" && (item as string).length > 0))
      return `sandbox.${key} must be a list of paths`
    return o[key] as string[]
  }
  const deny = list("deny_read")
  const allow = list("allow_read")
  if (typeof deny === "string") return { ...empty, error: deny }
  if (typeof allow === "string") return { ...empty, error: allow }
  const network = o.network === undefined ? "allow" : o.network
  if (network !== "allow" && network !== "deny") return { ...empty, error: "sandbox.network must be allow or deny" }
  if (o.env_allow !== undefined && (!Array.isArray(o.env_allow) || !o.env_allow.every((item) => typeof item === "string")))
    return { ...empty, error: "sandbox.env_allow must be a list of variable names" }
  const env_allow = (o.env_allow as string[] | undefined) ?? []
  for (const name of env_allow) if (!ENV_NAME.test(name)) return { ...empty, error: `sandbox.env_allow: not a variable name: ${name}` }
  return { deny_read: deny, allow_read: allow, network, env_allow }
}

export type KeepRule = { kind: string; field: string; equals: string }
export type ApprovalsConfig = { delegate: string[]; keep: KeepRule[] }

export function parseApprovals(raw: unknown): ApprovalsConfig {
  if (raw === undefined) return { delegate: [], keep: [] }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("approvals must be an object")
  const body = raw as Record<string, unknown>
  for (const key of Object.keys(body)) {
    if (key !== "delegate" && key !== "keep") throw new Error(`approvals.${key} must be a recognized key`)
  }
  const delegate = body.delegate === undefined ? [] : body.delegate
  if (!Array.isArray(delegate) || !delegate.every((item) => typeof item === "string" && item))
    throw new Error("approvals.delegate must be a list of kinds")
  for (let i = 0; i < delegate.length; i++) {
    if (!TRIGGER_KINDS.includes(delegate[i]!)) throw new Error(`approvals.delegate[${i}] is an unknown kind`)
  }
  const keepRaw = body.keep === undefined ? [] : body.keep
  if (!Array.isArray(keepRaw)) throw new Error("approvals.keep must be a list")
  const keep: KeepRule[] = []
  for (let i = 0; i < keepRaw.length; i++) {
    const item = keepRaw[i]
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error(`approvals.keep[${i}] must have kind, field and equals`)
    const row = item as Record<string, unknown>
    if (Object.keys(row).some((key) => key !== "kind" && key !== "field" && key !== "equals")
      || typeof row.kind !== "string" || !row.kind
      || typeof row.field !== "string" || !row.field
      || typeof row.equals !== "string" || !row.equals)
      throw new Error(`approvals.keep[${i}] must have kind, field and equals`)
    if (!TRIGGER_KINDS.includes(row.kind)) throw new Error(`approvals.keep[${i}].kind is an unknown kind`)
    keep.push({ kind: row.kind, field: row.field, equals: row.equals })
  }
  return { delegate: delegate as string[], keep }
}

export type ObservabilityShow = "sessions" | "tools" | "flow" | "config" | "text" | "reasoning" | "output"
export type ObservabilityConfig = {
  terminal: "quiet" | "normal" | "verbose"
  show: ObservabilityShow[]
  keep_days: number
  log_file: string
}

const SHOW_GROUPS: ObservabilityShow[] = ["sessions", "tools", "flow", "config", "text", "reasoning", "output"]

export function parseObservability(raw: unknown): ObservabilityConfig {
  const defaults: ObservabilityConfig = { terminal: "normal", show: ["sessions", "tools", "flow", "config"], keep_days: 14, log_file: "" }
  if (raw === undefined) return defaults
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("observability must be an object.")
  const row = raw as Record<string, unknown>
  for (const key of Object.keys(row)) {
    if (!["terminal", "show", "keep_days", "log_file"].includes(key)) throw new Error(`observability.${key} is unknown.`)
  }
  const terminal = row.terminal === undefined ? defaults.terminal : row.terminal
  if (terminal !== "quiet" && terminal !== "normal" && terminal !== "verbose")
    throw new Error("observability.terminal must be quiet, normal or verbose.")
  let show = defaults.show
  if (row.show !== undefined) {
    if (!Array.isArray(row.show) || !row.show.every((item) => typeof item === "string" && SHOW_GROUPS.includes(item as ObservabilityShow)))
      throw new Error("observability.show must be a list of sessions, tools, flow, config, text, reasoning or output.")
    show = [...new Set(row.show)] as ObservabilityShow[]
  }
  const keep = row.keep_days === undefined ? defaults.keep_days : row.keep_days
  if (typeof keep !== "number" || !Number.isInteger(keep) || keep < 0) throw new Error("observability.keep_days must be a non-negative integer.")
  if (row.log_file !== undefined && typeof row.log_file !== "string") throw new Error("observability.log_file must be a string.")
  return { terminal, show, keep_days: keep, log_file: typeof row.log_file === "string" ? row.log_file : "" }
}

const USAGE_WARN_KEYS = ["tokens", "cost"] as const
export type UsageWarn = Partial<Record<(typeof USAGE_WARN_KEYS)[number], number>>

function parseUsageMap(value: unknown, path: string): UsageWarn {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path} must be an object.`)
  for (const key of Object.keys(value)) {
    if (!USAGE_WARN_KEYS.includes(key as (typeof USAGE_WARN_KEYS)[number])) throw new Error(`${path}.${key} is unknown.`)
  }
  const row = value as Record<string, unknown>
  const parsed: UsageWarn = {}
  for (const key of USAGE_WARN_KEYS) {
    const item = row[key]
    if (item === undefined) continue
    if (typeof item !== "number" || !Number.isFinite(item) || item <= 0)
      throw new Error(`${path}.${key} must be a positive number.`)
    parsed[key] = item
  }
  return parsed
}

function parseUsage(raw: unknown): Config["usage"] {
  if (raw === undefined) return
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("usage must be an object.")
  for (const key of Object.keys(raw)) {
    if (key !== "warn" && key !== "stop") throw new Error(`usage.${key} is unknown.`)
  }
  const row = raw as Record<string, unknown>
  const warn = parseUsageMap(row.warn === undefined ? {} : row.warn, "usage.warn")
  const stop = row.stop === undefined ? undefined : parseUsageMap(row.stop, "usage.stop")
  return { warn, ...(stop && (stop.tokens !== undefined || stop.cost !== undefined) ? { stop } : {}) }
}

export type DecisionsConfig = { commit: boolean }

function parseDecisions(raw: unknown): DecisionsConfig {
  if (raw === undefined) return { commit: true }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("decisions must be an object.")
  const body = raw as Record<string, unknown>
  const unknown = Object.keys(body).find((key) => key !== "commit")
  if (unknown) throw new Error(`decisions.${unknown} is unknown.`)
  if (body.commit !== undefined && typeof body.commit !== "boolean") throw new Error("decisions.commit must be a boolean.")
  return { commit: body.commit !== false }
}

export type Config = {
  providers?: string[]
  push: { enabled: boolean }
  decisions: DecisionsConfig
  sandbox: SandboxConfig
  domains: Record<string, Domain>
  runner: RunnerConfig
  approvals: ApprovalsConfig
  observability: ObservabilityConfig
  usage?: { warn: UsageWarn; stop?: UsageWarn }
  lockRetrySeconds: number
  leaseMinutes: number; avatarSeed?: string // avatar_seed, "v1-<16 hex>"; undefined when missing or malformed
  roles: Record<string, Role>
  families: { contains: string; family: string }[]
  workflows: Record<string, Workflow>
  warnings?: string[]
  rules?: string[]
  remote: RemoteConfig
}

const DEFAULT_FAMILIES = [
  { contains: "claude", family: "anthropic" },
  { contains: "gpt", family: "openai" },
  { contains: "codex", family: "openai" },
  { contains: "gemini", family: "google" },
  { contains: "grok", family: "xai" },
  { contains: "qwen", family: "qwen" },
  { contains: "llama", family: "llama" },
  { contains: "mistral", family: "mistral" },
]

function parseOwns(name: string, raw: unknown): string[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || !raw.length || !raw.every((item) => typeof item === "string" && item))
    throw new Error(`Invalid owns for ${name}.`)
  return raw as string[]
}

function isKind(value: unknown): value is string {
  return typeof value === "string" && TRIGGER_KINDS.includes(value)
}

function parseScreens(name: string, raw: unknown): DomainScreen[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error(`Invalid screens for ${name}.`)
  const out: DomainScreen[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`Invalid screens[${i}] for ${name}.`)
    const row = item as Record<string, unknown>
    if (typeof row.id !== "string" || !row.id || typeof row.title !== "string" || !row.title
      || (row.layout !== "board" && row.layout !== "list" && row.layout !== "timeline" && !(row.layout === "home" && row.builtin === "home") && !(row.layout === "context" && row.builtin === "context"))
      || (row.builtin === "home" && row.layout !== "home")
      || (row.builtin === "context" && row.layout !== "context"))
      throw new Error(`Invalid screens[${i}] for ${name}.`)
    const strings = (value: unknown) => value === undefined || (Array.isArray(value) && value.every((v) => typeof v === "string" && v))
    if (!strings(row.kinds) || !strings(row.statuses) || !strings(row.columns))
      throw new Error(`Invalid screens[${i}] filters for ${name}.`)
    if (row.builtin !== undefined && (typeof row.builtin !== "string" || !row.builtin))
      throw new Error(`Invalid screens[${i}].builtin for ${name}.`)
    const screen: DomainScreen = { id: row.id, title: row.title, layout: row.layout }
    if (row.kinds) screen.kinds = row.kinds as string[]
    if (row.statuses) screen.statuses = row.statuses as string[]
    if (row.columns) screen.columns = row.columns as string[]
    if (row.builtin) screen.builtin = row.builtin as string
    if (row.new !== undefined) {
      const preset = row.new as NonNullable<DomainScreen["new"]>
      const children = preset?.child_of
      if (!preset || !isKind(preset.kind) || (children !== undefined &&
        (!children || typeof children !== "object" || Array.isArray(children) ||
          Object.entries(children).some(([parent, child]) => !isKind(parent) || !isKind(child)))))
        throw new Error(`Invalid screens[${i}].new for ${name}.`)
      screen.new = { kind: preset.kind, ...(children ? { child_of: children } : {}) }
    }
    out.push(screen)
  }
  return out
}

function parseHandoffs(name: string, raw: unknown): DomainHandoff[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error(`Invalid handoffs for ${name}.`)
  const out: DomainHandoff[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`Invalid handoffs[${i}] for ${name}.`)
    const row = item as Record<string, unknown>
    if (typeof row.kind !== "string" || !row.kind || typeof row.to !== "string" || !row.to
      || (row.on !== "approved" && row.on !== "done"))
      throw new Error(`Invalid handoffs[${i}] for ${name}.`)
    out.push({ kind: row.kind, on: row.on, to: row.to })
  }
  return out
}

export function parseDomain(name: string, text: string): Domain {
  const d = parse(text, { prettyErrors: false })
  const scope = d?.scope === undefined ? "domain" : d.scope
  const version = d?.version === undefined ? 1 : d.version
  const content = d?.content === undefined ? "skeleton" : d.content
  const strings = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string")
  if (!d || (!Number.isInteger(version) || version < 1) || !["full", "skeleton"].includes(content)
    || !["title", "summary", "icon", "ready", "done"].every((key) => typeof d[key] === "string")
    || (scope !== "domain" && scope !== "global")
    || !strings(d.workflows) || (scope === "domain" && !d.workflows.length)
    || !["manager", "executor", "validator"].every((key) => typeof d.skills?.[key] === "string")
    || !["tools", "reads", "writes"].every((key) => strings(d.grants?.[key])))
    throw new Error(`Invalid domain metadata for ${name}.`)
  if (d.roles !== undefined && (!d.roles || typeof d.roles !== "object" || Array.isArray(d.roles)))
    throw new Error(`Invalid roles for ${name}.`)
  for (const [role, raw] of Object.entries<Role>(d.roles ?? {})) {
    const parsed = parseRole(role, raw)
    if (parsed.error || (raw.writes !== undefined && !strings((raw as { writes?: unknown }).writes)))
      throw new Error(`Invalid role ${role} in ${name}.`)
    delete parsed.error
    d.roles![role] = parsed
  }
  const owns = parseOwns(name, d.owns)
  if (scope === "global" && owns.length) throw new Error(`Global domain ${name} cannot own record kinds.`)
  if (d.default_new !== undefined && !isKind(d.default_new)) throw new Error(`Invalid default_new for ${name}.`)
  const screens = parseScreens(name, d.screens)
  const handoffs = parseHandoffs(name, d.handoffs)
  return {
    name, scope, version, content, title: d.title, summary: d.summary, icon: d.icon, workflows: d.workflows,
    ready: d.ready, done: d.done, skills: d.skills, grants: d.grants, roles: d.roles,
    ...(d.default_new ? { default_new: d.default_new } : {}),
    ...(owns.length ? { owns } : {}), ...(screens.length ? { screens } : {}), ...(handoffs.length ? { handoffs } : {}),
  }
}

/** YAML-preserving removal of named roles from config.yaml when their bodies match `expected`. */
export function removeMatchingRoles(yamlText: string, expected: Record<string, unknown>): { text: string; removed: string[]; custom: string[] } | undefined {
  let doc
  try { doc = parseDocument(yamlText) } catch { return undefined }
  if (doc.errors.length) return undefined
  const roles = doc.get("roles", true)
  if (!roles || typeof roles !== "object") return undefined
  const current = (parse(yamlText) as { roles?: Record<string, unknown> } | null)?.roles ?? {}
  const removed: string[] = []
  const custom: string[] = []
  for (const name of Object.keys(expected)) {
    if (!Object.hasOwn(current, name)) continue
    if (isDeepStrictEqual(current[name], expected[name])) {
      doc.deleteIn(["roles", name])
      removed.push(name)
    } else custom.push(name)
  }
  if (!removed.length && !custom.length) return { text: yamlText, removed, custom }
  return { text: removed.length ? String(doc) : yamlText, removed, custom }
}

export function parseWorkflow(raw: unknown, file: string): Workflow {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Invalid workflow metadata in ${file}.`)
  const w = raw as Record<string, unknown>
  if (typeof w.name !== "string" || typeof w.applies_to !== "string" || !Array.isArray(w.flow))
    throw new Error(`Invalid workflow metadata in ${file}.`)
  const extra: { label?: string; summary?: string; template?: string } = {}
  for (const key of ["label", "summary", "template"] as const) {
    if (w[key] === undefined) continue
    if (typeof w[key] !== "string") throw new Error(`Invalid workflow ${key} in ${file}.`)
    extra[key] = w[key]
  }
  return { name: w.name, applies_to: w.applies_to, flow: w.flow as FlowEntry[], trigger: w.trigger as string | undefined, ...extra }
}

export function splitsTasks(text: string): boolean {
  return /^\s*-\s*step:\s*planner\.split_tasks\b/m.test(text)
}

export function addPlannerTaskWrite(yamlText: string): string | undefined {
  let doc
  try { doc = parseDocument(yamlText) } catch { return undefined }
  if (doc.errors.length) return undefined
  const writes = doc.getIn(["roles", "planner", "writes"], true)
  if (!isSeq(writes) || !writes.range) return undefined
  const values = writes.toJSON()
  if (!Array.isArray(values) || values.includes("task")) return undefined
  const [start, valueEnd] = writes.range
  if (writes.flow) {
    const last = (writes.items.at(-1) as { range?: number[] } | undefined)?.range
    if (last) {
      const comma = /^\s*,/.exec(yamlText.slice(last[1]))
      if (comma) return yamlText.slice(0, last[1] + comma[0].length) + " task" + yamlText.slice(last[1] + comma[0].length)
      return yamlText.slice(0, last[1]) + ", task" + yamlText.slice(last[1])
    }
    const close = yamlText.indexOf("]", start)
    return close < 0 ? undefined : yamlText.slice(0, start + 1) + "task" + yamlText.slice(close)
  }
  const eol = yamlText.includes("\r\n") ? "\r\n" : "\n"
  const indent = " ".repeat(start - yamlText.lastIndexOf("\n", start - 1) - 1)
  const pad = yamlText[valueEnd - 1] === "\n" ? "" : eol
  return yamlText.slice(0, valueEnd) + pad + `${indent}- task${eol}` + yamlText.slice(valueEnd)
}

export function isLegacyRunnerTrigger(triggers: unknown): boolean {
  return isDeepStrictEqual(triggers, [{ kind: "task", step: "builder.implement" }])
}

export const LEGACY_RUNNER_LIMITS: RoleLimits = { max_steps_per_session: 30, idle_stop_seconds: 120 }

export function removeLegacyRunnerTrigger(yamlText: string): string | undefined {
  return removeRunnerSetting(yamlText, "triggers", (runner) => isLegacyRunnerTrigger(runner.triggers))
}

export function removeLegacyRunnerLimits(yamlText: string): string {
  for (const key of ["max_steps_per_session", "idle_stop_seconds"] as const) {
    yamlText = removeRunnerSetting(yamlText, key, (runner) =>
      runner[key] === LEGACY_RUNNER_LIMITS[key] && parseLimits(runner.limits, CLASS_LIMITS).configured !== undefined,
    ) ?? yamlText
  }
  return yamlText
}

function removeRunnerSetting(yamlText: string, setting: string, matches: (runner: Record<string, unknown>) => boolean): string | undefined {
  let doc
  try {
    doc = parseDocument(yamlText, { keepSourceTokens: true })
    if (doc.errors.length || !matches(doc.toJS()?.runner ?? {})) return undefined
  } catch { return undefined }
  const runner = doc.get("runner", true)
  if (!isMap(runner)) return undefined
  const index = runner.items.findIndex(({ key }) => isScalar(key) && key.value === setting)
  const pair = runner.items[index]
  const value = pair?.value
  if (!isScalar(pair?.key) || !pair.key.range || !isNode(value) || !value.range) return undefined
  if (isScalar(value) && value.anchor) return undefined
  const start = pair.srcToken?.start.find((token) => token.type === "explicit-key-ind")?.offset ?? pair.key.range[0]
  const end = value.range[1]
  const source = runner.srcToken
  if (source?.type === "flow-collection") {
    const commaBefore = pair.srcToken?.start.find((token) => token.type === "comma")
    const commaAfter = (source.items[index + 1]?.start ?? source.end).find((token) => token.type === "comma")
    if (commaBefore && /^ *$/.test(yamlText.slice(commaBefore.offset + 1, start)))
      return yamlText.slice(0, commaBefore.offset) + yamlText.slice(end)
    if (commaAfter && /^ *$/.test(yamlText.slice(end, commaAfter.offset)))
      return yamlText.slice(0, start) + yamlText.slice(commaAfter.offset + 1).replace(/^ */, "")
    const comma = commaBefore ?? commaAfter
    const without = yamlText.slice(0, start) + yamlText.slice(end)
    if (!comma) return without
    const offset = comma.offset < start ? comma.offset : comma.offset - (end - start)
    return without.slice(0, offset) + without.slice(offset + 1)
  }
  const lineStart = yamlText.lastIndexOf("\n", start - 1) + 1
  const newline = yamlText.indexOf("\n", end)
  const lineEnd = yamlText[end - 1] === "\n" ? end : newline < 0 ? yamlText.length : newline + 1
  const empty = runner.items.length === 1 ? yamlText.slice(lineStart, start) + "{}" + (yamlText.includes("\r\n") ? "\r\n" : "\n") : ""
  return yamlText.slice(0, lineStart) + empty + yamlText.slice(lineEnd)
}

/** Only the runner block, so a trigger does not reparse every domain and workflow. */
export function loadRunnerConfig(boardDir: string): RunnerConfig {
  const cfgPath = join(boardDir, "config.yaml")
  try { return parseRunner((existsSync(cfgPath) ? parse(readFileSync(cfgPath, "utf8")) : undefined)?.runner) }
  catch (e) { return { ...parseRunner(undefined), error: `runner: config.yaml cannot be read (${e instanceof Error ? e.message : String(e)})` } }
}

function ignoredRoleFields(file: string, domainRoles: unknown, configRoles: unknown): string[] {
  if (!domainRoles || typeof domainRoles !== "object" || Array.isArray(domainRoles)) return []
  if (!configRoles || typeof configRoles !== "object" || Array.isArray(configRoles)) return []
  const warnings: string[] = []
  for (const [name, domainRole] of Object.entries(domainRoles as Record<string, unknown>)) {
    const configRole = (configRoles as Record<string, unknown>)[name]
    if (!configRole || typeof configRole !== "object" || Array.isArray(configRole)) continue
    if (!domainRole || typeof domainRole !== "object" || Array.isArray(domainRole)) continue
    const cfg = configRole as Record<string, unknown>
    if (cfg.class === undefined && cfg.providers !== undefined) continue
    for (const field of Object.keys(domainRole)) {
      if (Object.hasOwn(cfg, field)) continue
      warnings.push(`roles.${name}.${field} in .board/domains/${file} is ignored because .board/config.yaml defines roles.${name}; move it to config.yaml`)
    }
  }
  return warnings
}

const RULE_ID = /^[A-Z]{1,3}[0-9]{1,2}$/

function loadRules(boardDir: string): string[] | undefined {
  const path = join(boardDir, "rules.yaml")
  if (!existsSync(path)) return
  let raw: unknown
  try { raw = parse(readFileSync(path, "utf8"), { prettyErrors: false }) } catch { throw new Error("rules.yaml did not parse.") }
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { rules?: unknown }).rules) ? (raw as { rules: unknown[] }).rules : null
  if (!list) throw new Error("rules.yaml must be a list of rule ids, or { rules: [...] }.")
  const ids: string[] = []
  for (const item of list) {
    const id = typeof item === "string" ? item : item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id : ""
    if (!RULE_ID.test(id) || ids.includes(id)) throw new Error(`rules.yaml has an invalid rule id ${JSON.stringify(item)}.`)
    ids.push(id)
  }
  return ids
}

export function loadConfig(boardDir: string, opts?: { onRemoteError?: (error: Error) => void; configText?: string | null }): Config {
  const cfgPath = join(boardDir, "config.yaml")
  const raw = opts && "configText" in opts && opts.configText !== null ? (opts.configText === undefined ? {} : (parse(opts.configText, { prettyErrors: false }) ?? {})) : (hasConfigFile(cfgPath) ? (parse(readFileSync(cfgPath, "utf8"), { prettyErrors: false }) ?? {}) : {})
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("config.yaml must be an object.")
  for (const key of ["roles", "push"]) {
    if (raw[key] != null && (typeof raw[key] !== "object" || Array.isArray(raw[key])))
      throw new Error(`${key} must be an object.`)
  }
  const leaseMinutes = raw.lease_minutes ?? 40
  if (!positive(leaseMinutes, true)) throw new Error("lease_minutes must be a positive number.")
  const families = raw.families ?? DEFAULT_FAMILIES
  if (!Array.isArray(families) || !families.every((entry) => typeof entry?.contains === "string" && typeof entry?.family === "string"))
    throw new Error("families must be a list of contains and family strings.")
  const enabled = raw.push?.enabled === undefined ? true : raw.push.enabled
  if (typeof enabled !== "boolean") throw new Error("push.enabled must be a boolean.")
  const domains: Record<string, Domain> = Object.create(null)
  const domainRoles: { file: string; roles: unknown }[] = []
  const domainsDir = join(boardDir, "domains")
  if (existsSync(domainsDir)) {
    const descriptors = new Map<string, string>()
    for (const f of readdirSync(domainsDir).filter((n) => n.endsWith(".yaml")).sort()) {
      const name = canonicalDomain(f.slice(0, -5))
      const previous = descriptors.get(name)
      if (previous) throw new Error(`domain ${name} is defined twice (${previous}, ${f})`)
      descriptors.set(name, f)
      const text = readFileSync(join(domainsDir, f), "utf8")
      domains[name] = parseDomain(name, text)
      domainRoles.push({ file: f, roles: parse(text, { prettyErrors: false })?.roles })
    }
  }
  const roles: Record<string, Role> = Object.assign(Object.create(null), ...Object.values(domains).map((d) => d.roles))
  let roleError: string | undefined
  for (const [name, r] of Object.entries<any>(raw.roles ?? {})) {
    const parsed = parseRole(name, r?.class === undefined && r?.providers !== undefined && roles[name] ? { ...roles[name], ...r } : r)
    if (parsed.error) roleError ??= parsed.error
    const { error: _e, ...role } = parsed
    roles[name] = role
  }
  const workflows: Record<string, Workflow> = Object.create(null)
  const wfDir = join(boardDir, "workflows")
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir).filter((n) => n.endsWith(".yaml")).sort()) {
      const w = parseWorkflow(parse(readFileSync(join(wfDir, f), "utf8"), { prettyErrors: false }), f)
      workflows[w.name] = w
    }
  }
  const approvals = parseApprovals(raw.approvals)
  const runner = parseRunner(raw.runner)
  if (roleError && !runner.error) runner.error = roleError
  if (raw.providers !== undefined && !validProviders(raw.providers)) runner.error ??= "providers must be a list of provider/model strings"
  const sandbox = parseSandbox(raw.sandbox)
  if (sandbox.error && !runner.error) runner.error = sandbox.error
  const { error: _sandboxError, ...sandboxConfig } = sandbox
  const server = raw.server
  const lockRetrySeconds = retrySeconds(server && typeof server === "object" ? server.lock_retry_seconds : undefined)
  const observability = parseObservability(raw.observability)
  const warnings = domainRoles.flatMap((source) => ignoredRoleFields(source.file, source.roles, raw.roles))
  const rules = loadRules(boardDir)
  return { providers: validProviders(raw.providers) ? raw.providers : undefined, push: { enabled }, decisions: parseDecisions(raw.decisions), sandbox: sandboxConfig, approvals, observability, usage: parseUsage(raw.usage), leaseMinutes, ...(typeof raw.avatar_seed === "string" && /^v1-[0-9a-f]{16}$/.test(raw.avatar_seed) ? { avatarSeed: raw.avatar_seed } : {}), roles, families, workflows, domains, runner, lockRetrySeconds, remote: parseRemoteSafe(raw.remote, opts?.onRemoteError), ...(warnings.length ? { warnings } : {}), ...(rules ? { rules } : {}) }
}

/** "provider/model" -> family. The family is what the independence rule compares, not the model name. */
export function familyOf(model: string, families: Config["families"]): string {
  const m = model.toLowerCase()
  for (const f of families) if (m.includes(f.contains)) return f.family
  return `unknown:${m.split("/")[0] || m}`
}
