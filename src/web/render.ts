import { inlineMarkdown, markdown } from "./markdown.ts"
import {
  ACTION_TEXT, RECORD, COLUMN_LABEL, EMPTY, HOME, KIND_KEYS, SCREEN_LABEL, ago, actionVerb, allLabel, approvalType, blockedType,
  blockersTitle, cancelLabel, clearRejectedHint, closeLabel, composerBodyHint, composerFileAnother, composerParentRemoved, composerQueued, composerReadOnly, composerRemoveParent, composerSubmit, composerTitleError, copyLabel, decideHint, doneStep, driftBanner, emptyNeeds, filtersLabel, formatUtc, kindLabel, listCut, localDayHeading, localDayKey, localDayTitle, modelLabel,
  ACTIVITY_LIMIT, loadOlderLabel, newEventsLabel, newLabel, needsApplies, needsRecommended, needsSameCause, noteRequired, nothingHereYet, openSessionLabel, readOnlyNewTitle, oldestWaitingLine, progressLabel, questionType, queuedCountLabel, refusedLine, relativeFromTs, remedyLead, remedyTitle, replyLead, replyTitle, rejectedStatusLine, screensLabel, showMore, showMoreLabel,
  stalledNoWriter, statusLive, statusOffline, statusStopped, takingLonger, todoStep, toastExpired, toastQueued, toastRefused, unknownDate, unknownWhen, unreadableLine, upCommand, waitingChip, STATE_TEXT,
} from "./text.ts"
import type { FeedItem, FeedStep } from "./feed.ts"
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

export type JumpItem = { id: string; title: string; actor?: string; record?: string; text?: string }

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
  const card = item?.querySelector("[data-id]")
  if (card) { card.click(); return }
  item?.querySelector("[data-session]")?.click()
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
  return items.filter((item) => `${item.id} ${item.title} ${item.actor ?? ""} ${item.text ?? ""}`.toLowerCase().includes(needle)).slice(0, 40)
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

export function needTypeOf(item: Record<string, unknown>): "approval" | "question" | "blocked" {
  if (item.gate === true) return "approval"
  if (item.seen && (item.seen as { phase?: unknown }).phase !== "held" && item.requeueable === true) return "question"
  if (item.requeueable === true || (typeof item.blocked === "string" && item.blocked)) return "blocked"
  if (item.seen) return "approval"
  return "question"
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
  if (state === "token missing") return "No token"
  if (state === "token invalid") return "Link expired"
  return state
}

export function renderStatusPill(opts: {
  severity: string
  label: string
  key?: string
  detail?: string
  command?: string
  rejected?: { id: string; reason: string; target?: string }[]
  write?: boolean
  follow?: { detail?: string; command?: string }[]
}): string {
  const cls = opts.severity === "live" ? "live"
    : opts.severity === "reconnecting" || opts.severity === "offline" ? "reconnecting"
    : opts.severity === "stopped" || opts.severity === "drift" ? "stopped"
    : "missing"
  const detail = opts.detail ? `<p class="banner-text">${esc(opts.detail)}</p>` : ""
  const reasons = opts.rejected?.length
    ? `<ul class="status-reasons">${opts.rejected.map(({ id, reason, target }) =>
        `<li><strong>${esc(id)}</strong><span>${esc(reason)}</span>${opts.write && target ? `<button type="button" class="ghost" data-status-requeue="${esc(target)}">${esc(actionVerb("requeue"))}</button>` : ""}</li>`).join("")}</ul>`
    : ""
  const command = opts.command ? copyBlock(opts.command) : ""
  const follow = (opts.follow ?? []).map((item) => `${item.detail ? `<p class="banner-text">${esc(item.detail)}</p>` : ""}${item.command ? copyBlock(item.command) : ""}`).join("")
  const icon = cls === "live" ? '<span class="live-dot" aria-hidden="true"></span>' : statusIcon(cls)
  return `<details class="status-pill banner is-${cls}" data-status="${esc(opts.key ?? opts.severity)}"><summary aria-label="${esc(opts.label)}">${icon}<span class="banner-text sr" role="status" aria-live="polite">${esc(opts.label)}</span></summary><div class="status-menu">${detail}${command}${reasons}${follow}</div></details>`
}

export function renderShellStatus(opts: {
  state: string
  when?: string
  refused?: { id: string; reason: string; target?: string }[]
  write?: boolean
  drift?: { installed: string; current: string }
}): string {
  const entry = STATE_TEXT[opts.state] ?? { text: opts.state, command: "" }
  const text = entry.text.replaceAll("{when}", opts.when || unknownWhen)
  const connection = opts.state === "journal stopped" ? "stopped" : opts.state === "live" || opts.state === "reconnecting" ? opts.state : "auth"
  const refused = opts.refused ?? []
  const severity = connection !== "live" ? connection : refused.length ? "rejected" : opts.drift ? "drift" : "live"
  const label = severity === "rejected" ? `${refused.length} rejected` : severity === "drift" ? "Plugin drift" : statusLabel(opts.state)
  const follow = [
    ...(refused.length ? [{ command: clearRejectedHint }] : []),
    ...(opts.drift ? [{ detail: `Installed ${opts.drift.installed}, CLI ${opts.drift.current}.`, command: "openboard doctor --fix" }] : []),
  ]
  return renderStatusPill({
    severity, key: "connection", label, detail: text + (entry.after ? ` ${entry.after}` : ""), command: entry.command,
    rejected: refused.length ? refused : undefined, write: opts.write, follow,
  })
}

export function renderBanner(state: string, when = "", extra?: { refused?: { id: string; reason: string; target?: string }[]; write?: boolean; drift?: { installed: string; current: string } }): string {
  return renderShellStatus({ state, when, ...extra })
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

function ageTime(ageSeconds: number, now: number): string {
  const ts = now ? now - ageSeconds * 1000 : 0
  const label = esc(ago(ageSeconds))
  if (!ts) return label
  return `<time data-ts="${ts}" title="${esc(formatUtc(ts))}">${label}</time>`
}

export function cardArticle(card: Record<string, unknown>, column: string, hidden: boolean, now = 0): string {
  return `<article class="card record-card-row is-${esc(column)}"${hidden ? " hidden" : ""}>${recordLead(card, column, "row", now)}</article>`
}

export function renderHomeNeed(item: Record<string, unknown>): string {
  return `<article class="card record-card-row home-need">${recordLead(item, "needs_you", "row", 0)}</article>`
}

const RECORD_STATES: Record<string, Record<string, string>> = {
  epic: { queued: "Planning", in_progress: "Active", held: "At risk", done: "Done" },
  spec: { queued: "Draft", in_review: "In review", needs_you: "In review", approved: "Approved" },
  task: { queued: "Ready", in_progress: "Running", held: "Held", in_review: "In review", done: "Done" },
  release: { queued: "Draft", needs_you: "Ready", done: "Published" },
}

function recordLead(item: Record<string, unknown>, column: string, density: "row" | "card" | "drawer", now: number, chips = ""): string {
  const title = typeof item.title === "string" && item.title.trim()
    ? (density === "drawer" ? htmlEscape(neutralize(item.title, false)) : esc(item.title))
    : `<span class="chip">${RECORD.missingTitle}</span>`
  const id = esc(item.id)
  const heading = density === "drawer" ? "h2" : "h3"
  const age = typeof item.ageSeconds === "number" ? ageTime(item.ageSeconds, now) : ""
  const spec = columnMeta(column)
  const kind = item.kind === "spec_row" ? "spec" : String(item.kind ?? "")
  const known = Object.hasOwn(RECORD_STATES, kind) ? RECORD_STATES[kind] : undefined
  const label = column === "needs_you" && density !== "drawer"
    ? { approval: approvalType, blocked: blockedType, question: questionType }[needTypeOf(item)]
    : known?.[item.status === "approved" && kind === "spec" ? "approved" : column] ?? spec.label
  const reason = (cardList(item.openDependsOn).length ? waitingChip(cardList(item.openDependsOn).join(", ")) : "") || item.blocked || item.reason || (density === "drawer" && String(item.phase).includes("lease expired") ? item.phase : "") || (density === "row" && column === "needs_you" ? item.summary || item.decision : "") || (column === "needs_you"
    ? RECORD[needTypeOf(item)]
    : item.step ? `Step ${item.step}` : "")
  const criteria = cardList(item.acceptance).length
  const risks = cardList(item.risks).length
  const cost = cardObject(item.usage).cost_usd
  const meta = metaLine([esc(item.owner_role ?? item.role), criteria ? counted(criteria, "criterion", "criteria") : "", risks ? counted(risks, "risk") : "", typeof cost === "number" ? `$${cost.toFixed(2)}` : ""])
  return `<header class="record-head"><code class="id">${id}</code><${heading} class="title"${density === "drawer" ? ' id="record-title"' : ""}>${density === "drawer" ? title : `<a class="card-open" href="#record=${encodeURIComponent(String(item.id ?? ""))}" data-id="${id}" title="${titleAttr(item.title)}">${title}</a>`}</${heading}>${age ? `<span class="age">${age}</span>` : ""}</header><div class="record-status">${pill(column, spec.icon, label)}${reason ? `<span class="record-reason">${inlineMarkdown(escapeProse(reason))}</span>` : ""}${density === "row" ? meta : ""}</div>${density === "row" || (!meta && !chips) ? "" : `<div class="record-meta">${meta}${chips}</div>`}`
}

function cardObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {}
}

function cardList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function counted(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`
}

function cardItems(items: unknown[], format: (item: unknown) => string): string {
  const lines = items.map(format).filter(Boolean)
  return lines.length ? `<ul>${lines.map((line) => `<li>${line}</li>`).join("")}</ul>` : ""
}

function recordBody(record: Record<string, unknown>, drawer = false): string {
  const inline = (value: unknown) => inlineMarkdown(escapeProse(value))
  const heading = drawer ? "h3" : "h4"
  const section = (label: string, body: string) =>
    body ? `<section class="record-section"><${heading}>${label}</${heading}>${body}</section>` : ""
  const scope = cardObject(record.scope)
  const evidence = cardObject(record.evidence ?? cardObject(record.last).evidence)
  const progress = cardObject(record.progress)
  const files = cardList(evidence.files)
  const fileCount = Number(evidence.file_count ?? files.length)
  const branch = cardObject(record.branch).name
  const notes = [record.body || record.spec, record.legacyAcceptance, record.notes]
    .filter((text): text is string => typeof text === "string" && Boolean(text.trim())).join("\n\n")
  const fields = [
    section(RECORD.goal, record.goal ? `<p class="record-goal${record.kind === "task" ? " task-goal" : ""}">${inline(record.goal)}</p>` : ""),
    section(RECORD.acceptance, cardItems(cardList(record.acceptance), (item) => {
      const { state, text } = cardObject(item)
      return text ? `<span class="record-criterion">${record.kind === "task" && state ? `<span class="chip">${esc(state)}</span> ` : ""}${inline(text)}</span>` : ""
    })),
    section(RECORD.scope, section(RECORD.in, cardItems(cardList(scope.in), inline)) + section(RECORD.out, cardItems(cardList(scope.out), inline))),
    section(RECORD.risks, cardItems(cardList(record.risks), (item) => {
      const { text, level } = cardObject(item)
      return text ? `${level ? `<span class="chip">${esc(level)}</span> ` : ""}${inline(text)}` : ""
    })),
    section(RECORD.dependencies, cardItems(cardList(record.depends_on), (id) => recordLink(id))),
    section(RECORD.progress, typeof progress.done === "number" && typeof progress.total === "number" && progress.total > 0
      ? `<progress value="${progress.done}" max="${progress.total}" aria-label="${RECORD.completedSpecs}"></progress> ${progress.done}/${progress.total}` : ""),
    section(RECORD.included, cardItems(cardList(record.included), (item) => {
      const { id, title, status, state } = cardObject(item)
      return id ? `${recordLink(id)} ${esc(title)} ${esc(status ?? state)}` : ""
    })),
    section(RECORD.files, fileCount > 0 ? `<p>${counted(fileCount, "file")}</p>${cardItems(files.slice(0, 10), (file) => esc(cardObject(file).path))}` : ""),
    section(RECORD.branch, branch ? `<p><code>${esc(branch)}</code></p>` : ""),
  ].join("")
  if (!notes) return fields
  const legacy = !fields ? `<span class="chip">${RECORD.unstructured}</span>` : ""
  const scroll = drawer && notes.split(/\r?\n/).length > 40 ? " long-notes" : ""
  const escapedNotes = drawer ? htmlEscape(neutralize(notes, true)) : escapeProse(notes)
  return fields + section(RECORD.notes, `${legacy}<div class="record-notes${scroll}"${scroll ? ' tabindex="0"' : ""}>${markdown(escapedNotes)}</div>`)
}

function recordLink(id: unknown): string {
  return `<a class="chip" href="#record=${encodeURIComponent(String(id))}" data-id="${esc(id)}">${esc(id)}</a>`
}

function recordEvidence(record: Record<string, unknown>): string {
  const raw = record.evidence ?? cardObject(record.last).evidence
  const evidence = cardObject(raw)
  const tests = cardObject(evidence.tests)
  const verdict = cardObject(evidence.verdict)
  const files = evidence.file_count ?? cardList(evidence.files).length
  const usage = cardObject(record.usage)
  const labels = [
    verdict.result ? [verdict.by, verdict.result].filter(Boolean).join(" ") : "",
    typeof verdict.minors === "number" && verdict.minors > 0 ? counted(verdict.minors, "minor") : "",
    typeof tests.total === "number" && typeof tests.passed === "number" ? `${tests.passed}/${tests.total} tests` : "",
    typeof files === "number" && files > 0 ? counted(files, "file") : "",
    typeof evidence.check === "string" ? [evidence.check, typeof evidence.exit_code === "number" ? `exit code ${evidence.exit_code}` : ""].filter(Boolean).join(" · ") : "",
    ...cardList(evidence.checks).map((check) => {
      const { name, result } = cardObject(check)
      return name ? [name, result].filter(Boolean).join(" · ") : ""
    }),
    typeof usage.tokens === "number" ? counted(usage.tokens, "token") : "",
    typeof raw === "string" ? raw : "",
  ].filter(Boolean)
  return labels.length ? `<p class="evidence">${labels.map((label) => `<span class="chip">${esc(label)}</span>`).join("")}</p>` : ""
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

function decisionForm(item: Record<string, unknown>, drawer: boolean): string {
  const seen = item.seen && typeof item.seen === "object" ? item.seen as { phase?: unknown; step?: unknown; pendingHash?: unknown } : undefined
  const gate = item.gate === true
  const approve = item.kind === "release" ? RECORD.approveRelease : ACTION_TEXT.approve
  if (!gate && item.requeueable !== true) return ""
  if (gate && !seen) return ""
  const target = `data-target="${esc(item.id)}"`
  const attrs = seen ? `${target} data-phase="${esc(seen.phase)}" data-step="${esc(seen.step)}" data-hash="${esc(seen.pendingHash)}"` : target
  const noteId = `note-error-${drawer ? "drawer-" : ""}${esc(item.id)}`
  const radioName = `decide-action-${esc(item.id)}`
  const radios: string[] = []
  const buttons: string[] = []
  if (gate && seen) {
    radios.push(`<input type="radio" name="${radioName}" value="approve">`)
    radios.push(`<input type="radio" name="${radioName}" value="reject">`)
    buttons.push(`<button type="button" class="primary" aria-label="${esc(needsRecommended(approve))}" data-act="approve" ${attrs}>${approve}</button>`)
    buttons.push(`<button type="button" class="ghost" data-add-note>${ACTION_TEXT.addNote}</button>`)
    buttons.push(`<button type="button" class="ghost danger" data-act="reject" ${attrs}>${ACTION_TEXT.reject}</button>`)
  }
  if (item.requeueable === true) {
    radios.push(`<input type="radio" name="${radioName}" value="requeue">`)
    buttons.push(`<button type="button" class="${gate ? "ghost" : "primary"}"${gate ? "" : ` aria-label="${esc(needsRecommended(ACTION_TEXT.requeue))}"`} data-act="requeue" ${target}>${ACTION_TEXT.requeue}</button>`)
  }
  return `<form data-decide><div hidden>${radios.join("")}</div><label class="field" data-note-field hidden>${ACTION_TEXT.note}<textarea data-note data-draft="note:${esc(item.id)}" rows="3" aria-label="${esc(ACTION_TEXT.note)}" aria-describedby="${noteId}"></textarea></label><p class="field-error" id="${noteId}" data-note-error hidden></p><p class="field-error" data-decide-hint hidden>${esc(decideHint)}</p><div class="actions">${buttons.join("")}</div></form>`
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
  const body = `<span aria-hidden="true">+</span> <span class="label">${esc(newLabel)}</span>`
  if (!write) {
    return `<button type="button" class="primary" data-compose-open disabled title="${esc(readOnlyNewTitle)}" aria-label="${esc(readOnlyNewTitle)}">${body}</button>`
  }
  return `<button type="button" class="primary" data-compose-open aria-label="${esc(newLabel)}">${body}</button>`
}

export function renderComposer(write: boolean): string {
  const readonly = write ? "" : `<p class="quiet" data-compose-readonly>${esc(composerReadOnly)}</p>`
  return `<dialog id="composer" class="composer composer-drawer" aria-labelledby="composer-title"><form data-file method="dialog" class="composer-card" novalidate><div class="composer-head"><h2 id="composer-title" data-compose-title>${esc(newLabel)}</h2><button type="button" class="ghost" data-compose-close aria-label="${esc(closeLabel)}">${esc(closeLabel)}</button></div><div class="composer-body"><div class="compose-parent" data-compose-parent hidden><span></span><button type="button" class="ghost" data-parent-remove aria-label="${esc(composerRemoveParent)}">${iconMarkup("x")}</button></div><p class="quiet" data-parent-note role="status" hidden>${esc(composerParentRemoved)}</p><label class="field">${ACTION_TEXT.kind}<select name="kind"></select></label><label class="field">${esc(ACTION_TEXT.title)} <input name="title" data-draft="file:title" required maxlength="200" aria-describedby="title-count title-error"><span class="count" id="title-count" data-count="title">0/200</span></label><p class="field-error" id="title-error" data-compose-title-error hidden>${esc(composerTitleError)}</p><label class="field">${esc(ACTION_TEXT.body)} <textarea name="body" data-draft="file:body" rows="6" maxlength="8000" aria-describedby="body-count body-hint"></textarea><span class="count" id="body-count" data-count="body">0/8000</span></label><p class="composer-hint" id="body-hint">${esc(composerBodyHint)}</p>${readonly}<p class="field-error" data-compose-error hidden></p></div><div class="composer-success" data-compose-success hidden><p>${esc(composerQueued)}</p><p data-compose-queued-line></p><p class="quiet" data-compose-queued-name></p><div class="actions"><button type="button" class="primary" data-compose-open-id hidden></button><button type="button" class="ghost" data-compose-another>${esc(composerFileAnother)}</button><button type="button" class="ghost" data-compose-close>${esc(closeLabel)}</button></div></div><div class="composer-actions" data-compose-actions><button type="submit" class="primary" data-compose-submit disabled>${esc(composerSubmit)}</button></div></form></dialog>`
}

export function needsCounts(items: Record<string, unknown>[], overlay?: InboxOverlay | null, ids?: string[]): { active: number; queued: number; oldestAgeSeconds?: number } {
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
  return { active: ids ? ids.filter((id) => !queuedIds.has(id)).length : active, queued: queuedIds.size, ...(oldestAgeSeconds !== undefined ? { oldestAgeSeconds } : {}) }
}

function blockerList(blockers: unknown[], item: Record<string, unknown>, now: number, full = false): string {
  const lines = blockers.map((blocker) => {
    const { kind, cause = blocker, since, ref, unblock } = cardObject(blocker)
    if (typeof cause !== "string" || !cause.trim()) return ""
    const stamp = Date.parse(String(since ?? item.sinceUtc ?? ""))
    const seconds = Number.isFinite(stamp) && now ? Math.max(0, (now - stamp) / 1000) : item.ageSeconds
    const age = typeof seconds === "number" ? ageTime(seconds, now) : ""
    const hint = cardObject(unblock).hint
    return `<li class="record-blocker"><span class="chip">${esc(kind ?? "other")}</span><span class="blocker-cause">${inlineMarkdown(escapeProse(cause))}</span>${age}${full && ref ? recordLink(ref) : ""}${full && hint ? `<span>${esc(hint)}</span>` : ""}</li>`
  }).join("")
  return lines ? `<ul class="need-blockers">${lines}</ul>` : ""
}

function recordActions(item: Record<string, unknown>, ids: string[], write: boolean, drawer = false): string {
  const options = cardList(item.options).map(cardObject).slice(0, 3)
  if (item.sameAsHash && !Array.isArray(item.options)) {
    if (item.gate) options.push({ id: "approve", label: ACTION_TEXT.approve }, { id: "reject", label: ACTION_TEXT.reject })
    if (item.requeueable) options.push({ id: "requeue", label: ACTION_TEXT.requeue })
  }
  if (drawer && !write) return replyBlock(commandList(item))
  if (!write) return openRecordAction(item.id)
  if (!options.length && !Array.isArray(item.options)) {
    const form = decisionForm(item, drawer)
    if (form) return form
  }
  if (!options.length) return drawer ? "" : openRecordAction(item.id)
  const hash = item.sameAsHash ?? cardObject(item.seen).pendingHash
  const applies = ids.length > 1 ? needsApplies(ids) : ""
  const buttons = options.map(({ id, label, recommended, needs_note }, index) => {
    const primary = recommended || (index === 0 && !options.some((option) => option.recommended))
    return `<button type="button" class="${primary ? "primary" : "ghost"}" data-act="choose" data-option="${esc(id)}"${needs_note ? " data-needs-note" : ""} data-target="${esc(item.id)}" data-hash="${esc(hash)}"${primary ? ` aria-label="${esc(needsRecommended(String(label)))}"` : ""}>${esc(label)}</button>`
  }).join("")
  const note = options.some(({ id, needs_note }) => id === "reject" || id === "requeue" || needs_note)
    ? `<label class="field" data-note-field hidden>${ACTION_TEXT.note}<textarea data-note data-draft="note:${esc(item.id)}" rows="2"></textarea></label>`
    : ""
  return `${note}${applies ? `<span data-applies hidden>${esc(applies)}</span>` : ""}<div class="actions">${buttons}</div>`
}

function openRecordAction(id: unknown): string {
  return `<div class="actions"><button type="button" class="primary" data-id="${esc(id)}">${RECORD.open}</button></div>`
}

function needsTypeFilters(items: Record<string, unknown>[], active: string): string {
  const counts = { approval: 0, question: 0, blocked: 0 }
  for (const item of items) counts[needTypeOf(item)]++
  const total = items.length
  const chip = (id: string, label: string, n: number) =>
    `<button type="button" data-needs-filter="${id}" aria-pressed="${active === id ? "true" : "false"}">${esc(label)} <span class="n">${n}</span></button>`
  return `<div class="filters" role="group" aria-label="${esc(filtersLabel)}">${chip("all", allLabel, total)}${counts.approval ? chip("approval", approvalType, counts.approval) : ""}${counts.question ? chip("question", questionType, counts.question) : ""}${counts.blocked ? chip("blocked", blockedType, counts.blocked) : ""}</div>`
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
  if (!items.some((item) => needTypeOf(item) === typeFilter)) typeFilter = "all"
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
    const ids = [id, ...(Array.isArray(item.sameAs) ? item.sameAs.map(String) : [])]
    const queued = ids.map((member) => byTarget.get(member)).find((row) => row?.state === "queued")
    const blockers = cardList(item.blockers)
    const overlayRefused = byTarget.get(id)?.state === "refused" ? byTarget.get(id)! : undefined
    const localReason = refused[id]
    const reason = localReason
      ?? (overlayRefused?.error?.message ? String(overlayRefused.error.message) : "")
    const depositAt = queued ? (queued.depositedAt ?? (now - queued.ageMs)) : 0
    const clock = queued?.depositedAt != null ? queued.depositedAt + queued.ageMs : now
    const stalled = Boolean(queued && isQueuedStalled(depositAt, clock, writerAlive))
    const classes = ["card", "is-needs_you", queued ? "is-queued" : "", stalled ? "is-stalled" : ""].filter(Boolean).join(" ")
    const reply = queued
      ? queuedRow(queued, queued.targetId ?? id, writerAlive, now)
      : item.kind === "runner" ? replyBlock(commandList(item)) : recordActions(item, ids, write)
    const banner = !queued && reason ? refusedBanner(reason, id) : ""
    const domain = typeof item.domain === "string" ? item.domain : ""
    const chip = multiDomain && domain ? renderDomainChip(domain, domainTitles[domain]) : ""
    const summary = item.summary || item.decision
    const group = ids.length > 1 ? `<span class="chip">${esc(needsSameCause(ids))}</span>` : ""
    const commands = !write && item.kind !== "runner" ? replyBlock(cardList(item.options).length
      ? cardList(item.options).map((option) => `openboard choose ${item.id} ${cardObject(option).id}`) : commandList(item)) : ""
    const body = recordBody(item) + blockerList(blockers.slice(3), item, now, true) + commands
    const details = `<details class="record-details" data-need="${esc(id)}"${body ? "" : " data-measure hidden"}><summary>${RECORD.details}</summary>${body}</details>`
    return `<article class="${classes}" data-need="${esc(id)}">${banner}
${recordLead(item, "needs_you", "card", now, group)}
${chip}
<div class="record-preview">${summary ? `<p class="record-summary">${inlineMarkdown(escapeProse(summary))}</p>` : ""}
${blockerList(blockers.slice(0, 3), item, now)}${details}</div>
<div class="record-card-end">${recordEvidence(item)}${reply}</div>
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
  return SYSTEM_VERBS.has(verb) || (verb.startsWith("runner_") && verb !== "runner_fallback")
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

const RUNNER_FOLD = new Set(["runner_suspended", "runner_resumed", "runner_fallback"])

function activityClock(ts: string, now: number): string {
  const parsed = Date.parse(ts)
  if (!Number.isFinite(parsed)) return ""
  if (now > parsed && now - parsed < 60 * 60 * 1000) return `${Math.floor((now - parsed) / 60000)}m`
  const d = new Date(parsed)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

function plainTimes(ts: string): string {
  const parsed = Date.parse(ts)
  if (!Number.isFinite(parsed)) return ts
  const d = new Date(parsed)
  const p = (n: number) => String(n).padStart(2, "0")
  const local = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} local`
  return `${local} · ${new Date(parsed).toISOString()}`
}

type OutcomeKind = "running" | "held" | "limit" | "failed" | "done"

function outcomeKind(item: FeedItem): OutcomeKind {
  const verb = item.verb ?? ""
  const text = `${verb} ${item.sentence}`.toLowerCase()
  if (verb === "running" || verb === "claimed") return "running"
  if (verb === "held" || verb === "blocked") return "held"
  if (/\blimit\b/.test(text)) return "limit"
  if (item.problem || verb === "failed" || verb === "error" || verb === "runner_refused" || verb === "runner_stopped" || (verb === "end" && (text.includes("failed") || text.includes("idle")))) return "failed"
  return "done"
}

function outcomeWord(item: FeedItem): string {
  const kind = outcomeKind(item)
  if (kind === "failed" && /\bidle\b/i.test(`${item.verb ?? ""} ${item.sentence}`)) return "idle"
  return kind
}

const OUTCOME_ICON: Record<OutcomeKind, string> = { running: "play", held: "pause", limit: "gauge", failed: "x", done: "check" }
const OUTCOME_COLOR: Record<OutcomeKind, string> = { running: "accent", held: "warn", limit: "info", failed: "danger", done: "ok" }



function feedSentence(item: FeedItem): string {
  const card = item.card ?? ""
  if (!card) return item.sentence
  if (item.sentence === card) return ""
  if (item.sentence.startsWith(`${card} `) || item.sentence.startsWith(`${card}·`) || item.sentence.startsWith(`${card} ·`))
    return item.sentence.slice(card.length).replace(/^[\s·]+/, "")
  return item.sentence
}

function summaryText(item: FeedItem): string {
  let text = feedSentence(item)
  const card = item.card ?? ""
  if (card && (text.startsWith(`${card} `) || text.startsWith(`${card}:`) || text.startsWith(`${card}·`))) text = text.slice(card.length).replace(/^[\s·:]+/, "")
  return text.replace(/^(held|failed|done|running|claimed|limit|idle)\s*:\s*/i, "")
}

function stepHtml(step: FeedStep, verb = step.verb ?? ""): string {
  const parsed = Date.parse(step.ts)
  const d = new Date(parsed)
  const p = (n: number) => String(n).padStart(2, "0")
  const clock = Number.isFinite(parsed) ? `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` : step.ts
  const role = step.role ? `<button type="button" data-feed-role="${esc(step.role)}">${esc(step.role)}</button>` : ""
  const bits = [step.model, step.tokens, step.duration].filter(Boolean).map((bit) => `<span class="n">${esc(bit)}</span>`).join("")
  const mark = verb ? ` data-verb="${esc(verb)}"` : ""
  return `<li${mark}><time>${esc(clock)}</time>${role}${bits}<span>${esc(step.sentence)}</span><span class="when">${esc(plainTimes(step.ts))}</span></li>`
}

function groupRow(item: FeedItem, now: number): string {
  const kind = outcomeKind(item)
  const summary = summaryText(item)
  const title = item.title || summary
  const role = item.role ? `<button type="button" class="chip" data-feed-role="${esc(item.role)}">${esc(item.role)}</button>` : ""
  const card = item.card ? `<button type="button" class="chip" data-feed-card="${esc(item.card)}">${esc(item.card)}</button>` : ""
  const session = item.session ? `<button type="button" data-session="${esc(item.session)}">${openSessionLabel}</button>` : ""
  const steps = (item.steps?.length ? item.steps : [{ ts: item.ts, role: item.role, sentence: summary || item.sentence }]).map((step) => stepHtml(step)).join("")
  const shown = esc(summary)
  return `<details class="act-group" data-event="${esc(item.key)}"><summary><span class="ic is-${kind}" style="color:var(--${OUTCOME_COLOR[kind]})">${iconMarkup(OUTCOME_ICON[kind])}</span><span class="mid">${card}${role}<span class="ttl">${esc(title)}</span><span class="out">${esc(outcomeWord(item))}</span></span><time class="t">${esc(activityClock(item.ts, now))}</time><span class="sum" title="${shown}">${shown}</span></summary><div class="act-detail">${session}<ol class="act-steps">${steps}</ol></div></details>`
}

function chipOk(item: FeedItem, chip?: FeedChip | null): boolean {
  if (!chip) return true
  if (chip.kind === "role") return item.role === chip.value
  return (item.card ?? "") === chip.value
}

function runnerBlock(items: FeedItem[]): string {
  const label = `${items.length} runner event${items.length === 1 ? "" : "s"}`
  const steps = items.map((item) => stepHtml({ ts: item.ts, role: item.role, sentence: item.sentence }, item.verb ?? "")).join("")
  return `<details class="act-runner" style="color:var(--ink-3)" data-event="runner|${esc(items[0]!.key)}"><summary>${esc(label)}</summary><ol class="act-steps" style="grid-column:1/-1">${steps}</ol></details>`
}

export function activityBody(
  merged: FeedItem[],
  view: { truncated?: boolean } | undefined,
  now: number,
  filter: string,
  opts?: { newCount?: number; chip?: FeedChip | null },
): string {
  const problems = filter === "problems" || filter === "failures"
  const folded = merged.filter((item) => RUNNER_FOLD.has(item.verb ?? "") && chipOk(item, opts?.chip) && (!problems || item.problem))
  const events = merged.filter((item) => !RUNNER_FOLD.has(item.verb ?? "") && feedMatches(item, filter, opts?.chip))
  const limited = events.length > ACTIVITY_LIMIT
  const shown = limited ? events.slice(0, ACTIVITY_LIMIT) : events
  const token = problems ? "problems" : opts?.chip?.value
  const extra = token ? `<button type="button" data-feed-clear>${esc(token)} ✕</button>` : ""
  const filters = `<div class="filters" role="group" aria-label="Filter by role or card"><input type="text" data-activity-query placeholder="Filter by role or card" aria-label="Filter by role or card">${extra}</div>`
  const newCount = opts?.newCount ?? 0
  const newPill = newCount > 0
    ? `<button type="button" class="activity-new" data-activity-new>${esc(newEventsLabel(newCount))}</button>`
    : ""
  const blocks: { ts: string; html: string }[] = shown.map((item) => ({ ts: item.ts, html: groupRow(item, now) }))
  const byDay = new Map<string, FeedItem[]>()
  for (const item of folded) {
    const parsed = Date.parse(item.ts)
    const key = Number.isFinite(parsed) ? localDayKey(parsed) : unknownDate
    const list = byDay.get(key) ?? []
    list.push(item)
    byDay.set(key, list)
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)
    blocks.push({ ts: list[0]!.ts, html: runnerBlock(list) })
  }
  blocks.sort((a, b) => a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)
  if (!blocks.length) return `${filters}${newPill}${empty("activity")}${flag(view)}`
  const groups = new Map<string, { heading: string; title: string; html: string[] }>()
  const order: string[] = []
  for (const block of blocks) {
    const parsed = Date.parse(block.ts)
    const key = Number.isFinite(parsed) ? localDayKey(parsed) : unknownDate
    let group = groups.get(key)
    if (!group) {
      group = {
        heading: Number.isFinite(parsed) ? localDayHeading(parsed, now || parsed) : unknownDate,
        title: Number.isFinite(parsed) ? localDayTitle(parsed) : "",
        html: [],
      }
      groups.set(key, group)
      order.push(key)
    }
    group.html.push(block.html)
  }
  const body = order.map((key) => {
    const group = groups.get(key)!
    return `<section class="act-day"><h2>${esc(group.heading)} <span class="sr">${esc(group.title)}</span></h2>${group.html.join("")}</section>`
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
  const events = view.events.map((line) => {
    const at = new Date(line.ts)
    const time = Number.isFinite(at.getTime()) ? at.toLocaleTimeString("en-GB") : line.ts
    return `<li><time>${esc(time)}</time> ${esc(line.sentence)}</li>`
  }).join("")
  const parts = view.parts ?? []
  const transcript = parts.length
    ? `<ol>${parts.map((part) => `<li>${esc(part.type === "tool" ? [part.name, part.text].filter(Boolean).join(" ") : part.text)}</li>`).join("")}</ol>`
    : view.exportCommand ? `<p class="quiet"><span class="mono">${esc(view.exportCommand)}</span></p>` : ""
  return `<article class="panel card" role="dialog" aria-modal="true"><div class="drawer-head"><h2 class="title">${esc(view.title)}</h2><button type="button" class="ghost" data-back aria-label="${esc(closeLabel)}">${esc(closeLabel)}</button></div><p class="quiet">${esc(view.meta)}</p><ol>${events}</ol>${transcript}</article>`
}

export function renderRecord(record: Record<string, unknown> | undefined, write = false, now = 0): string {
  if (!record) return `<article class="panel">${empty("needs")}</article>`
  const history = cardList(record.history).map(cardObject).reverse()
  const milestones = new Set(["claimed", "advanced", "held", "accepted", "rejected", "verdict"])
  const lines = history.filter((entry) => milestones.has(String(entry.event)))
  const steps = cardList(record.steps)
  const stepCount = typeof record.stepCount === "number" ? record.stepCount : steps.length
  const trail = lines.length || stepCount ? `<details class="record-history"><summary>${RECORD.history}</summary><ol>${lines.map((entry) => {
    const ts = Date.parse(String(entry.ts ?? ""))
    const event = entry.event === "accepted" || entry.event === "rejected" ? `verdict · ${entry.event}` : entry.event
    return `<li>${Number.isFinite(ts) ? `<time>${esc(formatUtc(ts))}</time> ` : ""}${esc(event)} ${esc(entry.reason)}</li>`
  }).join("")}</ol>${steps.length ? `<details><summary>${counted(stepCount, "step")}</summary>${cardItems(steps, esc)}</details>` : stepCount ? `<p>${counted(stepCount, "step")}</p>` : ""}</details>` : ""
  const column = String(record.column ?? (record.gate ? "needs_you" : "queued"))
  const actions = record.kind === "epic" || (record.kind === "task" && record.phase !== "held")
    ? "" : recordActions(record, [String(record.id), ...cardList(record.sameAs).map(String)], write, true)
  const summary = record.summary || record.pending
  return `<article class="panel card record-drawer"><div class="drawer-head"><button type="button" class="ghost" data-back>${esc(closeLabel)}</button></div>
${recordLead(record, column, "drawer", now)}
${summary ? `<p class="record-drawer-summary">${inlineMarkdown(escapeProse(summary))}</p>` : ""}
${blockerList(cardList(record.blockers), record, now, true)}
${recordBody(record, true)}${recordEvidence(record)}
${actions ? `<div class="record-actions">${actions}</div>` : ""}
${trail}${record.truncated ? `<p class="cut">${esc(listCut)}</p>` : ""}</article>`
}

const RENDER: Partial<Record<(typeof SCREENS)[number], (view: never, now?: number) => string>> = {
  board: renderBoard,
  failures: renderFailures,
  roadmap: renderRoadmap,
  release: renderRelease,
}

export type NavTab = { screen: string; label: string }

export function isPinnedNavTab(tab: NavTab): boolean {
  return tab.screen === "home" || tab.label === HOME.title
}

export function navOverflowOrder<T extends NavTab>(tabs: readonly T[]): T[] {
  return tabs.filter((tab) => !isPinnedNavTab(tab))
}

export function selectNavOverflow<T extends NavTab>(tabs: readonly T[], overflowCount: number): { stay: T[]; overflow: T[] } {
  const candidates = navOverflowOrder(tabs)
  const n = Math.max(0, Math.min(Math.floor(overflowCount) || 0, candidates.length))
  const overflow = candidates.slice(candidates.length - n)
  const leaving = new Set<T>(overflow)
  return { stay: tabs.filter((tab) => !leaving.has(tab)), overflow }
}

export function renderNeedsButton(): string {
  const label = SCREEN_LABEL.needs
  return `<button type="button" data-screen="needs" aria-label="${label}" title="${label}">${iconMarkup("inbox")}<span class="needs-label">${label}</span><span class="needs-badge" aria-hidden="true"></span></button>`
}

export function renderNav(
  current: string,
  opts?: { domainScreens?: { id: string; title: string }[]; domain?: string },
): string {
  const btn = (name: string, label: string, domain = "") => {
    const domainAttr = domain ? ` data-domain-screen="${esc(domain)}:${esc(name)}"` : ""
    const currentAttr = name === current ? ' aria-current="page"' : ""
    return `<button type="button" data-screen="${esc(name)}"${domainAttr}${currentAttr}>${esc(label)}</button>`
  }
  const iconBtn = (name: "home" | "activity" | "stats") => {
    const label = name === "home" ? HOME.title : SCREEN_LABEL[name]
    const currentAttr = name === current ? ' aria-current="page"' : ""
    const phone = name === "home" ? ' class="phone-nav"' : ""
    return `<button type="button"${phone} data-screen="${name}" aria-label="${esc(label)}" title="${esc(label)}"${currentAttr}>${iconMarkup(NAV_ICON[name])}</button>`
  }
  const tabs = opts?.domainScreens?.map(({ id, title }) => btn(id, title, opts.domain)).join("")
    ?? btn("board", SCREEN_LABEL.board)
  const utility = (["home", "activity", "stats"] as const).map(iconBtn).join("")
  return `<nav aria-label="${esc(screensLabel)}">${tabs}<div class="utility-links">${utility}</div></nav>`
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
    domain?: string
    domainScreen?: DomainScreen
    domainRecords?: RecordRow[]
  },
): string {
  const domainsView = model.views?.domains as { items?: DomainInfo[] } | undefined
  const domainItems = Array.isArray(domainsView?.items) ? domainsView.items : []
  const isMulti = domainItems.filter((domain) => domain.scope !== "global").length >= 2
  const domainTitles = Object.fromEntries(domainItems.map((d) => [d.name, d.title]))
  const selectedDomain = opts?.domain ?? domainItems[0]?.name
  const domainInfo = domainItems.find((d) => d.name === selectedDomain)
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
  else if (name === "activity") body = activityBody(Array.isArray((view as { feed?: FeedItem[] } | undefined)?.feed) ? (view as { feed: FeedItem[] }).feed : [], view, now, activityFilter, { newCount: activityNewCount, chip: opts?.chip })
  else if (name === "needs") body = renderNeeds(view, write, overlay, now, refused, dismissedRefused, needsFilter, runnerOn, isMulti, domainTitles)
  else if (name === "stats") body = view && typeof view === "object" && typeof (view as { html?: unknown }).html === "string" ? (view as { html: string }).html : empty("stats")
  else if (name === "board") body = renderBoard(view, now)
  else if (RENDER[name as (typeof SCREENS)[number]]) body = RENDER[name as (typeof SCREENS)[number]]!(view, now)
  else body = empty("needs", runnerOn)
  const label = opts?.domainScreen?.title ?? SCREEN_LABEL[name as (typeof SCREENS)[number]] ?? name
  const countMark = name === "needs" && counts.active > 0 ? ` <span class="n">${counts.active}</span>` : ""
  const waiting = counts.oldestAgeSeconds === undefined ? "" : oldestWaitingLine(ago(counts.oldestAgeSeconds))
  const queued = counts.queued ? queuedCountLabel(counts.queued) : ""
  const oldest = name === "needs" && (waiting || queued)
    ? `<p class="oldest-meta">${esc([waiting, queued].filter(Boolean).join(" · "))}</p>`
    : ""
  const { filters, body: main } = pullFilters(body)
  const context = filters ? `<div class="context">${filters}</div>` : ""
  const domainScreens = domainInfo?.screens?.filter((s) => s.id !== "agents" && s.id !== "needs")
  const nav = renderNav(name, { domainScreens, domain: selectedDomain })
  if (opts?.domainScreen?.builtin === "home") return nav
  return `${nav}${context}<div class="screen"><h1 class="sr">${esc(label)}${countMark}</h1>${oldest}${main}</div>`
}
