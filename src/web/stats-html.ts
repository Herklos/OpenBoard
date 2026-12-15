import { localTime } from "../clock.ts"
import { formatCost, formatTokenCount } from "../text.ts"
function esc(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}
import {
  countText, duration, filtersLabel, kpiCards, kpiCycle, kpiSpend, kpiTokens, maxParallelLabel, occupancyTitle, stats7d, stats30d, statsDetails, statsEmptyCharts, statsSpan, throughputTitle, timeHeld, timeMerge, timeTitle, timeWorking, timeYou, usageByModel,
} from "./text.ts"

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function asText(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return JSON.stringify(value)
}

function shownAmount(value: unknown): string {
  return typeof value === "number" ? countText(value) : asText(value)
}

function kpiTile(label: string, value: string): string {
  return `<div class="kpi"><span class="quiet">${esc(label)}</span><span class="kpi-value">${esc(value)}</span></div>`
}

function median(values: number[]): number | undefined {
  if (!values.length) return
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function caption(since: number, until: number): string {
  const a = new Date(since)
  const b = new Date(until)
  return `${MONTHS[a.getMonth()]} ${a.getDate()} to ${MONTHS[b.getMonth()]} ${b.getDate()}`
}

function dayLabel(sinceMs: number, index: number): string {
  const d = new Date(sinceMs)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + index)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`
}

function hourLabel(untilMs: number, index: number): string {
  const d = new Date(untilMs - (23 - index) * 3_600_000)
  return `${String(d.getHours()).padStart(2, "0")}:00`
}

type ModelRow = { name: string; provider: string; tokens: string; cost: string; costN: number; share: number }

function modelRows(usage: unknown): { rows: ModelRow[]; tokens: string; spend: string } {
  if (!usage || typeof usage !== "object") return { rows: [], tokens: "n/a", spend: "n/a" }
  const byModel = (usage as { byModel?: Record<string, Record<string, unknown>> }).byModel ?? {}
  const entries = Object.entries(byModel)
  let tokenSum = 0
  let tokenKnown = entries.length > 0
  let costSum = 0
  let costKnown = entries.length > 0
  const raw = entries.map(([name, row]) => {
    if (typeof row.total === "number") tokenSum += row.total
    else tokenKnown = false
    if (typeof row.cost === "number") costSum += row.cost
    else costKnown = false
    const slash = name.indexOf("/")
    const provider = slash > 0 ? name.slice(0, slash) : name
    return { name, provider, total: row.total, cost: row.cost }
  })
  const max = Math.max(0, ...raw.map((row) => typeof row.cost === "number" ? row.cost : 0))
  const rows = raw.map((row) => ({
    name: row.name,
    provider: row.provider,
    tokens: typeof row.total === "number" ? formatTokenCount(row.total) : asText(row.total),
    cost: typeof row.cost === "number" ? formatCost(row.cost) : asText(row.cost),
    costN: typeof row.cost === "number" ? row.cost : -1,
    share: max > 0 && typeof row.cost === "number" ? Math.round(row.cost / max * 100) : 0,
  })).sort((a, b) => b.costN - a.costN || (a.name < b.name ? -1 : 1))
  return {
    rows,
    tokens: tokenKnown ? formatTokenCount(tokenSum) : "n/a",
    spend: costKnown ? formatCost(costSum) : "n/a",
  }
}

export function renderStats(view: Record<string, unknown> | undefined, since = "7d"): string {
  const tasks = Array.isArray(view?.tasks) ? view.tasks as Record<string, unknown>[] : []
  const window = view?.window
  const span = window && typeof window === "object"
    ? { since: Date.parse(String((window as { since?: unknown }).since)), until: Date.parse(String((window as { until?: unknown }).until)) }
    : undefined
  const full = span && Number.isFinite(span.since) && Number.isFinite(span.until)
    ? statsSpan(localTime(new Date(span.since).toISOString(), true), localTime(new Date(span.until).toISOString(), true))
    : asText(window)
  const short = span && Number.isFinite(span.since) && Number.isFinite(span.until) ? caption(span.since, span.until) : full || "—"
  const chip = (id: string, label: string) => `<button type="button" data-since="${id}" aria-pressed="${since === id ? "true" : "false"}">${esc(label)}</button>`
  const head = `<div class="stats-head"><div class="filters" role="group" aria-label="${esc(filtersLabel)}">${chip("7d", stats7d)}${chip("30d", stats30d)}</div><p class="stats-caption quiet" title="${esc(full)}">${esc(short)}</p></div><details class="stats-details"><summary>${esc(statsDetails)}</summary><p>${esc(full)}</p></details>`
  const cycleValues = tasks.map((task) => task.totalMs).filter((value): value is number => typeof value === "number")
  const cycle = median(cycleValues)
  const models = modelRows(view?.usage)
  const chart = view?.chart && typeof view.chart === "object" ? view.chart as { days?: unknown; timeMs?: unknown; occupancy?: unknown; maxParallel?: unknown } : {}
  const days = Array.isArray(chart.days) ? chart.days.map((value) => Number(value) || 0) : []
  const cardsDone = days.length ? days.reduce((sum, count) => sum + count, 0) : tasks.length
  const tiles = `<div class="kpi-grid">${kpiTile(kpiCards, String(cardsDone))}${kpiTile(kpiCycle, cycle === undefined ? "n/a" : duration(cycle))}${kpiTile(kpiTokens, models.tokens)}${kpiTile(kpiSpend, models.spend)}</div>`
  if (tasks.length < 3) return `${head}${tiles}<p class="empty">${esc(statsEmptyCharts)}</p>`
  const peak = Math.max(1, ...days)
  const sinceMs = span?.since ?? Date.now()
  const bars = days.map((count, index) => {
    const label = Number.isFinite(sinceMs) ? dayLabel(sinceMs, index) : String(index + 1)
    return `<div class="daybar"><span class="sr">${esc(label)}: ${count}</span><span style="height:${Math.max(4, Math.round(count / peak * 100))}%;background:var(--accent)"></span><span class="daybar-n">${count}</span></div>`
  }).join("")
  const dayRows = days.map((count, index) => `<tr><th>${esc(Number.isFinite(sinceMs) ? dayLabel(sinceMs, index) : String(index + 1))}</th><td class="num">${count}</td></tr>`).join("")
  const time = chart.timeMs && typeof chart.timeMs === "object" ? chart.timeMs as Record<string, unknown> : {}
  const parts = [
    [timeWorking, Number(time.working) || 0, "seg-work"],
    [timeYou, Number(time.you) || 0, "seg-you"],
    [timeMerge, Number(time.merge) || 0, "seg-merge"],
    [timeHeld, Number(time.held) || 0, "seg-held"],
  ] as const
  const total = parts.reduce((sum, part) => sum + part[1], 0) || 1
  const colors = ["var(--accent)", "var(--warn)", "var(--info)", "var(--ink-3)"]
  const stack = `<div class="time-stack" style="display:flex;height:16px">${parts.map(([label, value], index) => `<span class="seg${index === 0 ? " seg-work" : ""}" style="flex:${value / total};background:${colors[index]}" title="${esc(label)} ${esc(duration(value))}"></span>`).join("")}</div>`
  const timeRows = parts.map(([label, value]) => `<p><span>${esc(label)}</span><span class="num">${esc(duration(value))}</span></p>`).join("")
  const occ = Array.isArray(chart.occupancy) ? chart.occupancy.map((value) => Number(value) || 0) : []
  const occMax = Math.max(1, ...occ)
  const untilMs = span?.until ?? Date.now()
  const hourly = occ.length === 24
  const cells = occ.map((count, index) => {
    const label = hourly ? hourLabel(untilMs, index) : dayLabel(sinceMs, index)
    return `<span class="occ-cell" style="flex:1;background:var(--accent);opacity:${(0.25 + count / occMax * 0.75).toFixed(2)}"><span class="sr">${esc(label)}: ${count}</span></span>`
  }).join("")
  const occRows = occ.map((count, index) => {
    const label = hourly ? hourLabel(untilMs, index) : dayLabel(sinceMs, index)
    return `<tr><th>${esc(label)}</th><td class="num">${count}</td></tr>`
  }).join("")
  const usageBody = models.rows.map((row) => `<tr><td>${esc(row.name)}</td><td><span class="chip">${esc(row.provider)}</span></td><td class="num">${esc(row.tokens)}</td><td class="num">${esc(row.cost)}</td><td><span class="share" style="display:block;height:8px;width:${row.share}%;background:var(--accent)"></span></td></tr>`).join("")
  const usage = usageBody
    ? `<table class="ledger"><caption>${esc(usageByModel)}</caption><thead><tr><th>Model</th><th>Provider</th><th class="num">Tokens</th><th class="num">$</th><th>Share</th></tr></thead><tbody>${usageBody}</tbody></table>`
    : ""
  const maxParallel = typeof chart.maxParallel === "number" ? chart.maxParallel : 0
  return `${head}${tiles}<div class="stats-row"><section><h2>${esc(throughputTitle)}</h2><div class="daybars">${bars}</div><table class="ledger sr"><caption>${esc(throughputTitle)}</caption><tbody>${dayRows}</tbody></table><p class="quiet">${esc(`${shownAmount(view?.requeued)} requeued, ${shownAmount(view?.held)} held`)}</p></section><section><h2>${esc(timeTitle)}</h2>${stack}<div class="time-rows">${timeRows}</div></section></div><div class="stats-row"><section>${usage}</section><section><h2>${esc(occupancyTitle)}</h2><div class="occ-strip" style="display:flex;height:28px;gap:2px">${cells}</div><table class="ledger sr"><caption>${esc(occupancyTitle)}</caption><tbody>${occRows}</tbody></table><p class="quiet">${esc(maxParallelLabel)}: ${esc(String(maxParallel))}</p></section></div>`
}
