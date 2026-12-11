import {
  ACTION_TEXT, AGENT_LOOK, COLUMN_LABEL, EMPTY, KIND_KEYS, KIND_LABEL, NAV_MAIN, NAV_MORE, SCREEN_LABEL, STAT_COL, ago, actionVerb, allLabel, backLabel,
  blockersTitle, cancelLabel, clearRejectedHint, closeLabel, composerBodyHint, composerFileAnother, composerQueued, composerSpecHint, composerSubmit, composerTaskHint, composerTitle, composerTitleError, copyLabel, countText, detailsLabel, doneStep, driftBanner, duration, filtersLabel, formatUtc, historyTitle, kindLabel, latestTitle, listCut, localDayHeading, localDayKey, localDayTitle, modelLabel,
  moreCaret, moreLabel, newLabel, noDetail, noteRequired, occupancyTitle, oldestWaitingLine, parallelTitle, percentText, progressLabel, queuedCountLabel, railSummary, refusedLine, relativeFromTs, remedyLead, remedyTitle, replyLead, replyTitle, replyWriteLead, commandsLabel, commandsLead, rejectedStatusLine, resumeRole, runnerTitle, screensLabel, showMore,
  stalledNoWriter, startRole, statsParallel, statsRoleMeta, statsSpan, statsThroughput, takingLonger, taskIdLabel, todoStep, toastExpired, toastQueued, toastRefused, unknownDate, unknownWhen, unreadableLine, upCommand, waitingChip, STATE_TEXT,
} from "./text.ts"

export type OverlayItem = {
  requestId: string
  action: string
  targetId?: string
  state: "queued" | "refused" | "done" | "unreadable"
  ageMs: number
  depositedAt?: number
  seenHash8?: string
  error?: { code?: string; message?: string; next?: string }
  file?: string
}

export type InboxOverlay = {
  writer: { alive: boolean; since?: string }
  drift?: { installed: string; current: string }
  items: OverlayItem[]
}

export { relativeFromTs }

export function depositAtOf(ageMs: number, receivedAt: number): number {
  return receivedAt - ageMs
}

export function isQueuedStalled(depositAt: number, now: number, writerAlive: boolean): boolean {
  return !writerAlive || now - depositAt > 30_000
}

export function rejectNoteError(note: string, serverError?: string): string | null {
  if (serverError === "note_required" || !note.trim()) return noteRequired
  return null
}

export function rejectSubmission(note: string): { post: false; error: string } | { post: true } {
  const error = rejectNoteError(note)
  if (error) return { post: false, error }
  return { post: true }
}

export function refreshRelativeLabels(
  nodes: Iterable<{ getAttribute: (name: string) => string | null; textContent: string | null }>,
  now: number,
): { updated: number; anyUnder60s: boolean } {
  let updated = 0
  let anyUnder60s = false
  for (const node of nodes) {
    const raw = node.getAttribute("data-ts")
    if (raw === null) continue
    const label = relativeFromTs(raw, now)
    if (label === null) continue
    const ms = Number(raw)
    if (Number.isFinite(ms) && (now - ms) < 60_000) anyUnder60s = true
    if (node.textContent !== label) {
      node.textContent = label
      updated++
    }
  }
  return { updated, anyUnder60s }
}

const MAX = 240
const TITLE_MAX = 2000
const PROSE_MAX = 2000
const SHOW = 50
const ANSI = /\u001b(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g

export const SCREENS = ["needs", "board", "agents", "failures", "roadmap", "release", "activity", "stats"] as const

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
  return `<span class="copy"><code class="cmd">${shown}</code><button type="button" class="ghost" data-copy="${shown}">${esc(copyLabel)}</button></span>`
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

function commandDisclosure(id: unknown, commands: string[]): string {
  if (!commands.length) return ""
  return `<details class="reply-commands" data-need="${esc(id)}:commands"><summary>${esc(commandsLabel)}</summary><p>${esc(commandsLead)}</p>${commands.map((command) => copyBlock(command)).join("")}</details>`
}

function writeReply(item: Record<string, unknown>): string {
  return `<section class="reply"><h4>${esc(replyTitle)}</h4><p>${esc(replyWriteLead)}</p>${decisionForm(item)}${commandDisclosure(item.id, commandList(item))}</section>`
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

function ageTime(ageSeconds: number, now: number): string {
  const ts = now ? now - ageSeconds * 1000 : 0
  const label = esc(ago(ageSeconds))
  if (!ts) return label
  return `<time data-ts="${ts}" title="${esc(formatUtc(ts))}">${label}</time>`
}

function cardArticle(card: Record<string, unknown>, column: string, hidden: boolean, now = 0): string {
  const spec = columnMeta(column)
  const reason = typeof card.blocked === "string" && !card.blocked.startsWith("waiting on ") ? esc(card.blocked) : ""
  const age = typeof card.ageSeconds === "number" ? ageTime(card.ageSeconds, now) : ""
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

function columnBlock(column: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }, now = 0): string {
  const cards = column.cards ?? []
  const n = cards.length
  const head = columnHead(column.id, n)
  if (!n) return `<details class="col col-empty is-${esc(column.id)}"><summary>${head}</summary></details>`
  const shown = cards.map((card, index) => cardArticle(card, column.id, index >= SHOW, now)).join("")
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
  const noteId = `note-error-${esc(item.id)}`
  const decide = seen ? `<button type="button" class="primary" data-act="approve" ${attrs}>${ACTION_TEXT.approve}</button><button type="button" class="ghost" data-act="reject" ${attrs}>${ACTION_TEXT.reject}</button>` : ""
  const requeue = item.requeueable === true ? `<button type="button" class="ghost" data-act="requeue" ${target}>${ACTION_TEXT.requeue}</button>` : ""
  return `<form data-decide><label>${ACTION_TEXT.note} <textarea data-note data-draft="note:${esc(item.id)}" rows="3" aria-describedby="${noteId}"></textarea></label><p class="field-error" id="${noteId}" data-note-error hidden></p><div class="actions">${decide}${requeue}</div></form>`
}

function queuedRow(item: OverlayItem, id: string, writerAlive: boolean, now: number): string {
  const verb = actionVerb(item.action)
  const depositAt = item.depositedAt ?? (now - item.ageMs)
  const clock = item.depositedAt != null ? item.depositedAt + item.ageMs : now
  const started = item.depositedAt ?? (now ? depositAt : 0)
  const ageLabel = ago(item.ageMs / 1000)
  const age = started
    ? `<time data-ts="${started}" title="${esc(formatUtc(started))}">${esc(ageLabel)}</time>`
    : esc(ageLabel)
  const stalled = isQueuedStalled(depositAt, clock, writerAlive)
  let extra = ""
  if (!writerAlive) {
    extra = `<p class="queued-hint">${esc(stalledNoWriter(verb, String(id)))}</p>${copyBlock(upCommand)}`
  } else if (stalled) {
    extra = `<p class="queued-hint">${esc(takingLonger)}</p>${copyBlock(upCommand)}`
  }
  const line = `<span class="spinner" aria-hidden="true"></span><span>${esc(`${verb} queued · `)}${age}</span><button type="button" class="ghost" data-cancel="${esc(item.requestId)}">${esc(cancelLabel)}</button>`
  return `<div class="queued-status${stalled ? " is-stalled-row" : ""}">${line}${extra}</div>`
}

function refusedBanner(reason: string, id: unknown): string {
  return `<div class="refused" role="alert"><p>${esc(refusedLine(reason))}</p><button type="button" class="ghost" data-refused-dismiss="${esc(id)}">${esc(closeLabel)}</button></div>`
}

export function renderNewButton(write = false): string {
  if (!write) return ""
  return `<button type="button" class="primary" data-compose-open>${esc(newLabel)}</button>`
}

export function renderComposer(): string {
  return `<dialog id="composer" class="composer" aria-labelledby="composer-title"><form data-file method="dialog" class="composer-card" novalidate><div class="composer-head"><h2 id="composer-title">${esc(composerTitle)}</h2><button type="button" class="ghost" data-compose-close aria-label="${esc(closeLabel)}">${esc(closeLabel)}</button></div><div class="composer-body"><fieldset class="segment"><legend class="sr">${esc(ACTION_TEXT.kind)}</legend><label class="segment-item"><input type="radio" name="kind" value="spec_row" data-draft="file:kind" checked> Spec</label><label class="segment-item"><input type="radio" name="kind" value="task" data-draft="file:kind"> Task</label></fieldset><p class="composer-hint" data-compose-hint="spec_row">${esc(composerSpecHint)}</p><p class="composer-hint" data-compose-hint="task" hidden>${esc(composerTaskHint)}</p><label class="field">${esc(ACTION_TEXT.title)} <input name="title" data-draft="file:title" required maxlength="240" aria-describedby="title-count title-error"><span class="count" id="title-count" data-count="title">0/240</span></label><p class="field-error" id="title-error" data-compose-title-error hidden>${esc(composerTitleError)}</p><label class="field">${esc(ACTION_TEXT.body)} <textarea name="body" data-draft="file:body" rows="6" maxlength="4000" aria-describedby="body-count body-hint"></textarea><span class="count" id="body-count" data-count="body">0/4000</span></label><p class="composer-hint" id="body-hint">${esc(composerBodyHint)}</p><p class="field-error" data-compose-error hidden></p></div><div class="composer-success" data-compose-success hidden><p>${esc(composerQueued)}</p><p data-compose-queued-line></p><p class="quiet" data-compose-queued-name></p><div class="actions"><button type="button" class="primary" data-compose-open-id hidden></button><button type="button" class="ghost" data-compose-another>${esc(composerFileAnother)}</button><button type="button" class="ghost" data-compose-close>${esc(closeLabel)}</button></div></div><div class="composer-actions" data-compose-actions><button type="submit" class="primary" data-compose-submit>${esc(composerSubmit)}</button></div></form></dialog>`
}

export function needsCounts(items: Record<string, unknown>[], overlay?: InboxOverlay | null): { active: number; queued: number; oldestAgeSeconds?: number } {
  const queuedIds = new Set(
    (overlay?.items ?? [])
      .filter((row) => row.state === "queued" && row.targetId)
      .map((row) => row.targetId!),
  )
  let active = 0
  let oldestAgeSeconds: number | undefined
  for (const item of items) {
    const id = String(item.id ?? "")
    if (queuedIds.has(id)) continue
    active++
    const age = typeof item.ageSeconds === "number" ? item.ageSeconds : undefined
    if (age !== undefined && (oldestAgeSeconds === undefined || age > oldestAgeSeconds)) oldestAgeSeconds = age
  }
  return { active, queued: queuedIds.size, ...(oldestAgeSeconds !== undefined ? { oldestAgeSeconds } : {}) }
}

export function renderNeeds(
  view: { items?: Record<string, unknown>[]; truncated?: boolean } | undefined,
  write = false,
  overlay?: InboxOverlay | null,
  now = 0,
  refused: Record<string, string> = {},
  dismissedRefused: ReadonlySet<string> = new Set(),
): string {
  const items = view?.items ?? []
  const unreadable = (overlay?.items ?? []).filter((row) => row.state === "unreadable" && row.file)
  const notices = unreadable.map((row) => `<p class="notice">${esc(unreadableLine(String(row.file)))}</p>`).join("")
  const drift = overlay?.drift
    ? `<p class="notice warn">${esc(driftBanner(overlay.drift.installed, overlay.drift.current))}</p>`
    : ""
  const refusedItems = (overlay?.items ?? []).filter((row) => row.state === "refused")
  const rejected = refusedItems.length
    ? `<p class="notice">${esc(rejectedStatusLine(refusedItems.length, refusedItems[refusedItems.length - 1]?.error?.message ?? ""))} ${copyBlock(clearRejectedHint)}</p>`
    : ""
  if (!items.length) return `${drift}${rejected}${notices}${empty("needs")}${flag(view)}`
  const byTarget = new Map<string, OverlayItem>()
  for (const row of overlay?.items ?? []) {
    if (row.state === "refused" && dismissedRefused.has(row.requestId)) continue
    if (!row.targetId || (row.state !== "queued" && row.state !== "refused")) continue
    const prev = byTarget.get(row.targetId)
    if (!prev) { byTarget.set(row.targetId, row); continue }
    if (row.state === "queued") { byTarget.set(row.targetId, row); continue }
    if (prev.state === "queued") continue
    if (row.ageMs < prev.ageMs) byTarget.set(row.targetId, row)
  }
  const writerAlive = overlay?.writer.alive !== false
  const cards = [...items].sort((a, b) => Number(b.ageSeconds ?? 0) - Number(a.ageSeconds ?? 0)).map((item) => {
    const id = String(item.id ?? "")
    const queued = byTarget.get(id)?.state === "queued" ? byTarget.get(id)! : undefined
    const overlayRefused = byTarget.get(id)?.state === "refused" ? byTarget.get(id)! : undefined
    const localReason = refused[id]
    const reason = localReason
      ?? (overlayRefused?.error?.message ? String(overlayRefused.error.message) : "")
    const depositAt = queued ? (queued.depositedAt ?? (now - queued.ageMs)) : 0
    const clock = queued?.depositedAt != null ? queued.depositedAt + queued.ageMs : now
    const stalled = Boolean(queued && isQueuedStalled(depositAt, clock, writerAlive))
    const classes = ["card", "is-needs_you", queued ? "is-queued" : "", stalled ? "is-stalled" : ""].filter(Boolean).join(" ")
    const age = typeof item.ageSeconds === "number" ? ageTime(item.ageSeconds, now) : ""
    const reply = queued
      ? queuedRow(queued, id, writerAlive, now)
      : write && (item.seen || item.requeueable === true) ? writeReply(item) : replyBlock(commandList(item))
    const banner = !queued && reason ? refusedBanner(reason, id) : ""
    return `<article class="${classes}">
${banner}
<p class="idline"><span class="id">${esc(item.id)}</span>${pill("needs_you", COLUMN_LABEL.needs_you!.mark, COLUMN_LABEL.needs_you!.label)}</p>
<h3 class="title" title="${titleAttr(item.title)}">${openButton(item.id, item.title)}</h3>
${metaLine([item.kind ? esc(kindLabel(String(item.kind))) : "", age])}
${item.summary ? `<p class="summary">${escapeProse(item.summary)}</p>` : ""}
<details class="need-detail" data-need="${esc(item.id)}" open><summary>${esc(detailsLabel)}</summary>
${evidenceLine(item.evidence)}
${reply}
</details>
</article>`
  }).join("")
  return drift + rejected + notices + cards + flag(view)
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

export function renderBoard(view: { kind?: string; counts?: Record<string, number>; columns?: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }[]; truncated?: boolean } | undefined, now = 0): string {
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
  const filled = ordered.filter((column) => (column.cards?.length ?? 0) > 0).map((column) => columnBlock(column, now)).join("")
  const blank = ordered.filter((column) => (column.cards?.length ?? 0) === 0).map((column) => columnBlock(column, now)).join("")
  const body = filled || blank ? `<div class="cols">${filled}</div><div class="rest">${blank}</div>` : empty("board")
  return `<div class="filters" role="group" aria-label="${esc(filtersLabel)}">${buttons.join("")}</div>${body}${flag(view)}`
}

function agentClass(kind: string): string {
  if (kind === "running" || kind === "waiting" || kind === "suspended") return kind
  return "off"
}

function roleState(role: Record<string, unknown>): { cls: string; mark: string; label: string; detail: string } {
  const state = role.state && typeof role.state === "object" ? role.state as { kind?: string; detail?: string } : { kind: "off", detail: "" }
  const cls = agentClass(String(state.kind ?? "off"))
  const look = AGENT_LOOK[cls] ?? AGENT_LOOK.off!
  return { cls, mark: look.mark, label: look.label, detail: String(state.detail || noDetail).replace(/\s*Fix:\s*undefined\s*$/, "") }
}

function roleActions(role: Record<string, unknown>): string {
  const name = esc(role.role)
  return `<span class="role-actions"><button type="button" class="ghost" data-act="start" data-role="${name}" aria-label="${esc(startRole(String(role.role ?? "")))}">${ACTION_TEXT.start}</button><button type="button" class="ghost" data-act="runner_resume" data-role="${name}" aria-label="${esc(resumeRole(String(role.role ?? "")))}">${ACTION_TEXT.resume}</button></span>`
}

function roleRow(role: Record<string, unknown>, write: boolean, extra = ""): string {
  const look = roleState(role)
  return `<div class="role-row is-${esc(look.cls)}"><div class="role-main"><span class="mark">${esc(look.mark)}</span><span class="role">${esc(role.role)}</span><span class="quiet">${esc(look.label)}</span>${write ? roleActions(role) : ""}</div><p class="quiet clamp">${esc(look.detail)}</p>${extra}</div>`
}

function stopControl(): string {
  return `<button type="button" class="ghost" data-act="runner_stop">${ACTION_TEXT.stop}</button>`
}

export function renderRail(view: { roles?: Record<string, unknown>[] } | undefined, write = false): string {
  const roles = view?.roles ?? []
  const stop = write ? stopControl() : ""
  const rows = roles.map((role) => roleRow(role, write)).join("")
  return `<details class="rail"><summary>${esc(railSummary)} <span class="caret">${esc(moreCaret)}</span></summary><section class="rail-runner"><div class="section-head"><h2>${esc(runnerTitle)}</h2>${stop}</div>${rows}</section></details>`
}

export function renderToast(action: string, id: string, outcome: string, role = ""): string {
  const verb = actionVerb(action)
  const sentence = outcome === "queued" ? toastQueued(verb, id, role)
    : outcome === "session expired" ? toastExpired
    : / already has |changed since you looked/.test(outcome) ? outcome
    : toastRefused(verb, id, outcome)
  return `<p>${esc(sentence)}</p><button type="button" data-toast-close>${esc(closeLabel)}</button>`
}

export function renderAgents(view: { roles?: Record<string, unknown>[]; truncated?: boolean } | undefined, now = 0, write = false): string {
  const roles = view?.roles ?? []
  const stop = write ? `<div class="section-head">${stopControl()}</div>` : ""
  if (!roles.length) return `${stop}${empty("agents")}${flag(view)}`
  const rows = roles.map((role) => {
    const exit = role.lastExit && typeof role.lastExit === "object" ? role.lastExit as { ts?: string; outcome?: string } : undefined
    const parsed = exit?.ts ? Date.parse(exit.ts) : NaN
    const when = Number.isFinite(parsed) ? esc(ago((now - parsed) / 1000)) : ""
    const title = Number.isFinite(parsed) ? formatUtc(parsed) : ""
    const extra = `${row(modelLabel, role.model)}${when ? `<p class="meta"><time data-ts="${parsed}" title="${esc(title)}">${when}</time></p>` : ""}`
    return roleRow(role, write, extra)
  }).join("")
  return `${stop}<div class="role-list">${rows}</div>${flag(view)}`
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

export function renderActivity(view: { events?: Record<string, unknown>[]; truncated?: boolean } | undefined, now = 0): string {
  const events = [...(view?.events ?? [])].sort((a, b) => String(b.ts ?? "").localeCompare(String(a.ts ?? "")))
  if (!events.length) return `${empty("activity")}${flag(view)}`
  const groups = new Map<string, { heading: string; title: string; list: Record<string, unknown>[] }>()
  const order: string[] = []
  for (const event of events) {
    const ts = String(event.ts ?? "")
    const parsed = Date.parse(ts)
    const key = Number.isFinite(parsed) ? localDayKey(parsed) : unknownDate
    let group = groups.get(key)
    if (!group) {
      group = {
        heading: Number.isFinite(parsed) ? localDayHeading(parsed, now || parsed) : unknownDate,
        title: Number.isFinite(parsed) ? localDayTitle(parsed) : "",
        list: [],
      }
      groups.set(key, group)
      order.push(key)
    }
    group.list.push(event)
  }
  const body = order.map((key) => {
    const group = groups.get(key)!
    return `<section><h2 title="${esc(group.title)}">${esc(group.heading)}</h2>${group.list.map((event) => {
      const ts = String(event.ts ?? "")
      const parsed = Date.parse(ts)
      const when = Number.isFinite(parsed) ? esc(ago((now - parsed) / 1000)) : esc(ts)
      const title = Number.isFinite(parsed) ? formatUtc(parsed) : ""
      const dataTs = Number.isFinite(parsed) ? ` data-ts="${parsed}"` : ""
      return `<article class="card" data-event="${esc(`${ts}|${event.verb}|${event.record}`)}"><time${dataTs} title="${esc(title)}">${when}</time><p class="title">${openButton(event.record, `${event.actor} · ${event.verb}`)}</p><p>${esc(event.detail)}</p></article>`
    }).join("")}</section>`
  }).join("")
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

function shownAmount(value: unknown): string {
  return typeof value === "number" ? countText(value) : asText(value)
}

function renderStats(view: Record<string, unknown> | undefined): string {
  const rate = shownAmount(view?.tasksPerHour)
  const held = shownAmount(view?.held)
  const requeued = shownAmount(view?.requeued)
  const window = view?.window
  const span = window && typeof window === "object"
    ? statsSpan(formatUtc(Date.parse(String((window as { since?: unknown }).since))), formatUtc(Date.parse(String((window as { until?: unknown }).until))))
    : asText(window)
  const lead = `<p class="lead">${esc(statsThroughput(rate, held, requeued, span))}</p>`
  const parallel = view?.parallelism
  let parallelBody = ""
  if (typeof parallel === "string") parallelBody = `<p>${esc(parallel)}</p>`
  else if (parallel && typeof parallel === "object") {
    parallelBody = Object.entries(parallel as Record<string, unknown>).map(([role, value]) => {
      if (typeof value === "string") return `<p class="stat-line"><span>${esc(role)}</span> <span class="num">${esc(value)}</span></p>`
      const row = value && typeof value === "object" ? value as { max?: unknown; average?: unknown } : {}
      return `<p class="stat-line"><span>${esc(role)}</span> <span class="num">${esc(statsParallel(shownAmount(row.max), shownAmount(row.average)))}</span></p>`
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
        ? Object.entries(row.failures as Record<string, unknown>).map(([key, count]) => `${key} ${shownAmount(count)}`).join(", ")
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
  const table = newest.length ? `<div class="ledger-wrap"><table class="ledger"><caption>${esc(latestTitle)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>` : empty("stats")
  return `${lead}<section><h2>${esc(parallelTitle)}</h2>${parallelBody}</section><section><h2>${esc(occupancyTitle)}</h2>${roleBody}</section><section>${table}</section>`
}

const RENDER: Partial<Record<(typeof SCREENS)[number], (view: never, now?: number) => string>> = {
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
  const sheet = `<details class="more"><summary${moreActive ? ` aria-current="page"` : ""}>${esc(moreLabel)} <span class="caret">${esc(moreCaret)}</span></summary><div class="more-panel">${more}</div></details>`
  return `<nav aria-label="${esc(screensLabel)}">${main}${sheet}</nav>`
}

export function renderApp(
  model: { views?: Record<string, unknown>; journal?: string },
  screen: string,
  now = 0,
  write = false,
  overlay?: InboxOverlay | null,
  refused: Record<string, string> = {},
  dismissedRefused: ReadonlySet<string> = new Set(),
): string {
  const name = SCREENS.includes(screen as (typeof SCREENS)[number]) ? screen as (typeof SCREENS)[number] : "needs"
  const needsView = model.views?.needs as { items?: Record<string, unknown>[] } | undefined
  const items = Array.isArray(needsView?.items) ? needsView.items : []
  const counts = needsCounts(items, overlay)
  const view = model.views?.[name] as never
  const body = name === "agents" ? renderAgents(view, now, write)
    : name === "activity" ? renderActivity(view, now)
    : name === "needs" ? renderNeeds(view, write, overlay, now, refused, dismissedRefused)
    : name === "stats" ? renderStats(view as Record<string, unknown> | undefined)
    : name === "board" ? renderBoard(view, now)
    : RENDER[name]!(view, now)
  const queued = counts.queued > 0 ? ` <span class="quiet">${esc(queuedCountLabel(counts.queued))}</span>` : ""
  const countMark = name === "needs" && (counts.active > 0 || counts.queued > 0)
    ? ` <span class="n">${counts.active}</span>${queued}`
    : ""
  const oldest = name === "needs" && counts.oldestAgeSeconds !== undefined
    ? `<p class="lead">${esc(oldestWaitingLine(ago(counts.oldestAgeSeconds)))}</p>`
    : ""
  return `${renderNav(name, counts.active)}<div class="screen"><h1>${SCREEN_LABEL[name]}${countMark}</h1>${oldest}${body}</div>`
}
