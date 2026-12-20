export type SwitchRow = { model: string; disabled: boolean; reason?: string; section: "fallback" | "other" }
export type SwitchListInput = {
  role: string; current: string; fallbacks: string[]; catalog: string[]
  paused?: { provider: string; until: string; cause?: string }[]
  authFailed?: string[]; independentOf?: { role: string; model: string }
  families?: Record<string, string> | { contains: string; family: string }[]; filter?: string
}

const MODEL_ID = /^[^/\s]+\/\S+$/
const PROVIDER_CAUSES = new Set(["quota", "auth", "provider_error", "model_unavailable"])
export const unknownModelNote = "Not in opencode models."

export const providerOf = (m: string) => m.split("/")[0] ?? m
export const shortModel = (m: string) => { const i = m.indexOf("/"); return i < 0 ? m : m.slice(i + 1) }
export const resumeKeepsSettings = (code?: string) => code === "timeout"
export const roleAddFieldId = (role: string) => `fallback-add-${role}`
export const roleDisclosureId = (role: string) => `fallback-role-btn-${role}`
export const switchLoadAlert = (failed: boolean) => failed ? "Couldn't load models." : ""
export const switchArrowClaimsKey = (key: string, onFilter: boolean) => onFilter && (key === "ArrowDown" || key === "ArrowUp")
export const switchSheetStopsKey = (key: string) => key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End"
export function focusCycleItem(node: { hasAttribute: (n: string) => boolean; getAttribute: (n: string) => string | null; checked?: boolean }) {
  return !node.hasAttribute("disabled") && (node.getAttribute("type") !== "radio" || node.checked === true)
}
export const resumeButtonFaces = (label: string) => label.startsWith("Resume") ? { long: label, short: "Resume" } : null
export function untilClock(until: string | undefined): string {
  if (!until) return ""
  if (/^\d{1,2}:\d{2}$/.test(until)) return until.padStart(5, "0")
  const parsed = Date.parse(until)
  if (!Number.isFinite(parsed)) return until
  const d = new Date(parsed)
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}
export const triedMeta = (at: string | undefined) => { const c = untilClock(at); return c ? `tried ${c} · failed` : "tried · failed" }
const idleStop = (cause: string | undefined) => cause === "idle" || cause === "no_progress"
export const switchNowLine = (cause: string | undefined) => {
  const name = cause || "idle"
  return `stopped on ${name}${idleStop(name) ? ", which doesn't switch models by itself" : ""}`
}
function familyName(model: string, families?: SwitchListInput["families"]): string {
  if (Array.isArray(families)) {
    const m = model.toLowerCase()
    for (const rule of families) if (m.includes(rule.contains)) return rule.family
    return `unknown:${m.split("/")[0] || m}`
  }
  return families?.[model] ?? `unknown:${(model.split("/")[0] || model).toLowerCase()}`
}
export const familyPill = (model: string, families?: SwitchListInput["families"], unknown = "") =>
  familyName(model, families).replace(/^unknown:/, unknown)
export function sameFamilyWarning(model: string, otherRole: string, otherModel: string, families?: SwitchListInput["families"]): string {
  if (!otherModel) return ""
  const family = familyName(model, families)
  return familyName(otherModel, families) !== family ? "" : `Same family as ${otherRole} (${family}): skipped on cards ${otherRole} made with it.`
}
export function otherFamilySuggestions(catalog: string[], chosen: string[], families?: SwitchListInput["families"], limit = 3): string[] {
  const seen = new Set<string>(), chips: string[] = []
  for (const model of catalog) {
    const family = familyName(model, families)
    if (seen.has(family) || chosen.includes(model)) continue
    seen.add(family); chips.push(model)
    if (chips.length === limit) break
  }
  return chips
}
export const effectiveRoleModel = (role: string, roles: { name: string; model: string }[], overrides: { role: string; model: string }[]) =>
  overrides.find((r) => r.role === role && r.model)?.model ?? roles.find((r) => r.name === role)?.model ?? ""
export const switchShownModel = (role: string, roles: { name: string; model: string }[], overrides: { role: string; model: string }[], requestModel = "") =>
  effectiveRoleModel(role, roles, overrides) || requestModel
export const chainWithPrevious = (previous: string, chain: string[], next: string) =>
  [previous, ...chain.filter((m) => m !== previous && m !== next)].filter((m) => m && m !== next)
export function switchGroups(rows: SwitchRow[], expanded: boolean, filtered: boolean) {
  const fallbacks = rows.filter((r) => r.section === "fallback" && !r.disabled)
  const usable = rows.filter((r) => r.section === "other" && !r.disabled)
  const others = expanded || filtered ? usable : usable.slice(0, 5)
  return { fallbacks, others, blocked: rows.filter((r) => r.disabled), hidden: usable.length - others.length, otherCount: usable.length }
}
function disableReason(model: string, input: SwitchListInput): string | undefined {
  const provider = providerOf(model)
  const paused = (input.paused ?? []).find((r) => r.provider.toLowerCase() === provider.toLowerCase())
  if (paused) return `${provider} paused until ${untilClock(paused.until) || paused.until}`
  if ((input.authFailed ?? []).some((n) => n.toLowerCase() === provider.toLowerCase())) return `${provider} login failed`
  const other = input.independentOf
  if (other && familyName(model, input.families) === familyName(other.model, input.families))
    return `Same family as ${other.role} (${familyName(model, input.families)}): can't review its cards`
  return undefined
}
export function buildSwitchList(input: SwitchListInput): { rows: SwitchRow[]; custom?: { model: string; reason: string; disabled?: boolean } } {
  const filter = (input.filter ?? "").trim().toLowerCase()
  const hit = (model: string) => !filter || model.toLowerCase().includes(filter)
  const seen = new Set<string>()
  const take = (model: string, section: SwitchRow["section"], into: SwitchRow[]) => {
    if (!model || model === input.current || seen.has(model) || !hit(model)) return
    seen.add(model)
    const reason = disableReason(model, input)
    into.push({ model, disabled: Boolean(reason), section, ...(reason ? { reason } : {}) })
  }
  const fallbacks: SwitchRow[] = [], others: SwitchRow[] = []
  for (const model of input.fallbacks) take(model, "fallback", fallbacks)
  for (const model of input.catalog) take(model, "other", others)
  const usable = (rows: SwitchRow[]) => rows.filter((r) => !r.disabled)
  const blocked = (rows: SwitchRow[]) => rows.filter((r) => r.disabled)
  const typed = (input.filter ?? "").trim()
  const known = new Set([input.current, ...input.fallbacks, ...input.catalog])
  const customBlock = MODEL_ID.test(typed) ? disableReason(typed, input) : undefined
  const custom = MODEL_ID.test(typed) && !known.has(typed)
    ? { model: typed, reason: customBlock ?? unknownModelNote, ...(customBlock ? { disabled: true as const } : {}) }
    : undefined
  return { ...(custom ? { custom } : {}), rows: [...usable(fallbacks), ...usable(others), ...blocked(fallbacks), ...blocked(others)] }
}
const isProviderCause = (cause: string | undefined) => Boolean(cause && PROVIDER_CAUSES.has(cause))
export const switchCauses = (cause: string | undefined) => isProviderCause(cause) || idleStop(cause)
export function bannerButtonPlan(input: { cause: string; role: string; cardId: string; parked: boolean; roles?: string[] }): { primary: string; secondary: string | null; ghost: string } {
  const resume = (input.roles?.length ?? 0) > 1 ? "Resume all" : `Resume ${input.role}`
  const inspect = input.cardId ? `Inspect ${input.cardId}` : ""
  const swap = "Switch model ▾"
  if (PROVIDER_CAUSES.has(input.cause)) return { primary: swap, secondary: null, ghost: resume }
  if (input.parked || !input.cardId) return { primary: resume, secondary: swap, ghost: inspect }
  return { primary: inspect, secondary: swap, ghost: resume }
}
export function fallbackYamlPreview(input: { providers: string[]; roles?: Record<string, string[] | null | undefined> }): string {
  const lines: string[] = []
  if (input.providers.length) { lines.push("providers:"); for (const m of input.providers) lines.push(`  - ${m}`) }
  else lines.push("providers: []")
  const roles = Object.entries(input.roles ?? {}).filter((e): e is [string, string[]] => Array.isArray(e[1]))
  if (roles.length) {
    lines.push("roles:")
    for (const [role, models] of roles) {
      lines.push(`  ${role}:`)
      if (models.length) { lines.push("    providers:"); for (const m of models) lines.push(`      - ${m}`) }
      else lines.push("    providers: []")
    }
  }
  return `${lines.join("\n")}\n`
}
function bannerLine2(input: { cause?: string; role: string; provider?: string; model?: string; cardId?: string; fallbackCount?: number; triedCount?: number; parked?: boolean }): { text: string; addLink: boolean } | null {
  const cause = input.cause
  if (!cause) return null
  const provider = input.provider || providerOf(input.model ?? "") || "provider"
  const short = input.model ? shortModel(input.model) : "model"
  if (idleStop(cause) && input.parked) return null
  if (cause === "quota") {
    const count = input.fallbackCount ?? 0, tried = input.triedCount ?? 0
    const who = count === 0 ? `${input.role} has no fallback models.` : tried >= count ? "every fallback failed too." : tried > 0 ? `${tried} of ${count} fallbacks failed.` : `${input.role} has ${count} fallback${count === 1 ? "" : "s"}.`
    return { text: `Last error: quota. ${provider} is paused and ${who}`, addLink: count === 0 }
  }
  if (cause === "auth") return { text: `Last error: auth. ${provider} rejected the login.`, addLink: false }
  if (cause === "model_unavailable") return { text: `Last error: model_unavailable. opencode doesn't offer ${short}.`, addLink: false }
  if (cause === "provider_error") return { text: `Last error: provider_error. ${provider} failed.`, addLink: false }
  if (idleStop(cause)) return { text: `Last error: ${cause} on ${short}.${input.cardId ? ` Resuming now would run ${input.cardId} again.` : ""}`, addLink: false }
  return null
}
export function focusChainControl(root: { querySelector: (q: string) => Element | null }, name: string): Element | null {
  try { return root.querySelector(`[aria-label="${CSS.escape(name)}"]`) } catch { return root.querySelector(`[aria-label="${name}"]`) }
}
export const isModelId = (value: string) => MODEL_ID.test(value)

export type StallTrigger = {
  id: string
  title: string
  error: string
  errorCode?: string
  starts?: number
  parked: boolean
}

export type StallBlocker = {
  reason: "suspended" | "daily_limit" | "paused" | "usage_stopped" | "offline"
  roles: string[] | "all"
  readyBlockedCount: number
  resetsAt?: string
  suspendedUntil?: string
  dailySessions?: { used: number; limit: number }
  usage?: { key: string; used: number; limit: number }
  triggerCard?: StallTrigger
  actions: string[]
  role?: string
  causeKind?: string
  lastModel?: string
  triedFallbacks?: { model: string; at: string; kind: string }[]
  fallbackCount?: number
  provider?: string
}

function trigger(value: unknown): StallTrigger | undefined {
  if (!value || typeof value !== "object") return undefined
  const row = value as Partial<StallTrigger>
  if (typeof row.id !== "string" || !row.id) return undefined
  const t: StallTrigger = { id: row.id, title: typeof row.title === "string" ? row.title : row.id, error: typeof row.error === "string" ? row.error : "", parked: row.parked === true }
  if (typeof row.errorCode === "string") t.errorCode = row.errorCode
  if (typeof row.starts === "number") t.starts = row.starts
  return t
}

export function asBlockers(value: unknown): StallBlocker[] {
  if (!Array.isArray(value)) return []
  const out: StallBlocker[] = []
  const ok = ["suspended", "daily_limit", "paused", "usage_stopped", "offline"] as const
  for (const item of value) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    const reason = row.reason as StallBlocker["reason"]
    if (!ok.includes(reason as typeof ok[number])) continue
    const roles = row.roles === "all" || (Array.isArray(row.roles) && (row.roles as unknown[]).every((r) => typeof r === "string")) ? row.roles as StallBlocker["roles"] : "all"
    const t = trigger(row.triggerCard)
    const b: StallBlocker = {
      reason, roles,
      readyBlockedCount: typeof row.readyBlockedCount === "number" ? row.readyBlockedCount : 0,
      actions: Array.isArray(row.actions) ? (row.actions as unknown[]).filter((a): a is string => typeof a === "string") : [],
    }
    for (const k of ["resetsAt", "suspendedUntil", "causeKind", "lastModel", "provider", "role"] as const)
      if (typeof row[k] === "string" && (k !== "role" || row[k])) (b as Record<string, unknown>)[k] = row[k]
    if (row.dailySessions && typeof row.dailySessions === "object") b.dailySessions = row.dailySessions as StallBlocker["dailySessions"]
    if (row.usage && typeof row.usage === "object") b.usage = row.usage as StallBlocker["usage"]
    if (t) b.triggerCard = t
    if (Array.isArray(row.triedFallbacks)) b.triedFallbacks = row.triedFallbacks as StallBlocker["triedFallbacks"]
    if (typeof row.fallbackCount === "number") b.fallbackCount = row.fallbackCount
    out.push(b)
  }
  return out
}


type StripButton = { id: string; label: string; aria?: string }
export type StripModel = {
  reason: StallBlocker["reason"]; lead: string; cause: string; note?: string; also?: string; more?: number
  primary?: StripButton; secondary?: StripButton
}

const TIE = ["usage_stopped", "daily_limit", "suspended", "paused"] as const
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function formatReset(iso: string | undefined, now = new Date()): string {
  const target = iso && Number.isFinite(Date.parse(iso)) ? new Date(iso) : new Date(Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`) + 86_400_000)
  const hm = `${String(target.getHours()).padStart(2, "0")}:${String(target.getMinutes()).padStart(2, "0")}`
  const delta = target.getTime() - now.getTime()
  return delta >= 0 && delta < 86_400_000 ? hm : `${DAYS[target.getDay()]} ${hm}`
}
function relativeIn(iso: string | undefined, now = new Date()): string {
  if (!iso) return ""
  const ms = Date.parse(iso) - now.getTime()
  if (!Number.isFinite(ms) || ms <= 0) return ""
  const minutes = Math.round(ms / 60_000), hours = Math.floor(minutes / 60), rest = minutes % 60
  if (hours && rest) return `in ${hours} h ${rest} min`
  if (hours) return `in ${hours} h`
  return `in ${rest} min`
}
export function rankBlockers(blockers: StallBlocker[]): StallBlocker[] {
  return blockers.filter((r) => r.readyBlockedCount > 0 && r.reason !== "offline").slice().sort((a, b) =>
    b.readyBlockedCount - a.readyBlockedCount || TIE.indexOf(a.reason as typeof TIE[number]) - TIE.indexOf(b.reason as typeof TIE[number]))
}
const rolesOf = (b: StallBlocker) => b.roles === "all" ? [] : b.roles.filter((r) => r.length > 0)
function until(b: StallBlocker, now: Date): string {
  if (!b.resetsAt) return "you resume it"
  const hm = formatReset(b.resetsAt, now), rel = relativeIn(b.resetsAt, now)
  return rel ? `${hm} (${rel})` : hm
}
function causeOf(b: StallBlocker, now: Date): string {
  if (b.reason === "paused") return "The runner is paused. Nothing starts until you resume it."
  if (b.reason === "daily_limit") {
    const used = b.dailySessions ? b.dailySessions.limit : 0
    const heavy = b.triggerCard?.starts ? ` ${b.triggerCard.id} used ${b.triggerCard.starts} of them.` : ""
    return `All roles used today's ${used} sessions. Resets at ${until(b, now)}.${heavy}`
  }
  if (b.reason === "usage_stopped") {
    const u = b.usage
    const money = u?.key === "cost" ? `$${u.used} of $${u.limit}` : u ? `${u.used} of ${u.limit}` : "today's usage limit"
    return `Agents stopped at today's usage limit (${money}). Resumes at ${until(b, now)}.`
  }
  if (b.reason === "suspended") {
    const roles = rolesOf(b), when = until(b, now)
    const after = b.triggerCard?.starts ? ` after ${b.triggerCard.id} failed ${b.triggerCard.starts} ${b.triggerCard.starts === 1 ? "time" : "times"} in a row` : ""
    if (roles.length === 1) return `${roles[0]} is suspended until ${when}${after}.`
    if (roles.length === 2) return `${roles[0]} and ${roles[1]} are suspended until ${when}.`
    if (roles.length > 2) return `${roles.length} roles are suspended until ${when}.`
    return `A role is suspended until ${when}.`
  }
  return "The board is offline."
}
function noteOf(b: StallBlocker): string | undefined {
  const t = b.triggerCard
  if (b.reason !== "suspended" || !t) return undefined
  const code = t.errorCode ? `Last error: ${t.errorCode}. ` : ""
  return t.parked ? `${code}${t.id} is parked in Needs me, so resuming won't retry it.` : `${code}Resuming now would run ${t.id} again.`
}
function buttons(b: StallBlocker, now: Date): { primary?: StripButton; secondary?: StripButton } {
  const inspect = b.triggerCard ? { id: "inspect_card", label: `Inspect ${b.triggerCard.id}` } : undefined
  if (b.reason === "suspended") {
    const roles = rolesOf(b), resume = { id: "resume_role", label: roles.length > 1 ? "Resume all" : `Resume ${roles[0] ?? "role"}` }
    return b.triggerCard && !b.triggerCard.parked && inspect ? { primary: inspect, secondary: resume } : { primary: resume, secondary: inspect }
  }
  if (b.reason === "daily_limit") return { primary: { id: "raise_limit", label: "Raise limit", aria: "Raise limit in Settings" }, secondary: inspect }
  if (b.reason === "paused") return { primary: { id: "resume_runner", label: "Resume runner" } }
  if (b.reason === "usage_stopped") return { primary: { id: "resume_usage", label: `Resume until ${formatReset(b.resetsAt, now)}` }, secondary: { id: "raise_limit", label: "Raise limit", aria: "Raise limit in Settings" } }
  return {}
}
export function stallFallbackNote(b: StallBlocker): { text: string; addLink: boolean } | null {
  const listed = b.roles === "all" ? "" : b.roles.length === 1 ? b.roles[0] ?? "" : ""
  return bannerLine2({
    cause: b.causeKind, role: b.role || listed, provider: b.provider, model: b.lastModel,
    cardId: b.triggerCard?.id, fallbackCount: b.fallbackCount ?? b.triedFallbacks?.length ?? 0,
    triedCount: b.triedFallbacks?.length ?? 0, parked: b.triggerCard?.parked,
  })
}
export function stallStrip(blockers: StallBlocker[], now = new Date()): StripModel | null {
  const ranked = rankBlockers(blockers), blocker = ranked[0]
  if (!blocker) return null
  const next = ranked[1], acts = buttons(blocker, now)
  const n = blocker.readyBlockedCount
  return {
    reason: blocker.reason,
    lead: `${n === 1 ? "1 Ready card" : `${n} Ready cards`} ${blocker.reason === "paused" ? (n === 1 ? "is" : "are") + " waiting." : "can't start."}`,
    cause: causeOf(blocker, now),
    ...(noteOf(blocker) ? { note: noteOf(blocker) } : {}),
    ...(next ? { also: causeOf(next, now) } : {}),
    ...(ranked.length > 2 ? { more: ranked.length - 2 } : {}),
    ...acts,
  }
}

