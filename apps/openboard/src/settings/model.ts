import type { ModelsPayload, SettingsPayload, StoragePayload } from "@openboard/api"

export type SettingsFocus = "fallbacks" | "daily-limit"

export type RoutingSummary = {
  mode: string
  label: string
  threshold: number | null
  statsText?: string
}

export type RunnerLimitSummary = {
  dailyLimit: number | null
  cost: number | null
  startsToday: number
  paused: boolean
}

export type FallbackRoleRow = {
  role: string
  model: string
  fallbacks: string[]
}

export type StorageSummary = {
  modeLabel: string
  count: number
  usageText: string
  location: string
}

const ROUTING_LABEL: Record<string, string> = {
  planner_first: "Planner first",
  owner: "Owner",
}

function readSetting(values: Record<string, unknown> | undefined, defaults: Record<string, unknown> | undefined, key: string): unknown {
  if (values && Object.prototype.hasOwnProperty.call(values, key) && values[key] !== undefined) return values[key]
  return defaults?.[key]
}

export function buildRoutingSummary(settings: SettingsPayload): RoutingSummary {
  const raw = readSetting(settings.values, settings.defaults, "routing.questions")
  const mode = typeof raw === "string" ? raw : ""
  const minutes = readSetting(settings.values, settings.defaults, "routing.timeout_minutes")
  return {
    mode,
    label: ROUTING_LABEL[mode] ?? (mode || "Not set"),
    threshold: typeof minutes === "number" ? minutes : null,
  }
}

export function runnerIsPaused(
  settings: { stop?: { paused?: boolean } } | null | undefined,
  runner?: { state?: string; why?: string } | null,
): boolean {
  if (settings?.stop?.paused === true) return true
  return runner?.state === "off" && /stop file/i.test(runner.why ?? "")
}

export function buildRunnerLimitSummary(input: {
  values?: Record<string, unknown>
  defaults?: Record<string, unknown>
  paused?: boolean
  startsToday?: number
}): RunnerLimitSummary {
  const raw = readSetting(input.values, input.defaults, "runner.max_sessions_per_day")
  const cost = readSetting(input.values, input.defaults, "usage.stop.cost")
  return {
    dailyLimit: typeof raw === "number" ? raw : null,
    cost: typeof cost === "number" ? cost : null,
    startsToday: input.startsToday ?? 0,
    paused: input.paused === true,
  }
}

export const SCHEME_STORAGE_KEY = "openboard-scheme"
export const DENSITY_STORAGE_KEY = "openboard-density"

export function readWebPref(key: string): string | null {
  try {
    if (typeof window === "undefined") return null
    return window.localStorage.getItem(key)
  } catch { return null }
}

export function writeWebPref(key: string, value: string): void {
  try {
    if (typeof window === "undefined") return
    window.localStorage.setItem(key, value)
  } catch { /* private mode */ }
}

export function applyWebDensity(mode: string): void {
  try {
    if (typeof document === "undefined") return
    document.documentElement.dataset.density = mode
  } catch { /* no document */ }
}

export function storedDensity(raw: string | null): "comfortable" | "compact" {
  return raw === "compact" ? "compact" : "comfortable"
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  return value.filter((item): item is string => typeof item === "string")
}

export function buildFallbackRoleRows(settings: SettingsPayload, models: ModelsPayload | null): FallbackRoleRow[] {
  const values = settings.values ?? {}
  const global = stringList(values.providers) ?? []
  const names = new Set<string>([
    ...Object.keys(settings.models ?? {}),
    ...Object.keys(models?.roles ?? {}),
  ])
  for (const key of Object.keys(values)) {
    const match = /^roles\.([a-z][a-z0-9_-]*)\./.exec(key)
    if (match?.[1]) names.add(match[1])
  }
  return [...names].sort().map((role) => {
    const own = stringList(values[`roles.${role}.providers`])
    const fromRole = models?.roles?.[role]?.providers
    const fallbacks = own ?? (Array.isArray(fromRole) ? fromRole : global)
    const configured = settings.models?.[role]
    const model = typeof configured === "string" ? configured : models?.roles?.[role]?.model ?? ""
    return { role, model, fallbacks }
  })
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

export function buildStorageSummary(input: StoragePayload): StorageSummary {
  const mode = input.mode ?? (input.commit === false ? "local" : input.commit === true ? "git" : "")
  const modeLabel = mode ? mode.charAt(0).toUpperCase() + mode.slice(1) : "Unknown"
  const count = input.count ?? input.files ?? 0
  const bytes = input.bytes ?? 0
  const max = input.maxBytes ?? input.limit
  const usageText = typeof max === "number" ? `${formatByteSize(bytes)} / ${formatByteSize(max)}` : formatByteSize(bytes)
  return { modeLabel, count, usageText, location: input.dir ?? "" }
}

export function parseSettingsFocus(params: { focus?: string | string[]; role?: string | string[] }): { focus: SettingsFocus | null; role: string | null } {
  const focusRaw = Array.isArray(params.focus) ? params.focus[0] : params.focus
  const roleRaw = Array.isArray(params.role) ? params.role[0] : params.role
  const focus = focusRaw === "fallbacks" || focusRaw === "daily-limit" ? focusRaw : null
  return { focus, role: focus === "fallbacks" && roleRaw ? roleRaw : null }
}
