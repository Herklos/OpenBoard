import {
  ACTION_TEXT, COLUMN_LABEL, EMPTY, KIND_KEYS, NAV_BAR, NAV_MORE, SCREEN_LABEL, STAT_COL, ago, actionVerb, activityAgents, activityProblems, activityYou, allLabel, approvalType, blockedType,
  blockersTitle, cancelLabel, clearRejectedHint, closeLabel, composerBodyHint, composerFileAnother, composerQueued, composerReadOnly, composerSubmit, composerTitleError, copyLabel, countText, decideHint, doneStep, domainAutomatic, domainOptionalLabel, driftBanner, duration, emptyNeeds, filtersLabel, formatUtc, historyTitle, kindLabel, kpiHeld, kpiRate, kpiRequeued, kpiWindow, latestTitle, listCut, localDayHeading, localDayKey, localDayTitle, modelLabel,
  ACTIVITY_LIMIT, loadOlderLabel, moreCaret, moreLabel, newEventsLabel, newLabel, noDetail, noteRequired, nothingHereYet, readOnlyNewTitle, occupancyTitle, oldestWaitingLine, parallelTitle, percentText, progressLabel, questionType, queuedCountLabel, refusedLine, relativeFromTs, remedyLead, remedyTitle, replyLead, replyTitle, commandsLabel, commandsLead, rejectedStatusLine, screensLabel, showMore, showMoreLabel,
  stalledNoWriter, stats7d, stats30d, statsRoleMeta, statsSpan, statusLive, statusOffline, statusStopped, tabEvidence, tabHistory, tabSpec, tabSummary, tabTasks, tabWorktree, takingLonger, taskIdLabel, todoStep, toastExpired, toastQueued, toastRefused, unknownDate, unknownWhen, unreadableLine, upCommand, waitingChip, STATE_TEXT,
} from "./text.ts"
import type { ActivityLine } from "../activity.ts"
import { iconMarkup } from "./icons.ts"
import { domainLabel, renderDomainChip, renderDomainSwitcher, renderDomainScreen, type DomainInfo, type DomainScreen, type RecordRow } from "./domains.ts"

export { renderDomainChip, renderDomainSwitcher, renderDomainScreen, domainLabel }
export type { DomainInfo, DomainScreen, RecordRow }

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

export function decideShortcut(selected: string | null | undefined, note: string):
  | { kind: "hint" }
  | { kind: "error"; error: string }
  | { kind: "action"; action: string } {
  if (!selected) return { kind: "hint" }
  if (selected === "reject") {
    const decision = rejectSubmission(note)
    if (!decision.post) return { kind: "error", error: decision.error }
  }
  return { kind: "action", action: selected }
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
const MAIN_COLS = ["queued", "in_progress", "in_review", "done"] as const
const NAV_ICON: Record<string, string> = {
  home: "home",
  needs: "needs",
  board: "board",
  agents: "agents",
  activity: "activity",
  stats: "stats",
  more: "more",
  failures: "alert",
  roadmap: "board",
  release: "check",
}

export const SCREENS = ["needs", "board", "agents", "failures", "roadmap", "release", "activity", "stats"] as const
export const KEY_SCREENS = ["needs", "board", "agents", "activity", "stats", "failures", "roadmap", "release"] as const

export type KeyAction =
  | { screen: (typeof KEY_SCREENS)[number] }
  | { compose: true }
  | { agents: true }
  | { domains: true }
  | { help: true }
  | { close: true }
  | { move: 1 | -1 }
  | { open: true }
  | { search: true }
  | { decide: "approve" | "reject" }

export type JumpItem = { id: string; title: string; actor?: string; record?: string }

export function keyAction(key: string, opts: { typing: boolean; modalOpen: boolean }): KeyAction | null {
  if (key === "Escape") return { close: true }
  if (opts.typing || opts.modalOpen) return null
  if (key === "n" || key === "N") return { compose: true }
  if (key === "?") return { help: true }
  if (key === "j" || key === "J") return { move: 1 }
  if (key === "k" || key === "K") return { move: -1 }
  if (key === "Enter") return { open: true }
  if (key === "/") return { search: true }
  if (key === "a" || key === "A") return { agents: true }
  if (key === "d" || key === "D") return { domains: true }
  if (key === "r" || key === "R") return { decide: "reject" }
  if (key >= "1" && key <= "8") {
    const screen = KEY_SCREENS[Number(key) - 1]
    return screen ? { screen } : null
  }
  return null
}

export function nextListCursor(len: number, cursor: number, delta: number): number {
  if (!len) return -1
  if (cursor < 0) return delta > 0 ? 0 : len - 1
  return Math.max(0, Math.min(len - 1, cursor + delta))
}

export type CursorEl = {
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  classList: { add(name: string): void; remove(name: string): void }
  scrollIntoView(opts?: { block?: "nearest" | "start" | "center" | "end" }): void
}

export function paintListCursor(items: readonly CursorEl[], cursor: number): void {
  items.forEach((el, i) => {
    if (i === cursor) {
      el.setAttribute("aria-current", "true")
      el.classList.add("is-cursor")
      el.scrollIntoView({ block: "nearest" })
    } else {
      el.removeAttribute("aria-current")
      el.classList.remove("is-cursor")
    }
  })
}

export function openListItem(item: { querySelector(sel: string): { click(): void } | null } | undefined): void {
  item?.querySelector("[data-id]")?.click()
}

export function selectDecide(
  form: {
    querySelector(sel: string): {
      checked?: boolean
      focus?(): void
      dispatchEvent?(event: Event): boolean
    } | null
  },
  action: "approve" | "reject",
): void {
  const radio = form.querySelector(`input[name^="decide-action-"][value="${action}"]`)
  if (radio) {
    radio.checked = true
    radio.dispatchEvent?.(new Event("change", { bubbles: true }))
  }
  form.querySelector("textarea[data-note]")?.focus?.()
}

export function jumpQuery(items: readonly JumpItem[], q: string): JumpItem[] {
  const needle = q.trim().toLowerCase()
  if (!needle) return items.slice(0, 40)
  return items.filter((item) => `${item.id} ${item.title} ${item.actor ?? ""}`.toLowerCase().includes(needle)).slice(0, 40)
}

export { searchLoadedLabel } from "./text.ts"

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

function evidenceLine(value: unknown, recordId = ""): string {
  if (value === null || value === undefined || value === "") return ""
  const open = recordId ? ` data-id="${esc(recordId)}" data-open-tab="evidence"` : ""
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 12)
    const bits = entries.map(([key, val]) => {
      const label = typeof val === "string" || typeof val === "number" || typeof val === "boolean"
        ? `${String(key).replaceAll("_", " ")} ${val}`
        : String(key).replaceAll("_", " ")
      return `<button type="button" class="chip"${open}>${esc(label)}</button>`
    })
    return `<p class="evidence">${bits.join("")}</p>`
  }
  return `<p class="evidence"><button type="button" class="chip"${open}>${esc(value)}</button></p>`
}

function flag(view: { truncated?: boolean } | undefined): string {
  return view?.truncated ? `<p class="cut">${esc(listCut)}</p>` : ""
}

function empty(screen: (typeof SCREENS)[number], runnerOn = true): string {
  const mark = screen === "needs" ? `${iconMarkup("check")} ` : ""
  const text = screen === "needs" ? emptyNeeds(runnerOn) : EMPTY[screen]
  return `<p class="empty">${mark}${esc(text)}</p>`
}

export function copyBlock(command: string): string {
  if (!command) return ""
  const shown = htmlEscape(neutralize(command, false))
  return `<span class="copy"><code class="cmd">${shown}</code><button type="button" class="ghost" data-copy="${shown}" aria-label="${esc(copyLabel)}">${iconMarkup("copy")} ${esc(copyLabel)}</button></span>`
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
  return `${decisionForm(item)}${commandDisclosure(item.id, commandList(item))}`
}

function leadQuestion(summary: unknown): { lead: string; rest: string } {
  const text = String(summary ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  const parts = text.split(/\n\n+/)
  const lead = parts[0] ?? ""
  const rest = parts.slice(1).join("\n\n")
  return { lead, rest }
}

export function needTypeOf(item: Record<string, unknown>): "approval" | "question" | "blocked" {
  if (item.gate === true) return "approval"
  if (item.seen && item.requeueable === true) return "question"
  if (item.requeueable === true || (typeof item.blocked === "string" && item.blocked)) return "blocked"
  if (item.seen) return "approval"
  return "question"
}

function needTypePill(item: Record<string, unknown>): string {
  const type = needTypeOf(item)
  if (type === "approval") return pill("needs_you", "alert", approvalType)
  if (type === "blocked") return pill("held", "stop", blockedType)
  return pill("in_review", "search", questionType)
}

function statusIcon(cls: string): string {
  if (cls === "live") return iconMarkup("check")
  if (cls === "reconnecting") return iconMarkup("alert")
  if (cls === "stopped") return iconMarkup("stop")
  return iconMarkup("alert")
}

function statusLabel(state: string): string {
  if (state === "live") return statusLive
  if (state === "reconnecting") return statusOffline
  if (state === "journal stopped") return statusStopped
  if (state === "token missing") return STATE_TEXT["token missing"]!.text.replace(/\s+$/, "")
  if (state === "token invalid") return "Link expired"
  return state
}

export function renderStatusPill(opts: { severity: string; label: string; detail?: string; command?: string; reasons?: string[] }): string {
  const cls = opts.severity === "live" ? "live"
    : opts.severity === "reconnecting" || opts.severity === "offline" ? "reconnecting"
    : opts.severity === "stopped" || opts.severity === "drift" ? "stopped"
    : "missing"
  const detail = opts.detail ? `<p class="banner-text">${esc(opts.detail)}</p>` : ""
  const reasons = opts.reasons?.length
    ? `<ul class="status-reasons">${opts.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>`
    : ""
  const command = opts.command ? copyBlock(opts.command) : ""
  return `<details class="status-pill banner is-${cls}"><summary role="status" aria-live="polite">${statusIcon(cls)} <span class="banner-text">${esc(opts.label)}</span></summary><div class="status-menu">${detail}${reasons}${command}</div></details>`
}

export function renderBanner(state: string, when = ""): string {
  const known = STATE_TEXT[state]
  const entry = known ?? { text: esc(state), command: "" }
  const shown = esc(when || unknownWhen)
  const text = known ? entry.text.replaceAll("{when}", shown) : entry.text
  const after = entry.after ? ` ${esc(entry.after)}` : ""
  const cls = state === "journal stopped" ? "stopped"
    : state === "token missing" || state === "token invalid" ? "missing"
    : state === "reconnecting" ? "reconnecting"
    : "live"
  const label = statusLabel(state)
  const detail = state === "live" ? text : `${text}${after}`
  return `<details class="status-pill banner is-${cls}"><summary role="status" aria-live="polite">${statusIcon(cls)} <span class="banner-text">${esc(label)}</span></summary><div class="status-menu"><p class="banner-text">${detail}</p>${copyBlock(entry.command)}</div></details>`
}

function pill(cls: string, icon: string, label: string): string {
  return `<span class="pill is-${esc(cls)}">${icon ? iconMarkup(icon) : ""} ${esc(label)}</span>`
}

function columnMeta(id: string): { label: string; icon: string } {
  return COLUMN_LABEL[id] ?? { label: id, icon: "" }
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

export function resolveBoardKind(kind: string, counts: Record<string, number>, explicit: boolean): string {
  if (explicit || kind === "all") return kind
  if ((counts[kind] ?? 0) > 0) return kind
  let sum = 0
  for (const n of Object.values(counts)) sum += Number(n) || 0
  return sum > 0 ? "all" : kind
}

function pullFilters(html: string): { filters: string; body: string } {
  const match = html.match(/<div class="filters" role="group"[^>]*>[\s\S]*?<\/div>/)
  if (!match) return { filters: "", body: html }
  return { filters: match[0], body: html.replace(match[0], "") }
}

function metaLine(parts: string[]): string {
  const items = parts.filter(Boolean)
  if (!items.length) return ""
  return `<p class="meta">${items.map((part) => `<span class="bit">${part}</span>`).join("")}</p>`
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

function workChip(card: Record<string, unknown>): string {
  const work = card.work && typeof card.work === "object" ? card.work as { branch?: unknown; commit?: unknown } : undefined
  if (!work) return ""
  const branch = typeof work.branch === "string" && work.branch ? work.branch : ""
  const commit = typeof work.commit === "string" && work.commit ? work.commit : ""
  const label = branch || (commit ? `commit ${commit}` : "")
  if (!label) return ""
  return `<span class="chip">${iconMarkup("branch")} ${esc(label)}</span>`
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
<p class="idline"><span class="id">${esc(card.id)}</span>${pill(column, spec.icon, spec.label)}</p>
<h3 class="title" title="${titleAttr(card.title)}">${openButton(card.id, card.title)}</h3>
${metaLine([card.role ? esc(card.role) : "", card.step ? esc(card.step) : "", dependBits(card), workChip(card), reason, age])}
</article>`
}

function columnHead(id: string, count: number): string {
  const spec = columnMeta(id)
  return `<span class="col-dot" aria-hidden="true"></span> ${esc(spec.label)} · <span class="n">${count}</span>`
}

function columnBlock(column: { id: string; cards?: Record<string, unknown>[]; truncated?: boolean }, now = 0): string {
  const cards = column.cards ?? []
  const n = cards.length
  const head = columnHead(column.id, n)
  if (!n) {
    return `<details class="col col-empty is-${esc(column.id)}"><summary><h2>${head}</h2></summary><p class="empty quiet">${esc(nothingHereYet)}</p></details>`
  }
  const shown = cards.map((card, index) => cardArticle(card, column.id, index >= SHOW, now)).join("")
  const rest = Math.max(0, n - SHOW)
  const more = rest ? `<button type="button" data-more="${rest}">${esc(showMore(rest))}</button>` : ""
  const cut = column.truncated ? `<p class="cut">${esc(listCut)}</p>` : ""
  const open = column.id === "needs_you" ? " open" : ""
  return `<details class="col is-${esc(column.id)}"${open}><summary><h2>${head}</h2></summary>${shown}${more}${cut}</details>`
}

function decisionForm(item: Record<string, unknown>): string {
  const seen = item.seen && typeof item.seen === "object" ? item.seen as { phase?: unknown; step?: unknown; pendingHash?: unknown } : undefined
  const gate = item.gate === true
  if (!gate && item.requeueable !== true) return ""
  if (gate && !seen) return ""
  const target = `data-target="${esc(item.id)}"`
  const attrs = seen ? `${target} data-phase="${esc(seen.phase)}" data-step="${esc(seen.step)}" data-hash="${esc(seen.pendingHash)}"` : target
  const noteId = `note-error-${esc(item.id)}`
  const radioName = `decide-action-${esc(item.id)}`
  const radios: string[] = []
  const buttons: string[] = []
  if (gate && seen) {
    radios.push(`<label class="segment-item"><input type="radio" name="${radioName}" value="approve" data-decide-action="approve"> ${ACTION_TEXT.approve}</label>`)
    radios.push(`<label class="segment-item"><input type="radio" name="${radioName}" value="reject" data-decide-action="reject"> ${ACTION_TEXT.reject}</label>`)
    buttons.push(`<button type="button" class="primary" data-act="approve" ${attrs}>${ACTION_TEXT.approve}</button>`)
    buttons.push(`<button type="button" class="ghost danger" data-act="reject" ${attrs}>${ACTION_TEXT.reject}</button>`)
  }
  if (item.requeueable === true) {
    radios.push(`<label class="segment-item"><input type="radio" name="${radioName}" value="requeue" data-decide-action="requeue"> ${ACTION_TEXT.requeue}</label>`)
    buttons.push(`<button type="button" class="ghost" data-act="requeue" ${target}>${ACTION_TEXT.requeue}</button>`)
  }
  const segment = radios.length
    ? `<fieldset class="segment decide-segment" aria-label="${esc(decideHint)}"><legend class="sr">${esc(decideHint)}</legend>${radios.join("")}</fieldset>`
    : ""
  return `<form data-decide><div class="field"><div class="note-head"><span class="note-label">${ACTION_TEXT.note}</span>${segment}</div><textarea data-note data-draft="note:${esc(item.id)}" rows="3" aria-label="${esc(ACTION_TEXT.note)}" aria-describedby="${noteId}"></textarea></div><p class="field-error" id="${noteId}" data-note-error hidden></p><p class="field-error" data-decide-hint hidden>${esc(decideHint)}</p><div class="actions">${buttons.join("")}</div></form>`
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
  const body = `${iconMarkup("plus", "icon")} <span class="label">${esc(newLabel)}</span>`
  if (!write) {
    return `<button type="button" class="primary" data-compose-open disabled title="${esc(readOnlyNewTitle)}" aria-label="${esc(readOnlyNewTitle)}">${body}</button>`
  }
  return `<button type="button" class="primary" data-compose-open aria-label="${esc(newLabel)}">${body}</button>`
}

export function renderComposer(write: boolean, kinds: readonly string[]): string {
  const readonly = write ? "" : `<p class="quiet" data-compose-readonly>${esc(composerReadOnly)}</p>`
  return `<dialog id="composer" class="composer composer-drawer" aria-labelledby="composer-title"><form data-file method="dialog" class="composer-card" novalidate><div class="composer-head"><h2 id="composer-title" data-compose-title>${esc(newLabel)}</h2><button type="button" class="ghost" data-compose-close aria-label="${esc(closeLabel)}">${esc(closeLabel)}</button></div><div class="composer-body"><label class="field">${ACTION_TEXT.kind}<select name="kind" data-draft="file:kind">${kinds.map((kind) => `<option value="${esc(kind)}"${kind === "spec_row" ? " selected" : ""}>${esc(kindLabel(kind))}</option>`).join("")}</select></label><label class="field">${esc(domainOptionalLabel)}<select name="domain" data-draft="file:domain"><option value="">${esc(domainAutomatic)}</option></select></label><label class="field">${esc(ACTION_TEXT.title)} <input name="title" data-draft="file:title" required maxlength="200" aria-describedby="title-count title-error"><span class="count" id="title-count" data-count="title">0/200</span></label><p class="field-error" id="title-error" data-compose-title-error hidden>${esc(composerTitleError)}</p><label class="field">${esc(ACTION_TEXT.body)} <textarea name="body" data-draft="file:body" rows="6" maxlength="8000" aria-describedby="body-count body-hint"></textarea><span class="count" id="body-count" data-count="body">0/8000</span></label><p class="composer-hint" id="body-hint">${esc(composerBodyHint)}</p>${readonly}<p class="field-error" data-compose-error hidden></p></div><div class="composer-success" data-compose-success hidden><p>${esc(composerQueued)}</p><p data-compose-queued-line></p><p class="quiet" data-compose-queued-name></p><div class="actions"><button type="button" class="primary" data-compose-open-id hidden></button><button type="button" class="ghost" data-compose-another>${esc(composerFileAnother)}</button><button type="button" class="ghost" data-compose-close>${esc(closeLabel)}</button></div></div><div class="composer-actions" data-compose-actions><button type="submit" class="primary" data-compose-submit disabled>${esc(composerSubmit)}</button></div></form></dialog>`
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

function questionBlock(summary: unknown): string {
  if (summary === null || summary === undefined || summary === "") return ""
  const { lead, rest } = leadQuestion(summary)
  const head = `<p class="question summary">${escapeProse(lead)}</p>`
  if (!rest) return head
  return `${head}<details class="question-more"><summary>${esc(showMoreLabel)}</summary><p class="summary">${escapeProse(rest)}</p></details>`
}

function needsTypeFilters(items: Record<string, unknown>[], active: string): string {
  const counts = { approval: 0, question: 0, blocked: 0 }
  for (const item of items) counts[needTypeOf(item)]++
  const total = items.length
  const chip = (id: string, label: string, n: number) =>
    `<button type="button" data-needs-filter="${id}" aria-pressed="${active === id ? "true" : "false"}">${esc(label)} <span class="n">${n}</span></button>`
  return `<div class="filters" role="group" aria-label="${esc(filtersLabel)}">${chip("all", allLabel, total)}${chip("approval", approvalType, counts.approval)}${chip("question", questionType, counts.question)}${chip("blocked", blockedType, counts.blocked)}</div>`
}

export function renderNeeds(
  view: { items?: Record<string, unknown>[]; truncated?: boolean } | undefined,
  write = false,
  overlay?: InboxOverlay | null,
  now = 0,
  refused: Record<string, string> = {},
  dismissedRefused: ReadonlySet<string> = new Set(),
  typeFilter = "all",
  runnerOn = true,
  multiDomain = false,
  domainTitles: Record<string, string> = {},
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
  const head = drift + rejected + notices
  if (!items.length) return `${head}${empty("needs", runnerOn)}${flag(view)}`
  const filters = needsTypeFilters(items, typeFilter)
  const visible = typeFilter === "all" ? items : items.filter((item) => needTypeOf(item) === typeFilter)
  if (!visible.length) return `${head}${filters}${empty("needs", runnerOn)}${flag(view)}`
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
  const cards = [...visible].sort((a, b) => Number(b.ageSeconds ?? 0) - Number(a.ageSeconds ?? 0)).map((item) => {
    const id = String(item.id ?? "")
    const queued = byTarget.get(id)?.state === "queued" ? byTarget.get(id)! : undefined
    const overlayRefused = byTarget.get(id)?.state === "refused" ? byTarget.get(id)! : undefined
    const localReason = refused[id]
    const reason = localReason
      ?? (overlayRefused?.error?.message ? String(overlayRefused.error.message) : "")
    const depositAt = queued ? (queued.depositedAt ?? (now - queued.ageMs)) : 0
    const clock = queued?.depositedAt != null ? queued.depositedAt + queued.ageMs : now
    const stalled = Boolean(queued && isQueuedStalled(depositAt, clock, writerAlive))
    const classes = ["card", "is-needs_you", queued ? "is-queued" : "", stalled ? "is-stalled" : "", "is-open"].filter(Boolean).join(" ")
    const age = typeof item.ageSeconds === "number" ? ageTime(item.ageSeconds, now) : ""
    const reply = queued
      ? queuedRow(queued, id, writerAlive, now)
      : write && (item.seen || item.requeueable === true) ? writeReply(item) : replyBlock(commandList(item))
    const banner = !queued && reason ? refusedBanner(reason, id) : ""
    const domain = typeof item.domain === "string" ? item.domain : ""
    const chip = multiDomain && domain ? ` ${renderDomainChip(domain, domainTitles[domain])}` : ""
    return `<article class="${classes}" data-need="${esc(id)}">
${banner}
<button type="button" class="idline" data-need-toggle aria-expanded="true"><span class="id">${esc(item.id)}</span>${needTypePill(item)}${chip}<span class="age">${age}</span></button>
<div class="card-body">
<h3 class="title" title="${titleAttr(item.title)}">${openButton(item.id, item.title)}</h3>
${questionBlock(item.summary)}
${evidenceLine(item.evidence, id)}
${reply}
</div>
</article>`
  }).join("")
  return head + filters + cards + flag(view)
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
  const byId = new Map(columns.map((column) => [column.id, column]))
  const main = MAIN_COLS.map((id) => byId.get(id)).filter((column): column is NonNullable<typeof column> => Boolean(column))
  const restCols = columns.filter((column) => !(MAIN_COLS as readonly string[]).includes(column.id))
  const needs = restCols.find((column) => column.id === "needs_you")
  if (needs && (needs.cards?.length ?? 0) > 0) {
    restCols.splice(restCols.indexOf(needs), 1)
    restCols.unshift(needs)
  }
  const mainHtml = main.map((column) => columnBlock(column, now)).join("")
  const restHtml = restCols.map((column) => columnBlock(column, now)).join("")
  const body = mainHtml || restHtml
    ? `${mainHtml ? `<div class="cols">${mainHtml}</div>` : ""}${restHtml ? `<div class="rest">${restHtml}</div>` : ""}`
    : empty("board")
  return `<div class="board"><div class="filters" role="group" aria-label="${esc(filtersLabel)}">${buttons.join("")}</div>${body}${flag(view)}</div>`
}

export function renderToast(action: string, id: string, outcome: string, role = ""): string {
  const verb = actionVerb(action)
  const sentence = outcome === "queued" ? toastQueued(verb, id, role)
    : outcome === "session expired" ? toastExpired
    : !action ? outcome
    : / already has |changed since you looked/.test(outcome) ? outcome
    : toastRefused(verb, id, outcome)
  return `<p>${esc(sentence)}</p><button type="button" data-toast-close>${esc(closeLabel)}</button>`
}

export function renderFailures(view: { events?: Record<string, unknown>[]; records?: Record<string, unknown>[]; truncated?: boolean } | undefined): string {
  const events = view?.events ?? []
  const records = view?.records ?? []
  if (!events.length && !records.length) return `${empty("failures")}${flag(view)}`
  const sorted = [...events].sort((a, b) => String(b.ts ?? "").localeCompare(String(a.ts ?? "")))
  const groups = new Map<string, Record<string, unknown>[]>()
  const order: string[] = []
  for (const event of sorted) {
    const key = String(event.causeKind ?? "unknown")
    let list = groups.get(key)
    if (!list) {
      list = []
      groups.set(key, list)
      order.push(key)
    }
    list.push(event)
  }
  const drawn = order.map((key) => {
    const list = groups.get(key)!
    const body = list.map((event) => `<article class="card is-failed">
<p class="idline">${iconMarkup("alert")}<span class="id">${esc(event.record)}</span></p>
<h3 class="title" title="${titleAttr(event.message)}">${openButton(event.record, event.message || event.causeKind)}</h3>
<p>${esc(event.role)} · ${esc(event.causeKind)}</p>
<section class="reply"><h4>${esc(remedyTitle)}</h4><p>${esc(remedyLead)} ${copyBlock("openboard status")}</p></section>
</article>`).join("")
    return `<section class="failure-group"><h2>${esc(key)} · <span class="n">${list.length}</span></h2>${body}</section>`
  }).join("")
  const cards = records.map((record) => {
    const failed = COLUMN_LABEL.failed!
    return `<article class="card is-failed"><p class="idline">${iconMarkup("alert")}<span class="id">${esc(record.id)}</span>${pill("failed", failed.icon, failed.label)}</p><h3 class="title" title="${titleAttr(record.title)}">${openButton(record.id, record.title)}</h3><p>${esc(record.reason)}</p><section class="reply"><h4>${esc(remedyTitle)}</h4><p>${copyBlock("openboard status")}</p></section></article>`
  }).join("")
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
      return `<li>${iconMarkup(done ? "check" : "clock")} ${esc(done ? doneStep : todoStep)} : ${esc(step.step)}</li>`
    }).join("")
    const content = ships.map((ship) => `<li>${esc(ship.id)} ${esc(ship.title)}</li>`).join("")
    return `<article class="card"><p class="idline"><span class="id">${esc(item.id)}</span></p><h3 class="title" title="${titleAttr(item.title)}">${openButton(item.id, item.title)}</h3>${blocked ? `<section><h4>${esc(blockersTitle)}</h4><ul>${blocked}</ul></section>` : ""}<ul class="checks">${checks}</ul>${content ? `<ul>${content}</ul>` : ""}</article>`
  }).join("") + flag(view)
}

function activityIcon(verb: unknown): string {
  const name = String(verb ?? "")
  if (/fail|error|reject/i.test(name)) return iconMarkup("alert")
  if (/approv|done|pass|ok/i.test(name)) return iconMarkup("check")
  if (/branch|merge|worktree/i.test(name)) return iconMarkup("branch")
  if (/start|run|resume/i.test(name)) return iconMarkup("play")
  if (/stop|hold/i.test(name)) return iconMarkup("stop")
  return iconMarkup("activity")
}

function actorBadge(actor: unknown): string {
  const name = String(actor ?? "?")
  const lower = name.toLowerCase()
  const you = lower === "you" || lower.startsWith("you (") || lower === "owner"
  const initial = you ? "Y" : ([...name][0] ?? "?")
  return `<span class="actor${you ? " is-you" : ""}" aria-hidden="true">${esc(initial.toUpperCase())}</span>`
}

export function activityEventKey(event: Record<string, unknown>): string {
  const item = typeof event.item === "string" && event.item ? event.item : ""
  if (String(event.verb ?? "") === "inbox_refused" && item) return `inbox_refused|${item}`
  return `${event.ts ?? ""}|${event.verb ?? ""}|${event.record ?? ""}`
}

const SYSTEM_VERBS = new Set([
  "server_started", "server_demoted", "domain_installed", "lease_release_skipped",
  "inbox_applied",
])

export function isSystemActivityEvent(event: Record<string, unknown>): boolean {
  const verb = String(event.verb ?? "")
  return SYSTEM_VERBS.has(verb) || verb.startsWith("runner_")
}

export function isYouActor(actor: unknown): boolean {
  const name = String(actor ?? "").toLowerCase()
  return name === "you" || name.startsWith("you (") || name === "owner"
}

export function isAgentActor(actor: unknown): boolean {
  const name = String(actor ?? "").toLowerCase()
  if (!name || name === "system" || name === "runner") return false
  return !isYouActor(name)
}

const PROBLEM_VERBS = new Set([
  "blocked", "held", "rejected", "refused", "inbox_refused", "failed", "error", "runner_refused",
])

const STOP_OUTCOMES = new Set(["failed", "idle", "limit"])

export function isProblemActivity(event: Record<string, unknown>): boolean {
  const verb = String(event.verb ?? "").toLowerCase()
  if (PROBLEM_VERBS.has(verb) || verb === "runner_suspended") return true
  if (verb !== "runner_stopped" && verb !== "end") return false
  const outcome = String(event.outcome ?? "").toLowerCase()
  const detail = String(event.detail ?? "").toLowerCase()
  return STOP_OUTCOMES.has(outcome) || STOP_OUTCOMES.has(detail)
}

export function screenAlias(name: string): { screen: string; filter?: "problems" } {
  if (name === "failures") return { screen: "activity", filter: "problems" }
  return { screen: name }
}

export type FeedChip = { kind: "role" | "card"; value: string }

export function feedMatches(event: Record<string, unknown>, filter: string, chip?: FeedChip | null): boolean {
  const row = { ...event, actor: event.actor ?? event.role, record: event.record ?? event.card }
  const problem = event.problem === true || isProblemActivity(row)
  if (filter === "problems" || filter === "failures") {
    if (!problem) return false
  } else if (!activityMatchesFilter(row, filter, false)) return false
  if (!chip) return true
  if (chip.kind === "role") return String(row.actor ?? "") === chip.value
  return String(row.record ?? "") === chip.value
}

export function countNewActivity(
  events: Record<string, unknown>[],
  baseline: ReadonlySet<string> | null,
  accumulated: Set<string> = new Set(),
  showSystem = false,
  filter = "all",
): number {
  if (!baseline) return accumulated.size
  for (const event of events) {
    const key = activityEventKey(event)
    if (!key) continue
    if (!activityMatchesFilter(event, filter, showSystem)) {
      accumulated.delete(key)
      continue
    }
    if (baseline.has(key)) continue
    accumulated.add(key)
  }
  return accumulated.size
}

export function activityMatchesFilter(event: Record<string, unknown>, filter: string, _showSystem = false): boolean {
  if (filter === "problems" || filter === "failures") return isProblemActivity(event)
  if (isSystemActivityEvent(event) && !isProblemActivity(event)) return false
  if (filter === "all") return true
  if (filter === "you") return isYouActor(event.actor)
  if (filter === "agents") return isAgentActor(event.actor)
  return true
}

/** Append overlay refused rows that are not already present as inbox_refused journal events. */
export function mergeRefusedIntoActivity(
  events: Record<string, unknown>[],
  refused: { requestId?: string; targetId?: string; error?: { message?: string }; ageMs?: number; depositedAt?: number }[],
  now = 0,
): Record<string, unknown>[] {
  if (!refused.length) return events
  const seen = new Set<string>()
  for (const event of events) {
    if (event.verb !== "inbox_refused") continue
    if (typeof event.item === "string" && event.item) seen.add(event.item)
  }
  const extra: Record<string, unknown>[] = []
  for (const item of refused) {
    const id = item.requestId ?? ""
    if (id && seen.has(id)) continue
    if (id) seen.add(id)
    const deposit = typeof item.depositedAt === "number"
      ? item.depositedAt
      : now - Math.max(0, item.ageMs ?? 0)
    extra.push({
      ts: new Date(deposit).toISOString(),
      actor: "System",
      verb: "inbox_refused",
      record: item.targetId ?? null,
      detail: item.error?.message ?? "rejected",
      ...(id ? { item: id } : {}),
    })
  }
  return extra.length ? [...events, ...extra] : events
}

function clock(ts: string): string {
  const parsed = Date.parse(ts)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(11, 19) : ts
}

function speak(event: Record<string, unknown>): string {
  if (typeof event.sentence === "string" && event.sentence && event.sentence !== event.verb) return event.sentence
  const verb = String(event.verb ?? "")
  const say = verb === "inbox_refused" || verb === "runner_refused" ? "refused"
    : verb === "runner_stopped" ? String(event.outcome || event.detail || "stopped")
    : verb.replaceAll("_", " ")
  return [event.record, event.actor, say, event.detail].filter(Boolean).join(" ")
}

function lineSpeak(line: ActivityLine & { sentence?: string }, showText: boolean): string {
  if (line.sentence) return line.sentence
  if (line.type === "text") return showText && line.text ? `“${line.text}”` : ""
  if (line.type === "tool") {
    const bit = typeof line.ms === "number" ? (line.ms < 1000 ? `${line.ms}ms` : duration(line.ms)) : ""
    return [[line.tool, line.target].filter(Boolean).join(" "), bit].filter(Boolean).join(" · ")
  }
  if (line.type === "end") {
    const bad = line.outcome === "failed" || line.outcome === "idle" || line.outcome === "limit"
    const tokens = line.tokens ? Object.values(line.tokens).reduce((sum, n) => sum + (typeof n === "number" ? n : 0), 0) : 0
    const tokenText = tokens >= 1000 ? `${Math.round(tokens / 1000)}k tokens` : tokens ? `${tokens} tokens` : ""
    return [bad ? "✗" : "✓", line.card, line.outcome || "done", duration(line.duration_ms ?? 0), `${line.steps ?? 0} steps`, tokenText].filter(Boolean).join(" ")
  }
  if (line.type === "claim") return ["▶", line.card, line.step, line.model].filter(Boolean).join(" ")
  if (line.type === "start") return line.model ? `▶ started · ${line.model}` : "▶ started"
  return ""
}

function localFeed(events: Record<string, unknown>[], lines: ActivityLine[], showText: boolean): FeedItem[] {
  const bySession = new Map<string, ActivityLine[]>()
  for (const line of lines) {
    const rows = bySession.get(line.session) ?? []
    rows.push(line)
    bySession.set(line.session, rows)
  }
  const items: FeedItem[] = []
  const covered = new Set<string>()
  for (const [session, rows] of bySession) {
    const end = rows.find((line) => line.type === "end")
    const claim = [...rows].reverse().find((line) => line.type === "claim")
    const card = end?.card ?? claim?.card
    const role = claim?.role || rows[0]!.role
    if (end) {
      covered.add(session)
      const stop = events.find((event) => event.verb === "runner_stopped" && (event.session === session || (card && event.record === card)))
      let sentence = lineSpeak(end, showText)
      const cause = typeof stop?.detail === "string" ? stop.detail : ""
      if (cause && !sentence.includes(cause)) sentence += ` · ${cause}`
      const next = `opencode session export ${session}`
      if ((end.outcome === "failed" || end.outcome === "idle" || end.outcome === "limit") && !sentence.includes(next)) sentence += ` · ${next}`
      items.push({ ts: end.ts, role, sentence, session, card, verb: "end", problem: end.outcome === "failed" || end.outcome === "idle" || end.outcome === "limit", key: `session|${session}` })
      continue
    }
    for (const line of rows) {
      if (line.type === "text" && !showText) continue
      const sentence = lineSpeak(line, showText)
      if (!sentence) continue
      items.push({ ts: line.ts, role: line.role, sentence, session, card: line.card ?? card, verb: line.type, problem: false, key: `line|${line.ts}|${line.type}|${session}` })
    }
  }
  for (const event of events) {
    const verb = String(event.verb ?? "")
    if (["server_started", "server_demoted", "domain_installed", "lease_release_skipped", "inbox_applied"].includes(verb)) continue
    if (verb.startsWith("runner_") && !isProblemActivity(event)) continue
    const session = typeof event.session === "string" ? event.session : ""
    const card = typeof event.record === "string" ? event.record : ""
    if ((session && covered.has(session)) || (card && items.some((item) => item.card === card && item.session && covered.has(item.session)))) {
      if (verb.startsWith("runner_")) continue
    }
    const sentence = speak(event)
    if (!sentence || sentence === verb) continue
    items.push({
      ts: String(event.ts ?? ""), role: String(event.actor ?? ""), sentence, session: session || undefined, card: card || undefined, verb,
      problem: isProblemActivity(event), key: `${event.ts ?? ""}|${verb}|${card}`,
    })
  }
  return items.sort((a, b) => a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)
}

function feedRow(item: FeedItem): string {
  const parsed = Date.parse(item.ts)
  const tip = Number.isFinite(parsed) ? formatUtc(parsed) : ""
  const dataTs = Number.isFinite(parsed) ? ` data-ts="${parsed}"` : ""
  const tone = item.problem ? (String(item.verb).includes("fail") || item.sentence.includes("✗") ? " is-err" : " is-warn") : ""
  const role = item.role
    ? `<button type="button" class="feed-role" data-feed-role="${esc(item.role)}">${esc(item.role)}</button>`
    : ""
  const card = item.card
    ? `<button type="button" class="feed-card" data-feed-card="${esc(item.card)}">${esc(item.card)}</button> `
    : ""
  const sentence = item.session
    ? `<button type="button" class="feed-sentence" data-session="${esc(item.session)}">${esc(item.sentence)}</button>`
    : `<span class="feed-sentence">${esc(item.sentence)}</span>`
  return `<div class="feed-line${tone}" data-event="${esc(item.key)}"><time${dataTs} title="${esc(tip)}">${esc(clock(item.ts))}</time>${role}<span class="feed-body">${card}${sentence}</span></div>`
}

export function renderActivity(
  view: { events?: Record<string, unknown>[]; lines?: ActivityLine[]; truncated?: boolean } | undefined,
  now = 0,
  filter = "all",
  opts?: { newCount?: number; showSystem?: boolean; showText?: boolean; chip?: FeedChip | null; multiDomain?: boolean; domainTitles?: Record<string, string> },
): string {
  const merged = Array.isArray((view as { feed?: FeedItem[] } | undefined)?.feed)
    ? (view as { feed: FeedItem[] }).feed
    : localFeed(view?.events ?? [], view?.lines ?? [], opts?.showText === true)
  const problemCount = merged.filter((item) => feedMatches(item, "problems")).length
  const events = merged.filter((item) => feedMatches(item, filter, opts?.chip))
  const limited = events.length > ACTIVITY_LIMIT
  const shown = limited ? events.slice(0, ACTIVITY_LIMIT) : events
  const chip = (id: string, label: string, badge = 0) => {
    const mark = badge > 0 ? ` <span class="badge">${badge}</span>` : ""
    return `<button type="button" data-activity-filter="${id}" aria-pressed="${filter === id ? "true" : "false"}">${esc(label)}${mark}</button>`
  }
  const extra = opts?.chip
    ? `<button type="button" data-feed-clear>${esc(opts.chip.value)} ✕</button>`
    : ""
  const filters = `<div class="filters" role="group" aria-label="${esc(filtersLabel)}">${chip("all", allLabel)}${chip("you", activityYou)}${chip("agents", activityAgents)}${chip("problems", activityProblems, problemCount)}${extra}</div>`
  const newCount = opts?.newCount ?? 0
  const newPill = newCount > 0
    ? `<button type="button" class="activity-new" data-activity-new>${esc(newEventsLabel(newCount))}</button>`
    : ""
  if (!shown.length) return `${filters}${newPill}${empty("activity")}${flag(view)}`
  const groups = new Map<string, { heading: string; title: string; list: FeedItem[] }>()
  const order: string[] = []
  for (const event of shown) {
    const parsed = Date.parse(event.ts)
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
    return `<section><h2 title="${esc(group.title)}">${esc(group.heading)}</h2>${group.list.map((event) => feedRow(event)).join("")}</section>`
  }).join("")
  const older = view?.truncated || limited
    ? `<button type="button" class="ghost activity-older" data-activity-older>${esc(loadOlderLabel)}</button>`
    : ""
  return filters + newPill + body + older + flag(view)
}

export type SessionDrawer = {
  title: string
  meta: string
  events: { ts: string; sentence: string }[]
  parts?: { type: string; name?: string; text: string }[]
  exportCommand?: string
}

export function renderSessionDrawer(view: SessionDrawer): string {
  const events = view.events.map((line) => `<li><time>${esc(clock(line.ts))}</time> ${esc(line.sentence)}</li>`).join("")
  const parts = view.parts ?? []
  const transcript = parts.length
    ? `<ol>${parts.map((part) => `<li>${esc(part.type === "tool" ? [part.name, part.text].filter(Boolean).join(" ") : part.text)}</li>`).join("")}</ol>`
    : view.exportCommand ? `<p class="quiet"><span class="mono">${esc(view.exportCommand)}</span></p>` : ""
  return `<article class="panel card" role="dialog" aria-modal="true"><div class="drawer-head"><h2 class="title">${esc(view.title)}</h2><button type="button" class="ghost" data-back aria-label="${esc(closeLabel)}">${esc(closeLabel)}</button></div><p class="quiet">${esc(view.meta)}</p><ol>${events}</ol>${transcript}</article>`
}

function tabButton(id: string, label: string, selected: boolean): string {
  return `<button type="button" role="tab" data-tab="${esc(id)}" aria-selected="${selected ? "true" : "false"}">${esc(label)}</button>`
}

function tabPanel(id: string, body: string, selected: boolean): string {
  return `<div role="tabpanel" data-tab-panel="${esc(id)}"${selected ? "" : " hidden"}>${body}</div>`
}

export function renderRecord(record: Record<string, unknown> | undefined): string {
  if (!record) return `<article class="panel">${empty("needs")}</article>`
  const history = Array.isArray(record.history) ? [...record.history as Record<string, unknown>[]].reverse() : []
  const lines = history.map((entry) => {
    const ts = String(entry.ts ?? "")
    const parsed = Date.parse(ts)
    const shown = Number.isFinite(parsed) ? formatUtc(parsed) : esc(ts)
    const title = Number.isFinite(parsed) ? formatUtc(parsed) : ""
    const reason = String(entry.reason ?? "")
    const by = entry.by && typeof entry.by === "object" ? (entry.by as { role?: unknown }).role : ""
    const owner = by === "owner" || reason.startsWith("rejected:")
    const note = reason ? `<span class="${owner ? "owner-note" : ""}">${esc(reason)}</span>` : ""
    return `<li><time title="${esc(title)}">${shown}</time> ${esc(entry.event)} ${note}</li>`
  }).join("")
  const branch = record.branch && typeof record.branch === "object" ? record.branch as Record<string, unknown> : undefined
  const refs = Array.isArray(record.refs) && record.refs.length
    ? `<p class="meta">refs ${(record.refs as unknown[]).map((id) => `<button type="button" class="chip" data-id="${esc(id)}">${esc(id)}</button>`).join(" ")}</p>`
    : ""
  const summary = `${row("kind", record.kind)}${row("status", record.status)}${row("phase", record.phase)}${row("step", record.step)}${row("domain", record.domain)}${row("reason", record.reason)}${row("pending", record.pending, true)}${refs}`
  const spec = row("body", record.body ?? record.spec, true) || `<p class="quiet">${esc(noDetail)}</p>`
  const tasks = Array.isArray(record.tasks)
    ? `<ul>${(record.tasks as Record<string, unknown>[]).map((task) => `<li><button type="button" class="chip" data-id="${esc(task.id)}">${esc(task.id)}</button> ${esc(task.title ?? "")}</li>`).join("")}</ul>`
    : `<p class="quiet">${esc(noDetail)}</p>`
  const evidence = evidenceLine(record.evidence) || evidenceLine(record.last && typeof record.last === "object" ? (record.last as { evidence?: unknown }).evidence : undefined) || `<p class="quiet">${esc(noDetail)}</p>`
  const worktree = branch
    ? `${row("branch", branch.name)}${row("head", branch.head)}${row("ahead", branch.ahead)}${row("merged", branch.merged)}${typeof branch.name === "string" ? copyBlock(`git checkout ${branch.name}`) : ""}`
    : `<p class="quiet">${esc(noDetail)}</p>`
  const hist = `<ol>${lines}</ol>`
  return `<article class="panel card" role="dialog" aria-modal="true"><div class="drawer-head"><p class="idline"><span class="id">${esc(record.id)}</span>${record.kind ? pill("queued", "", kindLabel(String(record.kind))) : ""}${record.status ? pill("in_progress", "", String(record.status)) : ""}</p><button type="button" class="ghost" data-back aria-label="${esc(closeLabel)}">${esc(closeLabel)}</button></div><h2 class="title" title="${titleAttr(record.title)}">${esc(record.title)}</h2><div class="tabs" role="tablist">${tabButton("summary", tabSummary, true)}${tabButton("spec", tabSpec, false)}${tabButton("tasks", tabTasks, false)}${tabButton("evidence", tabEvidence, false)}${tabButton("worktree", tabWorktree, false)}${tabButton("history", tabHistory, false)}</div>${tabPanel("summary", summary, true)}${tabPanel("spec", spec, false)}${tabPanel("tasks", tasks, false)}${tabPanel("evidence", evidence, false)}${tabPanel("worktree", worktree, false)}${tabPanel("history", `<section><h2 class="sr">${esc(historyTitle)}</h2>${hist}</section>`, false)}${replyBlock(commandList(record))}${record.truncated ? `<p class="cut">${esc(listCut)}</p>` : ""}</article>`
}

function shownAmount(value: unknown): string {
  return typeof value === "number" ? countText(value) : asText(value)
}

function kpiTile(label: string, value: string): string {
  return `<div class="kpi"><span class="quiet">${esc(label)}</span><span class="kpi-value">${esc(value)}</span></div>`
}

function renderStats(view: Record<string, unknown> | undefined, since = "7d"): string {
  const rate = shownAmount(view?.tasksPerHour)
  const held = shownAmount(view?.held)
  const requeued = shownAmount(view?.requeued)
  const window = view?.window
  const span = window && typeof window === "object"
    ? statsSpan(formatUtc(Date.parse(String((window as { since?: unknown }).since))), formatUtc(Date.parse(String((window as { until?: unknown }).until))))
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
  const table = newest.length
    ? `<div class="ledger-wrap sr"><table class="ledger"><caption>${esc(latestTitle)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`
    : empty("stats")
  return `${filters}${tiles}<section><h2>${esc(parallelTitle)}</h2>${parallelBody}</section><section><h2>${esc(occupancyTitle)}</h2>${roleBody}</section><section>${table}</section>`
}

const RENDER: Partial<Record<(typeof SCREENS)[number], (view: never, now?: number) => string>> = {
  board: renderBoard,
  failures: renderFailures,
  roadmap: renderRoadmap,
  release: renderRelease,
}

export function renderNav(
  current: string,
  needsCount = 0,
  queuedCount = 0,
  opts?: { domainScreens?: { id: string; title: string }[]; hideProjects?: boolean; domain?: string },
): string {
  const badge = needsCount > 0 ? `<span class="badge">${needsCount}</span>` : ""
  const queued = queuedCount > 0 ? ` <span class="quiet">${esc(queuedCountLabel(queuedCount))}</span>` : ""
  const domainScreens = opts?.domainScreens ?? []
  const domainIds = new Set(domainScreens.map((s) => s.id))
  const btn = (name: string, label: string, cls = "", iconName?: string) => {
    const icon = iconName ? `<span class="nav-ic">${iconMarkup(iconName)}</span>` : (NAV_ICON[name] ? `<span class="nav-ic">${iconMarkup(NAV_ICON[name]!)}</span>` : "")
    const klass = cls ? ` class="${cls}"` : ""
    const domainAttr = opts?.domain && domainIds.has(name) ? ` data-domain-screen="${esc(opts.domain)}:${esc(name)}"` : ""
    return `<button type="button"${klass} data-screen="${esc(name)}"${domainAttr}${name === current ? ` aria-current="page"` : ""}>${icon}<span class="nav-label">${label}${name === "needs" ? queued : ""}</span>${name === "needs" ? badge : ""}</button>`
  }
  const bar = domainScreens.length
    ? `${btn("needs", SCREEN_LABEL.needs)}${btn("activity", SCREEN_LABEL.activity)}`
    : NAV_BAR.map((name) => btn(name, SCREEN_LABEL[name])).join("")
  const moreNames = (NAV_MORE as readonly string[]).filter((name) => !domainIds.has(name) && !(opts?.hideProjects && (name === "roadmap" || name === "release")))
  const homeScreens = domainScreens.filter((s) => s.id === "home")
  const otherScreens = domainScreens.filter((s) => s.id !== "home")
  const domainMore = otherScreens.map((s) => btn(s.id, esc(s.title), "nav-phone")).join("")
  const more = `${btn("stats", SCREEN_LABEL.stats, "nav-phone")}${moreNames.map((name) => btn(name, SCREEN_LABEL[name as (typeof SCREENS)[number]])).join("")}${domainMore}`
  const sheet = `<details class="more"><summary><span class="nav-ic">${iconMarkup("more")}</span><span class="nav-label">${esc(moreLabel)} <span class="caret">${esc(moreCaret)}</span></span></summary><div class="more-panel">${more}</div></details>`
  const desk = (s: { id: string; title: string }) => btn(s.id, esc(s.title), "nav-desk domain-tab")
  const homePhone = homeScreens.map((s) => btn(s.id, esc(s.title), "nav-phone")).join("")
  const homeDesk = homeScreens.map(desk).join("")
  const otherDesk = otherScreens.map(desk).join("")
  return `<nav aria-label="${esc(screensLabel)}">${homePhone}${homeDesk}${bar}${otherDesk}${btn("stats", SCREEN_LABEL.stats, "nav-desk")}${sheet}</nav>`
}

export function renderApp(
  model: { views?: Record<string, unknown>; journal?: string; runner?: { state?: string; why?: string } },
  screen: string,
  now = 0,
  write = false,
  overlay?: InboxOverlay | null,
  refused: Record<string, string> = {},
  dismissedRefused: ReadonlySet<string> = new Set(),
  activityFilter = "all",
  since = "7d",
  needsFilter = "all",
  activityNewCount = 0,
  opts?: {
    showSystem?: boolean
    showText?: boolean
    chip?: FeedChip | null
    runnerOn?: boolean
    multiDomain?: boolean
    domain?: string
    domainScreen?: DomainScreen
    domainRecords?: RecordRow[]
  },
): string {
  const domainsView = model.views?.domains as { items?: DomainInfo[] } | undefined
  const domainItems = Array.isArray(domainsView?.items) ? domainsView.items : []
  const isMulti = opts?.multiDomain ?? domainItems.filter((domain) => domain.scope !== "global").length >= 2
  const domainTitles = Object.fromEntries(domainItems.map((d) => [d.name, d.title]))
  const selectedDomain = opts?.domain ?? domainItems[0]?.name
  const domainInfo = domainItems.find((d) => d.name === selectedDomain)
  const hasProjects = domainItems.some((d) => d.name === "projects")
  const name = SCREENS.includes(screen as (typeof SCREENS)[number]) ? screen as (typeof SCREENS)[number] : screen
  const needsView = model.views?.needs as { items?: Record<string, unknown>[] } | undefined
  const items = Array.isArray(needsView?.items) ? needsView.items : []
  const counts = needsCounts(items, overlay)
  const view = model.views?.[name] as never
  const runnerOn = opts?.runnerOn ?? model.runner?.state === "on"
  const builtins = {
    board: opts?.domainScreen?.builtin === "board" ? renderBoard(model.views?.board as never, now) : undefined,
  }
  let body: string
  if (opts?.domainScreen) {
    body = renderDomainScreen(opts.domainScreen, opts.domainRecords ?? [], builtins)
  } else if (name === "agents") body = empty("agents")
  else if (name === "activity") body = renderActivity(view, now, activityFilter, { newCount: activityNewCount, showText: opts?.showText, chip: opts?.chip, multiDomain: isMulti, domainTitles })
  else if (name === "needs") body = renderNeeds(view, write, overlay, now, refused, dismissedRefused, needsFilter, runnerOn, isMulti, domainTitles)
  else if (name === "stats") body = renderStats(view as Record<string, unknown> | undefined, since)
  else if (name === "board") body = renderBoard(view, now)
  else if (RENDER[name as (typeof SCREENS)[number]]) body = RENDER[name as (typeof SCREENS)[number]]!(view, now)
  else body = empty("needs", runnerOn)
  const label = opts?.domainScreen?.title ?? SCREEN_LABEL[name as (typeof SCREENS)[number]] ?? name
  const countMark = name === "needs" && counts.active > 0 ? ` <span class="n">${counts.active}</span>` : ""
  const oldest = name === "needs" && counts.oldestAgeSeconds !== undefined
    ? `<p class="oldest-meta">${esc(oldestWaitingLine(ago(counts.oldestAgeSeconds)))}</p>`
    : ""
  const { filters, body: main } = pullFilters(body)
  const context = filters ? `<div class="context">${filters}</div>` : ""
  const domainScreens = (isMulti || domainInfo?.scope === "global") && domainInfo ? (domainInfo.screens ?? []).filter((s) => s.id !== "agents").map((s) => ({ id: s.id, title: s.title })) : []
  const nav = renderNav(name, counts.active, counts.queued, { domainScreens, hideProjects: hasProjects && isMulti, domain: selectedDomain })
  if (opts?.domainScreen?.builtin === "home") return nav
  return `${nav}${context}<div class="screen"><h1 class="sr">${esc(label)}${countMark}</h1>${oldest}${main}</div>`
}
