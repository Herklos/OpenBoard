import type { ApiClient } from "@openboard/api"
import { ApiError } from "@openboard/api"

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

const list = (value: unknown): string[] | null =>
  value == null || !Array.isArray(value) ? null : value.filter((item): item is string => typeof item === "string")
const modelOf = (entry: string | { model?: string } | undefined) => typeof entry === "string" ? entry : entry?.model || ""
const familyOf = (entry: string | { family?: string } | undefined) => typeof entry === "object" && entry?.family ? entry.family : ""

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
      // Body message is human-readable (e.g. ".board/config.yaml changed"); prefer kind/status/code.
      const stale = error.kind === "conflict" || error.status === 409
        || error.message === "settings_stale" || /\bsettings_stale\b/.test(error.message)
      next.code = stale ? "settings_stale" : error.message
      if (error.status !== undefined) next.status = error.status
      throw next
    }
    throw error
  }
}

type PollItem = { requestId?: string; state?: string; message?: string; code?: string; error?: { message?: string; code?: string } | string }

export async function resumeRole(client: ApiClient, role: string, model?: string, until?: string, existingId?: string): Promise<{ ok: boolean; reason: string; code?: string; queued?: boolean; requestId?: string }> {
  let id = existingId
  if (!id) {
    const result = await client.postAction({ action: "runner_resume", role, ...(model ? { model } : {}), ...(until ? { until } : {}) })
    if (result.status === 200) return { ok: true, reason: "" }
    id = result.requestId
    if (result.status !== 202 || !id) return { ok: false, reason: result.outcome || `action ${result.status}`, ...(result.code ? { code: result.code } : {}) }
  }
  for (let i = 0; i < 150; i++) {
    await new Promise((d) => setTimeout(d, 80))
    let item: PollItem | undefined
    try {
      const inbox = await client.getInbox() as { items?: PollItem[] }
      item = (inbox.items ?? []).find((row) => row.requestId === id)
    } catch { continue }
    if (!item || item.state === "queued") continue
    if (item.state === "done" || item.state === "applied") return { ok: true, reason: "" }
    if (item.state !== "refused") continue
    const err = item.error
    const code = item.code || (typeof err === "object" ? err?.code : undefined)
    return { ok: false, reason: item.message || (typeof err === "string" ? err : err?.message) || "rejected", ...(code ? { code } : {}) }
  }
  return { ok: false, code: "timeout", reason: "timed out waiting for the board writer", requestId: id }
}

export async function postStall(client: ApiClient, body: Record<string, unknown>): Promise<{ status: number; outcome: string; requestId?: string; code?: string }> {
  if (body.action === "resume_runner") {
    try {
      await client.postSettingsPause({ paused: false })
      const settings = await client.getSettings() as SettingsBody & { values?: Record<string, unknown> }
      if (settings.values?.["runner.enabled"] !== false) return { status: 200, outcome: "" }
      await client.putSettings({ files: { [settings.path ?? ""]: settings.version ?? "" }, changes: [{ key: "runner.enabled", value: true }] })
      return { status: 200, outcome: "" }
    } catch (error) {
      return { status: 500, outcome: error instanceof Error ? error.message : "" }
    }
  }
  const result = await client.postAction(body)
  return { status: result.status, outcome: result.outcome || "", ...(result.requestId ? { requestId: result.requestId } : {}), ...(result.code ? { code: result.code } : {}) }
}
