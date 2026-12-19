export type SwitchRow = {
  model: string
  disabled: boolean
  reason?: string
  section: "fallback" | "other"
}

export type SwitchListInput = {
  role: string
  current: string
  fallbacks: string[]
  catalog: string[]
  paused?: { provider: string; until: string; cause?: string }[]
  authFailed?: string[]
  independentOf?: { role: string; model: string }
  families?: Record<string, string> | { contains: string; family: string }[]
  filter?: string
}

const MODEL_ID = /^[^/\s]+\/\S+$/

export const unknownModelNote = "Not in opencode models."

export function providerOf(model: string): string {
  return model.split("/")[0] ?? model
}

export function familyPill(model: string, families?: SwitchListInput["families"], unknown = ""): string {
  return familyName(model, families).replace(/^unknown:/, unknown)
}

export function resumeKeepsSettings(code?: string): boolean {
  return code === "timeout"
}

export function focusChainControl(root: { querySelector: (query: string) => Element | null }, name: string): Element | null {
  return root.querySelector(`[aria-label="${CSS.escape(name)}"]`)
}

export function switchGroups(rows: SwitchRow[], expanded: boolean, filtered: boolean): { fallbacks: SwitchRow[]; others: SwitchRow[]; blocked: SwitchRow[]; hidden: number; otherCount: number } {
  const fallbacks = rows.filter((row) => row.section === "fallback" && !row.disabled)
  const usable = rows.filter((row) => row.section === "other" && !row.disabled)
  const others = collapsedOtherModels(usable, expanded, filtered)
  const blocked = rows.filter((row) => row.disabled)
  return { fallbacks, others, blocked, hidden: usable.length - others.length, otherCount: usable.length }
}

export function collapsedOtherModels<T>(sorted: T[], expanded: boolean, filtered: boolean): T[] {
  if (expanded || filtered) return sorted
  return sorted.slice(0, 5)
}

export function switchArrowClaimsKey(key: string, onFilter: boolean): boolean {
  return onFilter && (key === "ArrowDown" || key === "ArrowUp")
}

export function switchSheetStopsKey(key: string): boolean {
  return key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End"
}

export function otherFamilySuggestions(catalog: string[], chosen: string[], families?: SwitchListInput["families"], limit = 3): string[] {
  const seen = new Set<string>()
  const chips: string[] = []
  for (const model of catalog) {
    const family = familyName(model, families)
    if (seen.has(family) || chosen.includes(model)) continue
    seen.add(family)
    chips.push(model)
    if (chips.length === limit) break
  }
  return chips
}

export function fallbackLinkText(count: number): string {
  if (count <= 0) return "No fallbacks ›"
  return `+${count} fallback${count === 1 ? "" : "s"} ›`
}

export function fallbackCountsForRows(counts: Record<string, number> | null): Record<string, number> | null {
  if (!counts || !Object.keys(counts).length) return null
  return counts
}

export function fallbackCountsFromSources(
  settings: { values?: Record<string, unknown>; models?: Record<string, unknown> } | null,
  models: { roles?: Record<string, { providers?: string[] | null }> } | null,
): Record<string, number> | null {
  if (!settings) return null
  const values = settings.values ?? {}
  const global = Array.isArray(values.providers) ? values.providers.filter((item) => typeof item === "string") : []
  const names = new Set<string>([
    ...Object.keys(settings.models ?? {}),
    ...Object.keys(models?.roles ?? {}),
  ])
  for (const key of Object.keys(values)) {
    const match = /^roles\.([a-z][a-z0-9_-]*)\./.exec(key)
    if (match) names.add(match[1]!)
  }
  if (!names.size) return null
  const next: Record<string, number> = {}
  for (const name of names) {
    const own = values[`roles.${name}.providers`]
    const list = Array.isArray(own) ? own : models?.roles?.[name]?.providers ?? global
    next[name] = Array.isArray(list) ? list.length : global.length
  }
  return next
}

export function switchNowLine(cause: string | undefined): string {
  const name = cause || "idle"
  const tail = idleStop(name) ? ", which doesn't switch models by itself" : ""
  return `stopped on ${name}${tail}`
}

export function focusCycleItem(node: { hasAttribute: (name: string) => boolean; getAttribute: (name: string) => string | null; checked?: boolean }): boolean {
  return !node.hasAttribute("disabled") && (node.getAttribute("type") !== "radio" || node.checked === true)
}

export function roleAddFieldId(role: string): string {
  return `fallback-add-${role}`
}

export function roleDisclosureId(role: string): string {
  return `fallback-role-btn-${role}`
}

export function resumeButtonFaces(label: string): { long: string; short: string } | null {
  if (!label.startsWith("Resume")) return null
  return { long: label, short: "Resume" }
}

export function switchLoadAlert(failed: boolean): string {
  return failed ? "Couldn't load models." : ""
}

export function familyName(model: string, families?: Record<string, string> | { contains: string; family: string }[]): string {
  if (Array.isArray(families)) {
    const m = model.toLowerCase()
    for (const rule of families) if (m.includes(rule.contains)) return rule.family
    return `unknown:${m.split("/")[0] || m}`
  }
  const known = families?.[model]
  if (known) return known
  const provider = (model.split("/")[0] || model).toLowerCase()
  return `unknown:${provider}`
}

export function sameFamilyWarning(model: string, otherRole: string, otherModel: string, families?: Record<string, string> | { contains: string; family: string }[]): string {
  if (!otherModel) return ""
  const family = familyName(model, families)
  if (familyName(otherModel, families) !== family) return ""
  return `Same family as ${otherRole} (${family}): skipped on cards ${otherRole} made with it.`
}

export function shortModel(model: string): string {
  const cut = model.indexOf("/")
  return cut < 0 ? model : model.slice(cut + 1)
}

export function overrideUntil(overrides: { role: string; until?: string }[], role: string): string {
  return overrides.find((row) => row.role === role)?.until ?? ""
}

export function untilClock(until: string | undefined): string {
  if (!until) return ""
  if (/^\d{1,2}:\d{2}$/.test(until)) return until.padStart(5, "0")
  const parsed = Date.parse(until)
  if (!Number.isFinite(parsed)) return until
  const date = new Date(parsed)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

export function effectiveRoleModel(
  role: string,
  roles: { name: string; model: string }[],
  overrides: { role: string; model: string }[],
): string {
  const live = overrides.find((row) => row.role === role && row.model)
  if (live) return live.model
  return roles.find((row) => row.name === role)?.model ?? ""
}

export function switchShownModel(
  role: string,
  roles: { name: string; model: string }[],
  overrides: { role: string; model: string }[],
  requestModel = "",
): string {
  return effectiveRoleModel(role, roles, overrides) || requestModel
}

export function triedMeta(at: string | undefined): string {
  const clock = untilClock(at)
  return clock ? `tried ${clock} · failed` : "tried · failed"
}

function disableReason(model: string, input: SwitchListInput): string | undefined {
  const provider = providerOf(model)
  const paused = (input.paused ?? []).find((row) => row.provider.toLowerCase() === provider.toLowerCase())
  if (paused) return `${provider} paused until ${untilClock(paused.until) || paused.until}`
  if ((input.authFailed ?? []).some((name) => name.toLowerCase() === provider.toLowerCase())) return `${provider} login failed`
  const other = input.independentOf
  if (other) {
    const family = familyName(model, input.families)
    if (familyName(other.model, input.families) === family)
      return `Same family as ${other.role} (${family}): can't review its cards`
  }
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
  const fallbacks: SwitchRow[] = []
  const others: SwitchRow[] = []
  for (const model of input.fallbacks) take(model, "fallback", fallbacks)
  for (const model of input.catalog) take(model, "other", others)
  const usable = (rows: SwitchRow[]) => rows.filter((row) => !row.disabled)
  const blocked = (rows: SwitchRow[]) => rows.filter((row) => row.disabled)
  const rows = [...usable(fallbacks), ...usable(others), ...blocked(fallbacks), ...blocked(others)]
  const typed = (input.filter ?? "").trim()
  const known = new Set([input.current, ...input.fallbacks, ...input.catalog])
  const customBlock = MODEL_ID.test(typed) ? disableReason(typed, input) : undefined
  const custom = MODEL_ID.test(typed) && !known.has(typed)
    ? { model: typed, reason: customBlock ?? unknownModelNote, ...(customBlock ? { disabled: true } : {}) }
    : undefined
  return { ...(custom ? { custom } : {}), rows }
}

const PROVIDER_CAUSES = new Set(["quota", "auth", "provider_error", "model_unavailable"])

function idleStop(cause: string | undefined): boolean {
  return cause === "idle" || cause === "no_progress"
}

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
  if (input.providers.length) {
    lines.push("providers:")
    for (const model of input.providers) lines.push(`  - ${model}`)
  } else lines.push("providers: []")
  const roles = Object.entries(input.roles ?? {}).filter((entry): entry is [string, string[]] => Array.isArray(entry[1]))
  if (roles.length) {
    lines.push("roles:")
    for (const [role, models] of roles) {
      lines.push(`  ${role}:`)
      if (models.length) {
        lines.push("    providers:")
        for (const model of models) lines.push(`      - ${model}`)
      } else lines.push("    providers: []")
    }
  }
  return `${lines.join("\n")}\n`
}

function lastError(text: string, addLink = false): { text: string; addLink: boolean } {
  return { text: `Last error: ${text}`, addLink }
}

export function bannerLine2(input: { cause?: string; role: string; provider?: string; model?: string; cardId?: string; fallbackCount?: number; triedCount?: number; parked?: boolean }): { text: string; addLink: boolean } | null {
  const cause = input.cause
  if (!cause) return null
  const provider = input.provider || providerOf(input.model ?? "") || "provider"
  const short = input.model ? shortModel(input.model) : "model"
  if (idleStop(cause) && input.parked) return null
  if (cause === "quota") {
    const count = input.fallbackCount ?? 0
    const tried = input.triedCount ?? 0
    const who = count === 0
      ? `${input.role} has no fallback models.`
      : tried >= count ? "every fallback failed too."
      : tried > 0 ? `${tried} of ${count} fallbacks failed.`
      : `${input.role} has ${count} fallback${count === 1 ? "" : "s"}.`
    return lastError(`quota. ${provider} is paused and ${who}`, count === 0)
  }
  if (cause === "auth") return lastError(`auth. ${provider} rejected the login.`)
  if (cause === "model_unavailable") return lastError(`model_unavailable. opencode doesn't offer ${short}.`)
  if (cause === "provider_error") return lastError(`provider_error. ${provider} failed.`)
  if (idleStop(cause)) {
    const card = input.cardId ? ` Resuming now would run ${input.cardId} again.` : ""
    return lastError(`${cause} on ${short}.${card}`)
  }
  return null
}

export function isProviderCause(cause: string | undefined): boolean {
  return Boolean(cause && PROVIDER_CAUSES.has(cause))
}

export function switchCauses(cause: string | undefined): boolean {
  return isProviderCause(cause) || idleStop(cause)
}

export function chainWithPrevious(previous: string, chain: string[], next: string): string[] {
  const rest = chain.filter((model) => model !== previous && model !== next)
  return [previous, ...rest].filter((model) => model && model !== next)
}
