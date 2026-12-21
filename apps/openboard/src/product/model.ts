import type { ContextPayload, ContextSuggestion, DecisionItem, RulesPayload, SignalItem, StatsPayload, StatsUsageRow } from "@openboard/api"
import { actionErrorMessage } from "../board/card-model.ts"

export function actionResultError(result: { status: number; sentence?: string; code?: string; outcome?: string }): string | null {
  if (result.status === 200 || result.status === 202) return null
  const code = result.code?.trim() ?? ""
  const outcome = result.outcome?.trim() ?? ""
  const message = actionErrorMessage({
    status: result.status,
    sentence: result.sentence,
    outcome: outcome && outcome !== code && outcome !== String(result.status) ? outcome : "",
  })
  if (message && message !== "Action failed") return message
  return code || `Request failed (${result.status})`
}

export type ProductScreen = "signals" | "decisions" | "context"
export type StatsSince = "7d" | "30d"
export type DecisionFilter = "all" | "needs" | "decided" | "superseded"
export type SignalStatus = "new" | "progress" | "shipped" | "closed"

const SCREENS: ProductScreen[] = ["signals", "decisions", "context"]

const SIGNAL_LABEL: Record<string, string> = {
  new: "New",
  progress: "In progress",
  shipped: "Shipped",
  closed: "Closed",
}

const DECISION_LABEL: Record<string, string> = {
  all: "All",
  needs: "Needs you",
  decided: "Decided",
  superseded: "Superseded",
  open: "Open",
}

export type ContextRulesSummary = {
  noteCount: number
  pendingSuggestionCount: number
  ruleCount: number
  hasContext: boolean
  ruleSuggestions: ContextSuggestion[]
  ruleRefused: ContextSuggestion[]
}

export type StatsModelRow = {
  name: string
  model: string
  provider: string
  tokens: number
  tokensText: string
  cost: number
  costText: string
  sharePct: number
}

export type StatsSummary = {
  cardsFinished: number
  kinds: string
  cycleText: string
  tokens: number
  tokensText: string
  spend: number
  spendText: string
  dayPeak: number
  days: number[]
  requeued: number
  held: number
  requeuedText: string
  heldText: string
  noTime: boolean
  time: { working: number; you: number; merge: number; held: number }
  models: StatsModelRow[]
  occupancy: number[]
  maxParallel: number | null
  maxParallelText: string
}

export function normalizeProductScreen(value: string | undefined): ProductScreen {
  return SCREENS.includes(value as ProductScreen) ? value as ProductScreen : "signals"
}

export function productTabLabel(tab: ProductScreen, count = 0): string {
  if (tab === "signals") return "Signals"
  if (tab === "decisions") return "Decisions"
  return count > 0 ? `Context ${count}` : "Context"
}

export function signalStatusLabel(status: string): string {
  return SIGNAL_LABEL[status] ?? status
}

export function decisionStatusLabel(status: string): string {
  return DECISION_LABEL[status] ?? status
}

export function normalizeStatsSince(value: string | undefined): StatsSince {
  return value === "30d" ? "30d" : "7d"
}

function pendingRows(rows: ContextSuggestion[] | undefined): ContextSuggestion[] {
  return (rows ?? []).filter((row) => row.status === "pending" || row.status === "revising")
}

export function summarizeContextRules(context: ContextPayload, rules: RulesPayload | null | undefined): ContextRulesSummary {
  const notes = context.notes ?? []
  const ruleSuggestions = rules?.suggestions ?? []
  const ruleRefused = rules?.refused ?? []
  const pending = [...pendingRows(context.suggestions), ...pendingRows(ruleSuggestions)]
  const ruleCount = rules?.rules?.length ?? 0
  const hasContext = Boolean(context.pitch || context.stage || context.focus || context.guidance || notes.length || pending.length)
  return { noteCount: notes.length, pendingSuggestionCount: pending.length, ruleCount, hasContext, ruleSuggestions, ruleRefused }
}

export function ruleStatusMark(status?: string): string {
  if (status === "declined") return "Declined"
  if (status === "changed") return "Changed"
  if (status === "added") return "This repo"
  return "Standard"
}

/** Edit base is the displayed-rules revision only; ack polls must not advance it. */
export function captureDisplayedRulesRev(displayedRev: string): string {
  return displayedRev || "0"
}

export function suggestionSummary(row: { summary?: string; reason?: string; title?: string; to?: string; target?: string }): string {
  return row.to || row.title || row.summary || row.target || "Suggestion"
}

export function formatSignalAge(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return ""
  if (seconds < 60) return `${Math.floor(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

export function formatCount(value: number): string {
  if (!Number.isFinite(value)) return "0"
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (abs >= 10_000) return `${Math.round(value / 1000)}k`
  if (abs >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
}

export function formatSpend(value: number): string {
  if (!Number.isFinite(value)) return "n/a"
  return `$${value.toFixed(2)}`
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "n/a"
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours > 0) return minutes ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes > 0) return `${minutes}m`
  return `${total}s`
}

function splitModel(name: string): { model: string; provider: string } {
  const cut = name.indexOf("/")
  if (cut < 0) return { model: name, provider: "not reported" }
  return { provider: name.slice(0, cut), model: name.slice(cut + 1) }
}

function finiteStat(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

export function shownStatText(value: unknown): string {
  const numeric = finiteStat(value)
  if (numeric !== null) return formatCount(numeric)
  if (typeof value === "string") {
    const hit = /^n\/a(?:\s*\((.*)\))?$/i.exec(value.trim())
    if (hit) return "n/a"
    if (value.trim()) return value.trim()
  }
  return "n/a"
}

export function buildStatsSummary(payload: StatsPayload): StatsSummary {
  const days = Array.isArray(payload.chart?.days) ? payload.chart.days : []
  const time = {
    working: Number(payload.chart?.timeMs?.working) || 0,
    you: Number(payload.chart?.timeMs?.you) || 0,
    merge: Number(payload.chart?.timeMs?.merge) || 0,
    held: Number(payload.chart?.timeMs?.held) || 0,
  }
  const usage = payload.usage && typeof payload.usage === "object" ? payload.usage : undefined
  const entries = Object.entries(usage?.byModel ?? {})
  const maxCost = Math.max(0, ...entries.map(([, row]) => finiteStat(row.cost) ?? 0))
  const models = entries.map(([name, row]) => modelRow(name, row, maxCost))
  const tokens = usage ? usageMetric(usage.total?.total, entries.map(([, row]) => row.total), formatCount) : { value: 0, text: "n/a" }
  const spend = usage ? usageMetric(usage.total?.cost, entries.map(([, row]) => row.cost), formatSpend) : { value: 0, text: "n/a" }
  const kinds = Object.entries(payload.finished?.byKind ?? {}).map(([kind, count]) => `${count} ${kind}`).join(", ")
  const median = payload.finished?.medianMs
  const maxParallel = finiteStat(payload.chart?.maxParallel)
  return {
    cardsFinished: payload.finished?.count ?? 0,
    kinds,
    cycleText: typeof median === "number" ? formatDuration(median) : "n/a",
    tokens: tokens.value,
    tokensText: tokens.text,
    spend: spend.value,
    spendText: spend.text,
    dayPeak: days.length ? Math.max(...days) : 0,
    days,
    requeued: finiteStat(payload.requeued) ?? 0,
    held: finiteStat(payload.held) ?? 0,
    requeuedText: shownStatText(payload.requeued),
    heldText: shownStatText(payload.held),
    noTime: [time.working, time.you, time.merge, time.held].every((part) => part < 1000),
    time,
    models,
    occupancy: Array.isArray(payload.chart?.occupancy) ? payload.chart.occupancy : [],
    maxParallel,
    maxParallelText: maxParallel === null ? "n/a" : formatCount(maxParallel),
  }
}

function sumFinite(values: Array<number | string | undefined>): number | null {
  let sum = 0
  let any = false
  for (const value of values) {
    const numeric = finiteStat(value)
    if (numeric === null) continue
    any = true
    sum += numeric
  }
  return any ? sum : null
}

function usageMetric(primary: number | string | undefined, parts: Array<number | string | undefined>, format: (value: number) => string): { value: number; text: string } {
  const numeric = finiteStat(primary)
  if (numeric !== null) return { value: numeric, text: format(numeric) }
  if (typeof primary === "string") return { value: 0, text: "n/a" }
  const sum = sumFinite(parts)
  if (sum === null) return { value: 0, text: "n/a" }
  return { value: sum, text: format(sum) }
}

function modelRow(name: string, row: StatsUsageRow, maxCost: number): StatsModelRow {
  const named = splitModel(name)
  const tokens = finiteStat(row.total)
  const cost = finiteStat(row.cost)
  return {
    name,
    model: named.model,
    provider: named.provider,
    tokens: tokens ?? 0,
    tokensText: tokens === null ? "n/a" : formatCount(tokens),
    cost: cost ?? 0,
    costText: cost === null ? "n/a" : formatSpend(cost),
    sharePct: maxCost > 0 && cost !== null ? Math.round(cost / maxCost * 100) : 0,
  }
}

export const DECLINE_REASONS = ["Not planned", "Out of scope", "Won't fix"] as const

export function createSpecPayload(item: { id: string; title: string }): Record<string, unknown> {
  return { action: "file", kind: "spec_row", title: item.title, body: "", refs: [item.id] }
}

export function declineSignalPayload(id: string, reason: string, note?: string): Record<string, unknown> {
  const text = note?.trim() ?? ""
  return { action: "cancel", id, note: text ? `${reason}: ${text}` : reason }
}

export function signalTone(item: SignalItem): "info" | "warn" | "ok" | "neutral" {
  if (item.status === "progress") return "warn"
  if (item.status === "shipped") return "ok"
  if (item.status === "new") return "info"
  return "neutral"
}

export function decisionTone(item: DecisionItem): "warn" | "ok" | "neutral" {
  if (item.status === "needs") return "warn"
  if (item.status === "decided") return "ok"
  return "neutral"
}
