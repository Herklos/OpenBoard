const MAX = 240
const COLUMNS: { id: string; label: string }[] = [
  { id: "queued", label: "Queued" },
  { id: "in_progress", label: "In progress" },
  { id: "in_review", label: "In review" },
  { id: "needs_you", label: "Needs you" },
  { id: "done", label: "Done" },
  { id: "held", label: "Held" },
  { id: "failed", label: "Failed" },
]
export const SCREENS = ["needs", "board", "agents", "failures", "roadmap", "release", "activity"] as const
const SCREEN_LABELS: Record<(typeof SCREENS)[number], string> = {
  needs: "Needs me",
  board: "Board",
  agents: "Agents",
  failures: "Failures",
  roadmap: "Roadmap",
  release: "Release",
  activity: "Activity",
}

export function esc(value: unknown): string {
  const raw = value === null || value === undefined ? "" : typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value)
  const clean = raw.replace(/[\u0000-\u001F\u007F]/g, "\uFFFD")
  const chars = [...clean]
  const shown = chars.length > MAX ? chars.slice(0, MAX - 1).join("") + "…" : clean
  return shown.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

function row(label: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return ""
  return `<p><span class="k">${esc(label)}</span> ${esc(value)}</p>`
}

function flag(view: { truncated?: boolean } | undefined): string {
  return view?.truncated ? `<p class="cut">truncated</p>` : ""
}

export function renderNeeds(view: { items?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const items = view?.items ?? []
  if (!items.length) return `<p class="empty">(none)</p>${flag(view)}`
  return items.map((item) => `<article class="card" data-id="${esc(item.id)}">
<h3>${esc(item.id)} ${esc(item.title)}</h3>
${row("kind", item.kind)}
${row("since", item.sinceUtc)}
${row("age", item.ageSeconds === undefined ? "" : `${item.ageSeconds}s`)}
${row("decision", item.decision)}
${row("summary", item.summary)}
${row("evidence", item.evidence)}
${row("submitter", item.submitter)}
<p class="reply">Read only. Run this elsewhere: <code>${esc(item.reply)}</code></p>
</article>`).join("") + flag(view)
}

export function renderBoard(view: { kind?: string; columns?: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }[]; truncated?: boolean } | undefined): string {
  const kind = esc(view?.kind ?? "task")
  const tabs = ["task", "spec_row"].map((name) => `<button type="button" data-kind="${name}">${esc(name)}</button>`).join("")
  const columns = (view?.columns ?? COLUMNS.map((c) => ({ id: c.id, cards: [] }))).map((column) => {
    const label = COLUMNS.find((c) => c.id === column.id)?.label ?? column.id
    const cards = (column.cards ?? []).map((card) => `<button type="button" class="card" data-id="${esc(card.id)}"><strong>${esc(card.id)}</strong> ${esc(card.title)}<small>${esc(card.step)} ${esc(card.role)} ${esc(card.blocked)}</small></button>`).join("") || `<p class="empty">(none)</p>`
    const cut = column.truncated ? `<p class="cut">truncated</p>` : ""
    return `<section class="col"><h3>${esc(label)}</h3>${cards}${cut}</section>`
  }).join("")
  return `<div class="tabs">${tabs}<p>kind ${kind}</p></div><div class="cols">${columns}</div>${flag(view)}`
}

export function renderAgents(view: { roles?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const roles = view?.roles ?? []
  if (!roles.length) return `<p class="empty">(none)</p>${flag(view)}`
  return roles.map((role) => `<article class="card"><h3>${esc(role.role)}</h3>${row("class", role.class)}${row("model", role.model)}${row("state", role.state)}${row("held", role.held)}${row("last exit", role.lastExit)}</article>`).join("") + flag(view)
}

export function renderFailures(view: { events?: Record<string, unknown>[]; records?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const events = (view?.events ?? []).map((event) => `<article class="card" data-id="${esc(event.record)}">${row("when", event.ts)}${row("role", event.role)}${row("message", event.message)}</article>`).join("")
  const records = (view?.records ?? []).map((record) => `<button type="button" class="card" data-id="${esc(record.id)}">${esc(record.id)} ${esc(record.title)} ${esc(record.reason)}</button>`).join("")
  const body = `${events}${records}`
  return (body || `<p class="empty">(none)</p>`) + flag(view)
}

export function renderRoadmap(view: { nodes?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const nodes = view?.nodes ?? []
  if (!nodes.length) return `<p class="empty">(none)</p>${flag(view)}`
  const walk = (node: Record<string, unknown>): string => `<li><button type="button" data-id="${esc(node.id)}">${esc(node.id)} ${esc(node.title)}</button>${row("date", node.date)}${row("acceptance", node.acceptance)}${Array.isArray(node.children) && node.children.length ? `<ul>${node.children.map((child) => walk(child as Record<string, unknown>)).join("")}</ul>` : ""}</li>`
  return `<ul class="tree">${nodes.map(walk).join("")}</ul>${flag(view)}`
}

export function renderRelease(view: { releases?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const items = view?.releases ?? []
  if (!items.length) return `<p class="empty">(none)</p>${flag(view)}`
  return items.map((item) => `<article class="card"><button type="button" data-id="${esc(item.id)}">${esc(item.id)} ${esc(item.title)}</button>${row("status", item.status)}${row("phase", item.phase)}${row("checklist", item.checklist)}</article>`).join("") + flag(view)
}

export function renderActivity(view: { events?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const events = view?.events ?? []
  if (!events.length) return `<p class="empty">(none)</p>${flag(view)}`
  return events.map((event) => `<article class="card" data-id="${esc(event.record)}">${row("when", event.ts)}${row("actor", event.actor)}${row("verb", event.verb)}${row("detail", event.detail)}</article>`).join("") + flag(view)
}

export function renderRecord(record: Record<string, unknown> | undefined): string {
  if (!record) return `<p class="empty">(none)</p>`
  const bits = ["title", "kind", "status", "phase", "workflow", "step", "reason", "pending", "body", "tags", "cites", "links", "lease", "last", "lastVerdict", "history"].map((key) => row(key, record[key])).join("")
  return `<article class="card"><h3>${esc(record.id)}</h3>${bits}${record.truncated ? `<p class="cut">truncated</p>` : ""}<p class="reply">Read only. Decisions stay in opencode, the approval form, or the owner agent.</p></article>`
}

const RENDER: Record<(typeof SCREENS)[number], (view: never) => string> = {
  needs: renderNeeds,
  board: renderBoard,
  agents: renderAgents,
  failures: renderFailures,
  roadmap: renderRoadmap,
  release: renderRelease,
  activity: renderActivity,
}

export function renderNav(current: string): string {
  const buttons = SCREENS.map((name) => `<button type="button" data-screen="${name}"${name === current ? ` aria-current="page"` : ""}>${SCREEN_LABELS[name]}</button>`).join("")
  return `<nav>${buttons}</nav>`
}

export function renderApp(model: { views?: Record<string, unknown>; journal?: string }, screen: string): string {
  const name = SCREENS.includes(screen as (typeof SCREENS)[number]) ? screen as (typeof SCREENS)[number] : "needs"
  const view = model.views?.[name]
  const body = RENDER[name](view as never)
  return `${renderNav(name)}<div class="screen">${body}</div>`
}
