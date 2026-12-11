import {
  ACTION_TEXT, AGENT_LOOK, COLUMN_LABEL, EMPTY, KIND_KEYS, KIND_LABEL, NAV_MAIN, NAV_MORE, SCREEN_LABEL, ago, allLabel, backLabel,
  blockersTitle, copyLabel, doneStep, filtersLabel, formatUtc, historyTitle, kindLabel, listCut, modelLabel,
  moreLabel, noDetail, progressLabel, remedyLead, remedyTitle, replyLead, replyTitle, replyWriteLead, screensLabel, showMore,
  todoStep, unknownDate, unknownWhen, waitingChip, STATE_TEXT,
} from "./text.ts"

const MAX = 240
const TITLE_MAX = 2000
const PROSE_MAX = 2000
const SHOW = 50
const ANSI = /\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g

export const SCREENS = ["needs", "board", "agents", "failures", "roadmap", "release", "activity"] as const

export { KIND_KEYS, STATE_TEXT, kindLabel, ago }

export function esc(value: unknown): string {
  return escapeText(value, MAX, false)
}

function escapeProse(value: unknown): string {
  return escapeText(value, PROSE_MAX, true)
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return JSON.stringify(value)
}

function neutralize(raw: string, prose: boolean): string {
  const text = prose ? raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n") : raw
  const marked = text.replace(ANSI, "\uFFFD")
  return prose ? marked.replace(/[\u0000-\u0009\u000B-\u001F\u007F\u0080-\u009F]/g, "\uFFFD") : marked.replace(/[\u0000-\u001F\u007F\u0080-\u009F]/g, "\uFFFD")
}

function htmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

function escapeText(value: unknown, max: number, prose: boolean): string {
  const clean = neutralize(asText(value), prose)
  const chars = [...clean]
  const shown = chars.length > max ? chars.slice(0, max - 1).join("") + "…" : clean
  return htmlEscape(shown)
}

function titleAttr(value: unknown): string {
  return escapeText(value, TITLE_MAX, false)
}

function row(label: string, value: unknown, prose = false): string {
  if (value === null || value === undefined || value === "") return ""
  return `<p${prose ? ' class="summary"' : ""}><span class="k">${esc(label)}</span> ${prose ? escapeProse(value) : esc(value)}</p>`
}

function evidenceLine(value: unknown): string {
  if (value === null || value === undefined || value === "") return ""
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 12)
    const bits = entries.map(([key, val]) => `<span class="bit">${esc(String(key).replaceAll("_", " "))} : ${esc(val)}</span>`)
    return `<p class="evidence">${bits.join(`<span class="dot"> · </span>`)}</p>`
  }
  return `<p class="evidence">${esc(value)}</p>`
}

function flag(view: { truncated?: boolean } | undefined): string {
  return view?.truncated ? `<p class="cut">${esc(listCut)}</p>` : ""
}

function empty(screen: (typeof SCREENS)[number]): string {
  const live = screen === "needs" ? `<span class="mark live">●</span> ` : ""
  return `<p class="empty">${live}${esc(EMPTY[screen])}</p>`
}

function copyBlock(command: string): string {
  if (!command) return ""
  const shown = htmlEscape(neutralize(command, false))
  return `<span class="copy"><code class="cmd">${shown}</code><button type="button" data-copy="${shown}">${esc(copyLabel)}</button></span>`
}

function commandList(item: Record<string, unknown>): string[] {
  if (Array.isArray(item.commands) && item.commands.length && item.commands.every((part) => typeof part === "string")) return item.commands
  if (typeof item.reply === "string" && item.reply !== "") return [item.reply]
  return []
}

function replyBlock(commands: string[], lead = replyLead): string {
  if (!commands.length) return ""
  return `<section class="reply"><h4>${esc(replyTitle)}</h4><p>${esc(lead)}</p>${commands.map((command) => copyBlock(command)).join("")}</section>`
}

export function renderBanner(state: string, when = ""): string {
  const entry = STATE_TEXT[state] ?? { text: esc(state), command: "" }
  const shown = esc(when || unknownWhen)
  const text = entry.text.replaceAll("{when}", shown)
  const after = entry.after ? ` ${esc(entry.after)}` : ""
  const cls = state === "journal stopped" ? "stopped" : state === "token missing" ? "missing" : state === "reconnecting" ? "reconnecting" : "live"
  const mark = cls === "live" ? "●" : cls === "reconnecting" ? "…" : cls === "stopped" ? "■" : "!"
  return `<div class="banner is-${cls}" role="status" aria-live="polite"><span class="mark">${mark}</span> <span class="banner-text">${text}</span> ${copyBlock(entry.command)}${after}</div>`
}

function pill(cls: string, mark: string, label: string): string {
  return `<span class="pill is-${esc(cls)}"><span class="mark">${esc(mark)}</span> ${esc(label)}</span>`
}

function columnMeta(id: string): { label: string; mark: string } {
  return COLUMN_LABEL[id] ?? { label: id, mark: "·" }
}

export function kindCode(kind: string, extras: readonly string[] = []): string {
  if (kind === "all") return "a"
  const known = KIND_KEYS.indexOf(kind)
  if (known >= 0) return String(known + 1)
  const at = extras.indexOf(kind)
  return at >= 0 ? `e${at}` : "1"
}

export function kindFromCode(code: string, extras: readonly string[] = []): string {
  if (code === "a") return "all"
  if (!code || code === "0") return "task"
  if (code.startsWith("e")) return extras[Number(code.slice(1))] || "task"
  const n = Number(code)
  return KIND_KEYS[n - 1] || "task"
}

function metaLine(parts: string[]): string {
  const items = parts.filter(Boolean)
  if (!items.length) return ""
  return `<p class="meta">${items.map((part) => `<span class="bit">${part}</span>`).join(`<span class="dot"> · </span>`)}</p>`
}

function openButton(id: unknown, label: unknown): string {
  return `<button type="button" class="card-open" data-id="${esc(id)}">${esc(label)}</button>`
}

function dependBits(card: Record<string, unknown>): string {
  const ids = Array.isArray(card.openDependsOn) ? card.openDependsOn.map((id) => String(id)) : []
  const fromText = typeof card.blocked === "string" ? /^waiting on (.+)$/.exec(card.blocked)?.[1]?.split(",").map((id) => id.trim()).filter(Boolean) ?? [] : []
  const all = ids.length ? ids : fromText
  return all.map((id) => `<button type="button" class="chip" data-id="${esc(id)}">${esc(waitingChip(id))}</button>`).join("")
}

function cardArticle(card: Record<string, unknown>, column: string, hidden: boolean): string {
  const spec = columnMeta(column)
  const reason = typeof card.blocked === "string" && !card.blocked.startsWith("waiting on ") ? esc(card.blocked) : ""
  const age = typeof card.ageSeconds === "number" ? esc(ago(card.ageSeconds)) : ""
  return `<article class="card is-${esc(column)}"${hidden ? " hidden" : ""}>
<p class="idline"><span class="id">${esc(card.id)}</span>${pill(column, spec.mark, spec.label)}</p>
<h3 class="title" title="${titleAttr(card.title)}">${openButton(card.id, card.title)}</h3>
${metaLine([card.role ? esc(card.role) : "", card.step ? esc(card.step) : "", dependBits(card), reason, age])}
</article>`
}

function columnHead(id: string, count: number): string {
  const spec = columnMeta(id)
  return `${esc(spec.mark)} ${esc(spec.label)} · <span class="n">${count}</span>`
}

function columnBlock(column: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }): string {
  const cards = column.cards ?? []
  const n = cards.length
  const head = columnHead(column.id, n)
  if (!n) return `<details class="col col-empty is-${esc(column.id)}"><summary>${head}</summary></details>`
  const shown = cards.map((card, index) => cardArticle(card, column.id, index >= SHOW)).join("")
  const rest = Math.max(0, n - SHOW)
  const more = rest ? `<button type="button" data-more="${rest}">${esc(showMore(rest))}</button>` : ""
  const cut = column.truncated ? `<p class="cut">${esc(listCut)}</p>` : ""
  const open = column.id === "needs_you" ? " open" : ""
  return `<details class="col is-${esc(column.id)}"${open}><summary><h2>${head}</h2></summary>${shown}${more}${cut}</details>`
}

function decisionForm(item: Record<string, unknown>): string {
  const seen = item.seen && typeof item.seen === "object" ? item.seen as { phase?: unknown; step?: unknown; pendingHash?: unknown } : undefined
  if (!seen && item.requeueable !== true) return ""
  const target = `data-target="${esc(item.id)}"`
  const attrs = seen ? `${target} data-phase="${esc(seen.phase)}" data-step="${esc(seen.step)}" data-hash="${esc(seen.pendingHash)}"` : target
  const decide = seen ? `<button type="button" data-act="approve" ${attrs}>${ACTION_TEXT.approve}</button><button type="button" data-act="reject" ${attrs}>${ACTION_TEXT.reject}</button>` : ""
  const requeue = item.requeueable === true ? `<button type="button" data-act="requeue" ${target}>${ACTION_TEXT.requeue}</button>` : ""
  return `<form data-decide><label>${ACTION_TEXT.note} <textarea data-note></textarea></label>${decide}${requeue}</form>`
}

function fileForm(): string {
  return `<form data-file><label>${ACTION_TEXT.kind} <select name="kind"><option value="spec_row">${KIND_LABEL.spec_row}</option><option value="task">${KIND_LABEL.task}</option></select></label><label>${ACTION_TEXT.title} <input name="title" required maxlength="240"></label><label>${ACTION_TEXT.body} <textarea name="body" maxlength="4000"></textarea></label><button type="submit">${ACTION_TEXT.file}</button></form>`
}

export function renderNeeds(view: { items?: Record<string, unknown>[]; truncated?: boolean } | undefined, write = false): string {
  const items = view?.items ?? []
  if (!items.length) return `${empty("needs")}${flag(view)}`
  const cards = [...items].sort((a, b) => Number(b.ageSeconds ?? 0) - Number(a.ageSeconds ?? 0)).map((item) => `<article class="card is-needs_you">
<p class="idline"><span class="id">${esc(item.id)}</span>${pill("needs_you", COLUMN_LABEL.needs_you!.mark, COLUMN_LABEL.needs_you!.label)}</p>
<h3 class="title" title="${titleAttr(item.title)}">${openButton(item.id, item.title)}</h3>
${metaLine([item.kind ? esc(kindLabel(String(item.kind))) : "", typeof item.ageSeconds === "number" ? esc(ago(item.ageSeconds)) : ""])}
${item.summary ? `<p class="summary">${escapeProse(item.summary)}</p>` : ""}
${evidenceLine(item.evidence)}
${write && (item.seen || item.requeueable === true) ? `${replyBlock(commandList(item), replyWriteLead)}${decisionForm(item)}` : replyBlock(commandList(item))}
</article>`).join("")
  return cards + flag(view)
}

export function mergeBoardColumns(views: { columns?: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }[]; truncated?: boolean }[]): { kind: string; columns: { id: string; cards: Record<string, unknown>[]; truncated: boolean }[]; truncated: boolean } {
  const order: string[] = []
  const byId = new Map<string, { id: string; cards: Record<string, unknown>[]; truncated: boolean }>()
  let truncated = false
  for (const view of views) {
    if (view.truncated) truncated = true
    for (const column of view.columns ?? []) {
      let slot = byId.get(column.id)
      if (!slot) {
        slot = { id: column.id, cards: [], truncated: false }
        byId.set(column.id, slot)
        order.push(column.id)
      }
      if (column.cards?.length) slot.cards = slot.cards.concat(column.cards)
      if (column.truncated) slot.truncated = true
    }
  }
  return { kind: "all", truncated, columns: order.map((id) => byId.get(id)!) }
}

export function renderBoard(view: { kind?: string; counts?: Record<string, number>; columns?: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }[]; truncated?: boolean } | undefined): string {
  const counts = view?.counts ?? {}
  const active = view?.kind || "task"
  const extras = Object.keys(counts).filter((key) => !KIND_KEYS.includes(key))
  const keys = [...KIND_KEYS, ...extras]
  const buttons: string[] = []
  for (const key of keys) {
    const n = counts[key] ?? (key === active ? (view?.columns ?? []).reduce((sum, column) => sum + (column.cards?.length ?? 0), 0) : 0)
    if (n === 0 && key !== active) continue
    if (!view?.counts && key !== active) continue
    buttons.push(`<button type="button" data-kind="${kindCode(key, extras)}" aria-pressed="${key === active ? "true" : "false"}">${esc(kindLabel(key))} <span class="n">${n}</span></button>`)
  }
  if (view?.counts) {
    const sum = Object.values(counts).reduce((total, n) => total + (Number(n) || 0), 0)
    buttons.unshift(`<button type="button" data-kind="${kindCode("all", extras)}" aria-pressed="${active === "all" ? "true" : "false"}">${esc(allLabel)} <span class="n">${sum}</span></button>`)
  } else {
    const n = (view?.columns ?? []).reduce((sum, column) => sum + (column.cards?.length ?? 0), 0)
    buttons.length = 0
    buttons.push(`<button type="button" data-kind="${kindCode(active, extras)}" aria-pressed="true">${esc(kindLabel(active))} <span class="n">${n}</span></button>`)
  }
  const columns = view?.columns ?? Object.keys(COLUMN_LABEL).map((id) => ({ id, cards: [] }))
  const ordered = [...columns]
  const needs = ordered.find((column) => column.id === "needs_you")
  if (needs && (needs.cards?.length ?? 0) > 0) {
    ordered.splice(ordered.indexOf(needs), 1)
    ordered.unshift(needs)
  }
  const filled = ordered.filter((column) => (column.cards?.length ?? 0) > 0).map(columnBlock).join("")
  const blank = ordered.filter((column) => (column.cards?.length ?? 0) === 0).map(columnBlock).join("")
  const body = filled || blank ? `<div class="cols">${filled}</div><div class="rest">${blank}</div>` : empty("board")
  return `<div class="filters" role="group" aria-label="${esc(filtersLabel)}">${buttons.join("")}</div>${body}${flag(view)}`
}

function agentClass(kind: string): string {
  if (kind === "running" || kind === "waiting" || kind === "suspended") return kind
  return "off"
}

function runnerControls(roles: Record<string, unknown>[]): string {
  const stop = `<button type="button" data-act="runner_stop">${ACTION_TEXT.stop}</button>`
  const each = roles.map((role) => {
    const name = esc(role.role)
    return `<button type="button" data-act="start" data-role="${name}">${ACTION_TEXT.start} ${name}</button><button type="button" data-act="runner_resume" data-role="${name}">${ACTION_TEXT.resume} ${name}</button>`
  }).join("")
  return `<div class="runner">${stop}${each}</div>`
}

export function renderAgents(view: { roles?: Record<string, unknown>[]; truncated?: boolean } | undefined, now = 0, write = false): string {
  const roles = view?.roles ?? []
  const controls = write ? runnerControls(roles) : ""
  if (!roles.length) return `${controls}${empty("agents")}${flag(view)}`
  return controls + roles.map((role) => {
    const state = role.state && typeof role.state === "object" ? role.state as { kind?: string; detail?: string } : { kind: "off", detail: "" }
    const why = String(state.detail || noDetail).replace(/\s*Fix:\s*undefined\s*$/, "")
    const cls = agentClass(String(state.kind ?? "off"))
    const look = AGENT_LOOK[cls] ?? AGENT_LOOK.off!
    const exit = role.lastExit && typeof role.lastExit === "object" ? role.lastExit as { ts?: string; outcome?: string } : undefined
    const parsed = exit?.ts ? Date.parse(exit.ts) : NaN
    const when = Number.isFinite(parsed) ? esc(ago((now - parsed) / 1000)) : ""
    const title = Number.isFinite(parsed) ? formatUtc(parsed) : ""
    return `<article class="card is-agent is-${look.cls}"><h2>${esc(role.role)}</h2>${pill(look.cls, look.mark, look.label)}<p>${esc(why)}</p>${row(modelLabel, role.model)}${when ? `<p class="meta"><time title="${esc(title)}">${when}</time></p>` : ""}</article>`
  }).join("") + flag(view)
}

export function renderFailures(view: { events?: Record<string, unknown>[]; records?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const events = view?.events ?? []
  const records = view?.records ?? []
  if (!events.length && !records.length) return `${empty("failures")}${flag(view)}`
  const drawn = [...events].sort((a, b) => String(b.ts ?? "").localeCompare(String(a.ts ?? ""))).map((event) => `<article class="card is-failed">
<h3 class="title" title="${titleAttr(event.message)}">${openButton(event.record, event.message || event.causeKind)}</h3>
<p>${esc(event.role)} · ${esc(event.causeKind)}</p>
<section class="reply"><h4>${esc(remedyTitle)}</h4><p>${esc(remedyLead)} ${copyBlock("openboard status")}</p></section>
</article>`).join("")
  const cards = records.map((record) => `<article class="card is-failed"><p class="idline"><span class="id">${esc(record.id)}</span>${pill("failed", COLUMN_LABEL.failed!.mark, COLUMN_LABEL.failed!.label)}</p><h3 class="title" title="${titleAttr(record.title)}">${openButton(record.id, record.title)}</h3><p>${esc(record.reason)}</p><section class="reply"><h4>${esc(remedyTitle)}</h4><p>${copyBlock("openboard status")}</p></section></article>`).join("")
  return drawn + cards + flag(view)
}

function bar(done: number, total: number): string {
  const label = progressLabel(done, total)
  const filled = total > 0 ? Math.round((done / total) * 10) : 0
  const bits = Array.from({ length: 10 }, (_, i) => `<span class="bit${i < filled ? " on" : ""}"></span>`).join("")
  return `<div class="bar" role="img" aria-label="${esc(label)}">${bits}</div><p class="alt">${esc(label)}</p>`
}

function countsOf(node: Record<string, unknown>): { done: number; total: number } {
  const counts = node.counts && typeof node.counts === "object" ? node.counts as Record<string, unknown> : {}
  const done = Number(counts.done) || 0
  const total = Object.values(counts).reduce<number>((sum, n) => sum + (Number(n) || 0), 0)
  return { done, total }
}

export function renderRoadmap(view: { nodes?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const nodes = view?.nodes ?? []
  if (!nodes.length) return `${empty("roadmap")}${flag(view)}`
  const walk = (node: Record<string, unknown>, phase: boolean): string => {
    const { done, total } = countsOf(node)
    const children = Array.isArray(node.children) ? node.children as Record<string, unknown>[] : []
    const inner = children.map((child) => walk(child, false)).join("")
    if (!phase) return `<li><button type="button" class="chip" data-id="${esc(node.id)}">${esc(node.id)}</button> <span class="title" title="${titleAttr(node.title)}">${esc(node.title)}</span>${inner ? `<ul>${inner}</ul>` : ""}</li>`
    return `<section class="phase"><h2><span class="title" title="${titleAttr(node.title)}">${esc(node.title)}</span></h2>${bar(done, total)}${inner ? `<ul class="epics">${inner}</ul>` : ""}</section>`
  }
  return nodes.map((node) => walk(node, true)).join("") + flag(view)
}

export function renderRelease(view: { releases?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const items = view?.releases ?? []
  if (!items.length) return `${empty("release")}${flag(view)}`
  return items.map((item) => {
    const blockers = Array.isArray(item.blockers) ? item.blockers as Record<string, unknown>[] : []
    const list = Array.isArray(item.checklist) ? item.checklist as Record<string, unknown>[] : []
    const ships = Array.isArray(item.ships) ? item.ships as Record<string, unknown>[] : []
    const blocked = blockers.map((b) => `<li><button type="button" class="chip" data-id="${esc(b.id)}">${esc(b.id)}</button> ${esc(b.why)}</li>`).join("")
    const checks = list.map((step) => {
      const done = step.state === "done"
      return `<li><span class="mark">${done ? "✓" : "○"}</span> ${esc(done ? doneStep : todoStep)} : ${esc(step.step)}</li>`
    }).join("")
    const content = ships.map((ship) => `<li>${esc(ship.id)} ${esc(ship.title)}</li>`).join("")
    return `<article class="card"><p class="idline"><span class="id">${esc(item.id)}</span></p><h3 class="title" title="${titleAttr(item.title)}">${openButton(item.id, item.title)}</h3>${blocked ? `<section><h4>${esc(blockersTitle)}</h4><ul>${blocked}</ul></section>` : ""}<ul class="checks">${checks}</ul>${content ? `<ul>${content}</ul>` : ""}</article>`
  }).join("") + flag(view)
}

function dayOf(ts: string): string {
  const parsed = Date.parse(ts)
  if (!Number.isFinite(parsed)) return unknownDate
  return new Date(parsed).toISOString().slice(0, 10)
}

export function renderActivity(view: { events?: Record<string, unknown>[]; truncated?: boolean } | undefined, now = 0): string {
  const events = view?.events ?? []
  if (!events.length) return `${empty("activity")}${flag(view)}`
  const groups = new Map<string, Record<string, unknown>[]>()
  for (const event of events) {
    const day = dayOf(String(event.ts ?? ""))
    const list = groups.get(day) ?? []
    list.push(event)
    groups.set(day, list)
  }
  const body = [...groups].map(([day, list]) => `<section><h2>${esc(day)}</h2>${list.map((event) => {
    const ts = String(event.ts ?? "")
    const parsed = Date.parse(ts)
    const when = Number.isFinite(parsed) ? esc(ago((now - parsed) / 1000)) : esc(ts)
    const title = Number.isFinite(parsed) ? formatUtc(parsed) : ""
    return `<article class="card" data-event="${esc(`${ts}|${event.verb}|${event.record}`)}"><time title="${esc(title)}">${when}</time><p class="title">${openButton(event.record, `${event.actor} · ${event.verb}`)}</p><p>${esc(event.detail)}</p></article>`
  }).join("")}</section>`).join("")
  return body + flag(view)
}

export function renderRecord(record: Record<string, unknown> | undefined): string {
  if (!record) return `<article class="panel">${empty("needs")}</article>`
  const history = Array.isArray(record.history) ? record.history as Record<string, unknown>[] : []
  const lines = history.map((entry) => {
    const ts = String(entry.ts ?? "")
    const parsed = Date.parse(ts)
    const shown = Number.isFinite(parsed) ? formatUtc(parsed) : esc(ts)
    const title = Number.isFinite(parsed) ? formatUtc(parsed) : ""
    return `<li><time title="${esc(title)}">${shown}</time> ${esc(entry.event)} ${esc(entry.reason ?? "")}</li>`
  }).join("")
  return `<article class="panel card"><button type="button" data-back>${esc(backLabel)}</button><p class="idline">${esc(record.id)}</p><h2 class="title" title="${titleAttr(record.title)}">${esc(record.title)}</h2>${row("kind", record.kind)}${row("status", record.status)}${row("phase", record.phase)}${row("step", record.step)}${row("reason", record.reason)}${row("pending", record.pending, true)}<section><h2>${esc(historyTitle)}</h2><ol>${lines}</ol></section>${replyBlock(commandList(record))}${record.truncated ? `<p class="cut">${esc(listCut)}</p>` : ""}</article>`
}

const RENDER: Partial<Record<(typeof SCREENS)[number], (view: never) => string>> = {
  needs: renderNeeds,
  board: renderBoard,
  failures: renderFailures,
  roadmap: renderRoadmap,
  release: renderRelease,
}

function navButton(name: (typeof SCREENS)[number], current: string, needsCount: number): string {
  const badge = name === "needs" && needsCount > 0 ? ` <span class="badge">${needsCount}</span>` : ""
  return `<button type="button" data-screen="${name}"${name === current ? ` aria-current="page"` : ""}>${SCREEN_LABEL[name]}${badge}</button>`
}

export function renderNav(current: string, needsCount = 0): string {
  const main = NAV_MAIN.map((name) => navButton(name, current, needsCount)).join("")
  const moreActive = (NAV_MORE as readonly string[]).includes(current)
  const more = NAV_MORE.map((name) => navButton(name, current, needsCount)).join("")
  const sheet = `<details class="more"><summary${moreActive ? ` aria-current="page"` : ""}>${esc(moreLabel)}</summary><div class="more-panel">${more}</div></details>`
  return `<nav aria-label="${esc(screensLabel)}">${main}${sheet}</nav>`
}

export function renderApp(model: { views?: Record<string, unknown>; journal?: string }, screen: string, now = 0, write = false): string {
  const name = SCREENS.includes(screen as (typeof SCREENS)[number]) ? screen as (typeof SCREENS)[number] : "needs"
  const needs = model.views?.needs as { items?: unknown[] } | undefined
  const count = Array.isArray(needs?.items) ? needs.items.length : 0
  const view = model.views?.[name] as never
  const body = name === "agents" ? renderAgents(view, now, write) : name === "activity" ? renderActivity(view, now) : name === "needs" ? renderNeeds(view, write) : RENDER[name]!(view)
  const file = write && name === "needs" ? fileForm() : ""
  return `${renderNav(name, count)}<div class="screen"><h1>${SCREEN_LABEL[name]}</h1>${file}${body}</div>`
}
