import type { RunnerState } from "../store.ts"

type Ev = { type: string; ts: string; data: Record<string, unknown> }

export type ProviderPause = { provider: string; until: string; cause: string }
export type ModelOverrideRow = { role: string; model: string; until: string }
export type TriedFallback = { model: string; at: string; kind: string }

function causeKindOf(data: Record<string, unknown>): string {
  const cause = data.cause
  if (typeof cause === "string") return cause
  if (cause && typeof cause === "object" && typeof (cause as { kind?: unknown }).kind === "string") return (cause as { kind: string }).kind
  return ""
}

export function pausedProviders(events: readonly Ev[], nowMs: number, suspended?: RunnerState["suspended"]): ProviderPause[] {
  const rows = new Map<string, ProviderPause | undefined>()
  for (const event of events) {
    const provider = typeof event.data.provider === "string" ? event.data.provider : ""
    if (!provider) continue
    const key = provider.toLowerCase()
    if (event.type === "runner_provider_resumed") rows.set(key, undefined)
    if (event.type === "runner_provider_paused" && typeof event.data.until === "string")
      rows.set(key, { provider, until: event.data.until, cause: causeKindOf(event.data) })
  }
  for (const held of Object.values(suspended ?? {})) {
    const kind = held.cause?.kind
    const provider = kind === "auth" || kind === "quota" ? held.cause?.provider : undefined
    if (!provider) continue
    const key = provider.toLowerCase()
    const pause = rows.get(key)
    if (pause && !(pause.until && Date.parse(pause.until) <= nowMs)) continue
    if (held.until && Date.parse(held.until) <= nowMs) continue
    rows.set(key, { provider, until: held.until, cause: kind === "quota" ? "quota" : "auth" })
  }
  return [...rows.values()].filter((row): row is ProviderPause => !!row && !(row.until && Date.parse(row.until) <= nowMs))
}

export function overrideRows(runner: RunnerState, nowMs: number): ModelOverrideRow[] {
  return Object.entries(runner.overrides ?? {}).flatMap(([role, row]) => {
    if (!row.model) return []
    if (row.until && Date.parse(row.until) <= nowMs) return []
    return [{ role, model: row.model, until: row.until }]
  })
}

export function suspensionFacts(events: readonly Ev[], role: string, causeKind?: string, configured = 0): {
  causeKind?: string
  lastModel?: string
  triedFallbacks?: TriedFallback[]
  fallbackCount: number
  provider?: string
} {
  let start = 0
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]!.type === "runner_resumed" && events[i]!.data.role === role) { start = i + 1; break }
  }
  const tried = new Map<string, TriedFallback>()
  let lastModel: string | undefined
  for (let i = start; i < events.length; i++) {
    const event = events[i]!
    if (event.data.role !== role) continue
    const outcome = event.data.outcome
    const succeeded = event.type === "runner_stopped" && typeof outcome === "string" && outcome !== "failed" && event.data.retrying !== true
    if (succeeded) { tried.clear(); if (typeof event.data.model === "string") lastModel = event.data.model; continue }
    if (event.type === "runner_stopped" && typeof event.data.model === "string") lastModel = event.data.model
    if (event.type === "runner_fallback" && typeof event.data.model === "string")
      tried.set(event.data.model, { model: event.data.model, at: event.ts, kind: causeKindOf(event.data) || (typeof event.data.message === "string" ? event.data.message : "") })
  }
  const unique = [...tried.values()]
  const provider = lastModel?.split("/")[0]
  return {
    ...(causeKind ? { causeKind } : {}),
    ...(lastModel ? { lastModel } : {}),
    ...(provider ? { provider } : {}),
    ...(unique.length ? { triedFallbacks: unique } : {}),
    fallbackCount: configured,
  }
}

export function shellFrom(stall: { pausedProviders?: ProviderPause[]; overrides?: ModelOverrideRow[]; blockers: unknown[] }) {
  return {
    pausedProviders: stall.pausedProviders ?? [],
    overrides: stall.overrides ?? [],
    blockers: stall.blockers,
  }
}
