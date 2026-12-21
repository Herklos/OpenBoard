import type { ApiClient } from "@openboard/api"
import { ApiError } from "@openboard/api"
import { waitForAction } from "../board/card-model.ts"

export type FallbackRole = {
  name: string; model: string; family?: string; independentOf?: string
  providers: string[] | null; effectiveProviders?: string[]
}
export type FallbackSnapshot = {
  version: string; path: string; versions: Record<string, string>; providers: string[]
  roles: FallbackRole[]; catalog: string[] | null; families: Record<string, string>
  familyRules: { contains: string; family: string }[]
  paused: { provider: string; until: string; cause: string }[]
  overrides: { role: string; model: string; until: string }[]
}

type SettingsBody = {
  version?: string; path?: string; versions?: Record<string, string>
  values?: Record<string, unknown>
  models?: Record<string, string | { model?: string; family?: string; providers?: string[] }>
  files?: { path?: string; version?: string }[]
}
type ModelsBody = {
  models?: string[] | null; families?: Record<string, string>
  familyRules?: { contains: string; family: string }[]
  pausedProviders?: { provider: string; until: string; cause?: string }[]
  overrides?: { role: string; model: string; until?: string }[]
  roles?: Record<string, { model?: string; family?: string; independent_of?: string; providers?: string[] }>
}

type StallBody = Record<string, unknown>
const stallQueue: StallBody[] = []
let flushing = false
let flushClient: ApiClient | null = null
let onlineHooked = false

const list = (value: unknown): string[] | null =>
  value == null || !Array.isArray(value) ? null : value.filter((item): item is string => typeof item === "string")
const modelOf = (entry: string | { model?: string } | undefined) => typeof entry === "string" ? entry : entry?.model || ""
const familyOf = (entry: string | { family?: string } | undefined) => typeof entry === "object" && entry?.family ? entry.family : ""

function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false
}

function hookOnlineFlush(): void {
  if (onlineHooked) return
  const target = typeof window !== "undefined" && typeof window.addEventListener === "function"
    ? window
    : typeof globalThis.addEventListener === "function" ? globalThis : null
  if (!target) return
  onlineHooked = true
  target.addEventListener("online", () => { void flushStallQueue() })
}

export function stallQueueLength(): number {
  return stallQueue.length
}

async function resumePausedRunner(client: ApiClient): Promise<{ status: number; outcome: string }> {
  await client.postSettingsPause({ paused: false })
  const settings = await client.getSettings() as SettingsBody & { values?: Record<string, unknown> }
  if (settings.values?.["runner.enabled"] !== false) return { status: 200, outcome: "" }
  await client.putSettings({ files: { [settings.path ?? ""]: settings.version ?? "" }, changes: [{ key: "runner.enabled", value: true }] })
  return { status: 200, outcome: "" }
}

async function replayStall(client: ApiClient, body: StallBody): Promise<{ status: number }> {
  if (body.action === "resume_runner") return resumePausedRunner(client)
  const result = await client.postAction(body)
  return { status: result.status }
}

export async function flushStallQueue(client?: ApiClient): Promise<void> {
  const active = client ?? flushClient
  if (!active || flushing || browserOffline()) return
  flushing = true
  try {
    while (stallQueue.length && !browserOffline()) {
      const body = stallQueue[0]!
      try {
        const result = await replayStall(active, body)
        if (result.status !== 202 && result.status !== 200) break
        stallQueue.shift()
      } catch {
        break
      }
    }
  } finally {
    flushing = false
  }
}

function rememberClient(client: ApiClient): void {
  flushClient = client
  hookOnlineFlush()
}

export async function loadFallback(client: ApiClient): Promise<FallbackSnapshot> {
  const [settings, models] = await Promise.all([
    client.getSettings() as Promise<SettingsBody>,
    client.getModels().catch(() => ({} as ModelsBody)) as Promise<ModelsBody>,
  ])
  const values = settings.values ?? {}
  const providers = list(values.providers) ?? []
  const names = new Set<string>([...Object.keys(settings.models ?? {}), ...Object.keys(models.roles ?? {})])
  for (const key of Object.keys(values)) {
    const m = /^roles\.([a-z][a-z0-9_-]*)\./.exec(key)
    if (m) names.add(m[1]!)
  }
  const roles = [...names].map((name) => {
    const fromModels = models.roles?.[name]
    const fromSettings = settings.models?.[name]
    const own = list(values[`roles.${name}.providers`])
    const effectiveProviders = list(typeof fromSettings === "object" ? fromSettings?.providers : undefined) ?? list(fromModels?.providers)
    const independent = fromModels?.independent_of ?? (typeof values[`roles.${name}.independent_of`] === "string" ? String(values[`roles.${name}.independent_of`]) : "")
    const fam = fromModels?.family || familyOf(fromSettings)
    return {
      name,
      model: fromModels?.model || modelOf(fromSettings) || "",
      ...(fam ? { family: fam } : {}),
      ...(independent ? { independentOf: independent } : {}),
      providers: own,
      ...(effectiveProviders ? { effectiveProviders } : {}),
    }
  })
  return {
    version: settings.version ?? "",
    path: settings.path ?? ".board/config.yaml",
    versions: settings.versions ?? {},
    providers,
    roles,
    catalog: Array.isArray(models.models) ? models.models : null,
    families: models.families ?? {},
    familyRules: (models.familyRules ?? []).filter((r) => typeof r?.contains === "string" && typeof r?.family === "string"),
    paused: (models.pausedProviders ?? []).map((p) => ({ provider: p.provider, until: p.until, cause: p.cause ?? "" })),
    overrides: (models.overrides ?? []).map((o) => ({ role: o.role, model: o.model ?? "", until: o.until ?? "" })),
  }
}

function committed(snapshot: FallbackSnapshot, body: SettingsBody | null): { version: string; versions: Record<string, string> } {
  const versions = { ...snapshot.versions }
  for (const [path, value] of Object.entries(body?.versions ?? {})) if (typeof value === "string") versions[path] = value
  let version = body?.version || snapshot.version
  for (const file of body?.files ?? []) {
    if (!file?.path || !file.version) continue
    versions[file.path] = file.version
    if (!snapshot.path || file.path === snapshot.path) version = file.version
  }
  return { version, versions }
}

export async function saveFallback(client: ApiClient, snapshot: FallbackSnapshot, changes: { key: string; value: unknown }[]): Promise<FallbackSnapshot> {
  const files: Record<string, string> = { ...snapshot.versions }
  if (snapshot.path && snapshot.version) files[snapshot.path] = snapshot.version
  try {
    const saved = await client.putSettings({ files, changes }) as SettingsBody
    const next = committed(snapshot, saved)
    try { return { ...await loadFallback(client), version: next.version, versions: next.versions } }
    catch { return { ...snapshot, version: next.version, versions: next.versions } }
  } catch (error) {
    if (error instanceof ApiError) {
      const next = new Error(error.message) as Error & { code?: string; status?: number }
      const stale = error.kind === "conflict" || error.status === 409
        || error.message === "settings_stale" || /\bsettings_stale\b/.test(error.message)
      next.code = stale ? "settings_stale" : error.message
      if (error.status !== undefined) next.status = error.status
      throw next
    }
    throw error
  }
}

export async function resumeRole(client: ApiClient, role: string, model?: string, until?: string, existingId?: string): Promise<{ ok: boolean; reason: string; code?: string; queued?: boolean; requestId?: string }> {
  rememberClient(client)
  const body: StallBody = { action: "runner_resume", role, ...(model ? { model } : {}), ...(until ? { until } : {}) }
  if (!existingId && (browserOffline())) {
    stallQueue.push(body)
    return { ok: true, reason: "", queued: true }
  }
  let id = existingId
  if (!id) {
    try {
      const result = await client.postAction(body)
      if (result.status === 200) return { ok: true, reason: "" }
      id = result.requestId
      if (result.status !== 202 || !id) return { ok: false, reason: result.outcome || `action ${result.status}`, ...(result.code ? { code: result.code } : {}) }
    } catch {
      stallQueue.push(body)
      return { ok: true, reason: "", queued: true }
    }
  }
  const outcome = await waitForAction(() => client.getInbox(), id)
  return outcome.ok ? { ok: true, reason: "" } : { ok: false, reason: outcome.reason, ...(outcome.code ? { code: outcome.code } : {}), ...(outcome.code === "timeout" || outcome.code === "pending" ? { requestId: id } : {}) }
}

export async function postStall(client: ApiClient, body: Record<string, unknown>): Promise<{ status: number; outcome: string; requestId?: string; code?: string; queued?: boolean }> {
  rememberClient(client)
  if (browserOffline()) {
    stallQueue.push(body)
    return { status: 202, outcome: "queued", queued: true }
  }
  try {
    if (body.action === "resume_runner") {
      const result = await resumePausedRunner(client)
      return { ...result, queued: false }
    }
    const result = await client.postAction(body)
    return { status: result.status, outcome: result.outcome || "", queued: false, ...(result.requestId ? { requestId: result.requestId } : {}), ...(result.code ? { code: result.code } : {}) }
  } catch (error) {
    const network = !(error instanceof ApiError) || error.kind === "network" || error.retryable
    if (!network) {
      return { status: error.status ?? 500, outcome: error.message, queued: false, ...(error.message ? { code: error.message } : {}) }
    }
    stallQueue.push(body)
    return { status: 202, outcome: "queued", queued: true }
  }
}
