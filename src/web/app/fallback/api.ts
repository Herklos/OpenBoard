import { getJson, token } from "../data.ts"
import { deliverStall } from "../stall/act.ts"
import { stallHeld } from "../stall/hold.ts"

export type FallbackRole = {
  name: string
  model: string
  family?: string
  independentOf?: string
  providers: string[] | null
  effectiveProviders?: string[]
}

export type FallbackSnapshot = {
  version: string
  path: string
  versions: Record<string, string>
  providers: string[]
  roles: FallbackRole[]
  catalog: string[] | null
  families: Record<string, string>
  familyRules: { contains: string; family: string }[]
  paused: { provider: string; until: string; cause: string }[]
  overrides: { role: string; model: string; until: string }[]
}

type SettingsBody = {
  version?: string
  path?: string
  versions?: Record<string, string>
  values?: Record<string, unknown>
  models?: Record<string, { model?: string; family?: string; providers?: string[] }>
  files?: { path?: string; version?: string }[]
}

type ModelsBody = {
  models?: string[] | null
  families?: Record<string, string>
  familyRules?: { contains: string; family: string }[]
  pausedProviders?: { provider: string; until: string; cause: string }[]
  overrides?: { role: string; model: string; until: string }[]
  roles?: Record<string, { model?: string; family?: string; independent_of?: string; providers?: string[] }>
}

function list(value: unknown): string[] | null {
  if (value == null) return null
  if (!Array.isArray(value)) return null
  return value.filter((item): item is string => typeof item === "string")
}

export async function loadFallback(): Promise<FallbackSnapshot> {
  const [settings, models] = await Promise.all([
    getJson("/api/settings") as Promise<SettingsBody>,
    getJson("/api/models").catch(() => ({})) as Promise<ModelsBody>,
  ])
  const values = settings.values ?? {}
  const providers = list(values.providers) ?? []
  const names = new Set<string>([
    ...Object.keys(settings.models ?? {}),
    ...Object.keys(models.roles ?? {}),
  ])
  for (const key of Object.keys(values)) {
    const match = /^roles\.([a-z][a-z0-9_-]*)\./.exec(key)
    if (match) names.add(match[1]!)
  }
  const roles = [...names].map((name) => {
    const fromModels = models.roles?.[name]
    const fromSettings = settings.models?.[name]
    const own = list(values[`roles.${name}.providers`])
    const effectiveProviders = list(fromSettings?.providers) ?? list(fromModels?.providers)
    const independent = fromModels?.independent_of ?? (typeof values[`roles.${name}.independent_of`] === "string" ? String(values[`roles.${name}.independent_of`]) : "")
    return {
      name,
      model: fromModels?.model || fromSettings?.model || "",
      ...(fromModels?.family || fromSettings?.family ? { family: fromModels?.family || fromSettings?.family } : {}),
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
    familyRules: (models.familyRules ?? []).filter((rule) => typeof rule?.contains === "string" && typeof rule?.family === "string"),
    paused: models.pausedProviders ?? [],
    overrides: models.overrides ?? [],
  }
}

function committedVersions(snapshot: FallbackSnapshot, body: SettingsBody | null): { version: string; versions: Record<string, string> } {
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

export async function saveFallback(snapshot: FallbackSnapshot, changes: { key: string; value: unknown }[]): Promise<FallbackSnapshot> {
  const headers = new Headers({ "Content-Type": "application/json" })
  if (token) headers.set("Authorization", `Bearer ${token}`)
  const files: Record<string, string> = { ...snapshot.versions }
  if (snapshot.path && snapshot.version) files[snapshot.path] = snapshot.version
  const res = await fetch("/api/settings", { method: "PUT", headers, body: JSON.stringify({ files, changes }) })
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: string; message?: string } | null
    const error = new Error(body?.message || body?.error || `settings ${res.status}`) as Error & { code?: string }
    error.code = body?.error
    throw error
  }
  const saved = committedVersions(snapshot, await res.json().catch(() => null) as SettingsBody | null)
  try {
    return { ...await loadFallback(), version: saved.version, versions: saved.versions }
  } catch {
    return { ...snapshot, version: saved.version, versions: saved.versions }
  }
}

type PollItem = { requestId?: string; state?: string; message?: string; code?: string; error?: { message?: string; code?: string } | string }

export async function resumeRole(role: string, model?: string, until?: string): Promise<{ ok: boolean; reason: string; code?: string; queued?: boolean }> {
  const result = await deliverStall({ action: "runner_resume", role, ...(model ? { model } : {}), ...(until ? { until } : {}) })
  if (result.queued) return { ok: true, queued: true, reason: "" }
  if (result.status === 200) return { ok: true, reason: "" }
  const id = result.requestId
  if (result.status !== 202 || !id) return { ok: false, reason: result.outcome, ...(result.code ? { code: result.code } : {}) }
  stallHeld.value = true
  for (let i = 0; i < 150; i++) {
    await new Promise((done) => setTimeout(done, 80))
    let item: PollItem | undefined
    try { item = ((await getJson("/api/inbox") as { items?: PollItem[] }).items ?? []).find((row) => row.requestId === id) } catch { continue }
    if (!item || item.state === "queued") continue
    if (item.state === "done" || item.state === "applied") return { ok: true, reason: "" }
    if (item.state !== "refused") continue
    stallHeld.value = false
    const error = item.error
    const code = item.code || (typeof error === "object" ? error?.code : undefined)
    return { ok: false, reason: item.message || (typeof error === "string" ? error : error?.message) || "rejected", ...(code ? { code } : {}) }
  }
  stallHeld.value = false
  return { ok: false, code: "timeout", reason: "timed out waiting for the board writer" }
}
