import { localTime } from "../clock.ts"
import { formatCost, formatTokenCount } from "../text.ts"
import { esc } from "./render.ts"
import {
  EMPTY, STAT_COL, countText, duration, filtersLabel, kpiHeld, kpiRate, kpiRequeued, kpiWindow, latestTitle, occupancyTitle, parallelTitle, percentText, stats7d, stats30d, statsRoleMeta, statsSpan, taskIdLabel, usageTitle,
} from "./text.ts"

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

function usageAmount(value: unknown, tokens: boolean, cost = false): string {
  if (typeof value === "number") return cost ? formatCost(value) : tokens ? formatTokenCount(value) : String(value)
  return asText(value)
}

function renderUsage(usage: unknown): string {
  if (typeof usage === "string") return `<section><h2>${esc(usageTitle)}</h2><p>${esc(usage)}</p></section>`
  if (!usage || typeof usage !== "object") return ""
  const bag = usage as { byRole?: Record<string, Record<string, unknown>>; byModel?: Record<string, Record<string, unknown>>; byProvider?: Record<string, Record<string, unknown>> }
  const groups = [["Role", bag.byRole], ["Model", bag.byModel], ["Provider", bag.byProvider]] as const
  const labels = ["Group", "Name", "Sessions", "Input", "Output", "Reasoning", "Cache read", "Total", "Cost"]
  const head = labels.map((label, index) => `<th${index > 1 ? ` class="num"` : ""}>${esc(label)}</th>`).join("")
  const rows = groups.flatMap(([group, map]) => Object.entries(map ?? {}).map(([name, row]) => {
    const cells = [row.sessions, row.input, row.output, row.reasoning, row.cacheRead, row.total, row.cost]
    const body = cells.map((value, index) => `<td class="num">${esc(usageAmount(value, index > 0 && index < 6, index === 6))}</td>`).join("")
    return `<tr><th>${esc(group)}</th><td>${esc(name)}</td>${body}</tr>`
  })).join("")
  if (!rows) return ""
  return `<section><div class="ledger-wrap"><table class="ledger"><caption>${esc(usageTitle)}</caption><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div></section>`
}

export function renderStats(view: Record<string, unknown> | undefined, since = "7d"): string {
  const rate = shownAmount(view?.tasksPerHour)
  const held = shownAmount(view?.held)
  const requeued = shownAmount(view?.requeued)
  const window = view?.window
  const span = window && typeof window === "object"
    ? statsSpan(localTime(String((window as { since?: unknown }).since), true), localTime(String((window as { until?: unknown }).until), true))
    : asText(window)
  const chip = (id: string, label: string) => `<button type="button" data-since="${id}" aria-pressed="${since === id ? "true" : "false"}">${esc(label)}</button>`
  const filters = `<div class="filters" role="group" aria-label="${esc(filtersLabel)}">${chip("7d", stats7d)}${chip("30d", stats30d)}</div>`
  const tiles = `<div class="kpi-grid">${kpiTile(kpiRate, rate)}${kpiTile(kpiHeld, held)}${kpiTile(kpiRequeued, requeued)}${kpiTile(kpiWindow, span || "—")}</div>`
  const parallel = view?.parallelism
  let parallelBody = ""
  if (typeof parallel === "string") parallelBody = `<p>${esc(parallel)}</p>`
  else if (parallel && typeof parallel === "object") {
    parallelBody = Object.entries(parallel as Record<string, unknown>).map(([role, value]) => {
      if (typeof value === "string") return `<p class="stat-line"><span>${esc(role)}</span> <span class="num">${esc(value)}</span></p>`
      const row = value && typeof value === "object" ? value as { max?: unknown; average?: unknown } : {}
      const avg = Number(row.average) || 0
      const max = Number(row.max) || 1
      const accent = role === "builder" ? " is-builder" : ""
      return `<div class="hbar${accent}"><span>${esc(role)}</span><progress max="${max}" value="${avg}"></progress><span class="num">${esc(shownAmount(row.average))}</span></div>`
    }).join("")
  }
  const roles = view?.roles
  let roleBody = ""
  if (typeof roles === "string") roleBody = `<p>${esc(roles)}</p>`
  else if (roles && typeof roles === "object") {
    roleBody = Object.entries(roles as Record<string, unknown>).map(([role, value]) => {
      const row = value && typeof value === "object" ? value as { sessions?: unknown; occupied?: unknown; idle?: unknown; limit?: unknown; failures?: unknown } : {}
      const occupied = row.occupied
      const meter = typeof occupied === "number"
        ? `<span class="occ-name">${esc(role)}</span><progress max="1" value="${occupied}"></progress><span class="num">${esc(percentText(occupied))}</span>`
        : `<span class="occ-name">${esc(role)}</span><span class="num">${esc(occupied)}</span>`
      const failures = row.failures && typeof row.failures === "object"
        ? Object.entries(row.failures as Record<string, unknown>).map(([key, count]) => `${key} ${shownAmount(count)}`).join(", ") || "none"
        : ""
      return `<div class="occ">${meter}</div><p class="quiet">${esc(statsRoleMeta(shownAmount(row.sessions), shownAmount(row.idle), shownAmount(row.limit), failures))}</p>`
    }).join("")
  }
  const tasks = Array.isArray(view?.tasks) ? view.tasks as Record<string, unknown>[] : []
  const newest = tasks.slice(-10).reverse()
  const head = [taskIdLabel, ...Object.values(STAT_COL)].map((label, index) => `<th${index ? ` class="num"` : ""}>${esc(label)}</th>`).join("")
  const body = newest.map((task) => {
    const values = [task.waitMs, task.buildMs, task.reviewWaitMs, task.reviewMs, task.totalMs, task.humanMs]
    const cells = values.map((value) => `<td class="num">${typeof value === "number" || typeof value === "string" ? esc(duration(value)) : ""}</td>`).join("")
    return `<tr><th>${esc(task.id)}</th>${cells}</tr>`
  }).join("")
  const table = newest.length
    ? `<div class="ledger-wrap sr"><table class="ledger"><caption>${esc(latestTitle)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`
    : `<p class="empty">${esc(EMPTY.stats)}</p>`
  return `${filters}${tiles}<section><h2>${esc(parallelTitle)}</h2>${parallelBody}</section><section><h2>${esc(occupancyTitle)}</h2>${roleBody}</section><section>${table}</section>${renderUsage(view?.usage)}`
}
