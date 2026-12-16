import type { Board } from "../store.ts"
import { decisionsView, signalsView } from "../views.ts"
import { inlineParts } from "./app/model.ts"
import { ago, readOnlyReason } from "./text.ts"

const TABS = [["new", "New"], ["progress", "In progress"], ["shipped", "Shipped"], ["closed", "Closed"]] as const
const FILTERS = [["", "All", "all"], ["needs", "Needs you", "needs"], ["decided", "Decided", "decided"], ["superseded", "Superseded", "superseded"]] as const
const REASONS = ["Not planned", "Out of scope", "Won't fix"]
const FACE: Record<string, string> = { new: "New", progress: "In progress", shipped: "Shipped", closed: "Not planned", needs: "Needs you", decided: "Decided", superseded: "Superseded", open: "Open" }

function esc(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : "&quot;"))
}

function icon(kind: string): string {
  const path = kind === "feedback" ? "M4 3h8l3 3v9H4z" : kind === "risk" ? "M9 2 16 15H2z" : "M9 2a4 4 0 0 1 2 7v1H7V9a4 4 0 0 1 2-7z"
  return `<svg width="16" height="16" viewBox="0 0 18 18" aria-label="${esc(kind)}"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>`
}

function md(text: string): string {
  return text.split("\n").map((row) => `<p>${inlineParts(row).map((part) => {
    const body = esc(part.text)
    return part.kind === "code" ? `<code>${body}</code>` : part.kind === "strong" ? `<strong>${body}</strong>` : part.kind === "em" ? `<em>${body}</em>` : body
  }).join("")}</p>`).join("")
}

export function signalsPage(board: Board, now: Date, search: URLSearchParams, write: boolean): { error: "invalid" } | { html: string; selected: string } {
  const status = search.get("status") || "new"
  const view = signalsView(board, now, status)
  if ("error" in view) return view
  const narrow = search.get("narrow") === "1"
  const picked = search.get("selected") ?? ""
  const item = view.items.find((row) => row.id === picked) ?? (narrow ? undefined : view.items[0])
  const mode = search.get("mode") ?? ""
  const kind = search.get("kind") === "epic" ? "epic" : "task"
  const blocked = !write || item?.status === "closed"
  const blockTitle = !write ? readOnlyReason : item?.status === "closed" ? "This signal is closed." : ""
  const driver = item?.statusDrivenBy
  const follow = item && driver && item.status !== "closed" && item.status !== "new"
    ? `Status follows ${driver}: ${driver} is ${item.status === "shipped" ? "done" : "running"}, so this signal is ${FACE[item.status]}.`
    : ""
  const detailOn = Boolean(item) && (!narrow || picked === item!.id)
  const tabs = TABS.map(([id, label]) => `<button type="button" data-status="${id}" aria-pressed="${status === id}">${label} ${view.counts[id]}</button>`).join("")
  const list = view.items.length
    ? `<ul class="rows">${view.items.map((row) => `<li><button type="button" class="row signal-row" data-id="${esc(row.id)}"${item && row.id === item.id ? " aria-current=\"true\"" : ""}><span class="signal-main">${icon(row.kind)}<span class="idchip">${esc(row.id)}</span><span class="row-title">${esc(row.title)}</span></span><span class="row-meta">${esc(row.kind)} · ${esc(row.domain ?? "board")} · ${esc(ago(row.age))}</span></button></li>`).join("")}</ul>`
    : `<div class="empty-state"><p>${status === "new" ? "No new signals. Agents and people file ideas, feedback and risks here." : `No signals are ${TABS.find(([id]) => id === status)?.[1]}.`}</p>${status === "new" ? `<button type="button" class="btn btn-accent" data-new-signal${write ? "" : " disabled"} title="${esc(write ? "New signal" : readOnlyReason)}">New signal</button>` : ""}</div>`
  const body = item ? board.records().find((row) => row.id === item.id)?.body ?? "" : ""
  const article = detailOn && item ? `<article data-signal-detail>${narrow ? `<button type="button" class="back-home" data-back>Back</button>` : ""}<header class="signal-head">${icon(item.kind)}<span class="idchip">${esc(item.id)}</span><span class="pill ${item.status === "closed" ? "pill-neutral" : item.status === "shipped" ? "pill-ok" : "pill-accent"}">${FACE[item.status]}</span></header><h2>${esc(item.title)}</h2><p class="meta">${esc(item.kind)} · ${esc(item.domain ?? "board")} · ${esc(ago(item.age))}${item.note ? ` · ${esc(item.note)}` : ""}</p>${follow ? `<div class="callout"><p>${esc(follow)}</p><button type="button" class="linkish" data-open="${esc(driver!)}">Open ${esc(driver!)}</button></div>` : `<p class="dash-box">No task yet.</p>`}${body ? `<div class="signal-body">${md(body)}</div>` : ""}<div class="triage"><button type="button" class="btn btn-accent" data-create-task${blocked ? " disabled" : ""} title="${esc(blockTitle || "Create task C")}">Create task C</button><span class="pop-anchor"><button type="button" class="btn btn-ghost" data-decline${blocked ? " disabled" : ""} title="${esc(blockTitle || "Decline D")}">Decline D</button>${mode === "decline" && !blocked ? `<form class="pop" data-decline-form><fieldset><legend>Reason</legend>${REASONS.map((entry) => `<label><input type="radio" name="reason" value="${esc(entry)}"${entry === REASONS[0] ? " checked" : ""}/> ${esc(entry)}</label>`).join("")}</fieldset><label class="field">Note<input data-decline-text name="note"/></label><button type="submit" class="btn btn-accent" data-decline-submit>Decline</button></form>` : ""}</span></div></article>` : ""
  const dialog = mode === "create" && item && !blocked ? `<div class="dialog-back"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="create-title"><h2 id="create-title">Create from ${esc(item.id)}</h2><form data-create-form><div class="segmented" role="group" aria-label="Kind">${[["task", "Task"], ["epic", "Epic"]].map(([id, label]) => `<button type="button" data-kind="${id}" aria-pressed="${kind === id}">${label}</button>`).join("")}</div><label class="field">Title<input data-create-title name="title" value="${esc(item.title)}"/></label><div class="actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="submit" class="btn btn-accent" data-create-submit>Create</button></div></form></div></div>` : ""
  return { html: `<div class="status-tabs" role="group" aria-label="Signal status">${tabs}</div><div class="signal-split"${detailOn && narrow ? " data-detail=\"on\"" : ""}><div class="signal-list">${list}</div>${article}</div>${dialog}`, selected: item?.id ?? "" }
}

export function decisionsPage(board: Board, search: URLSearchParams): { error: "invalid" } | { html: string } {
  const status = search.get("status") || ""
  const view = decisionsView(board, status || null)
  if ("error" in view) return view
  const chips = FILTERS.map(([id, label, count]) => `<button type="button" data-decision-filter data-filter="${id}" aria-pressed="${status === id}">${label} ${view.counts[count]}</button>`).join("")
  const table = view.items.length
    ? `<table class="decisions"><colgroup><col style="width:50%"/><col style="width:18%"/><col style="width:14%"/><col style="width:18%"/></colgroup><thead><tr><th>Decision</th><th>Status</th><th>From</th><th>Date</th></tr></thead><tbody>${view.items.map((row) => `<tr tabindex="0" data-id="${esc(row.id)}"><td>${esc(row.title)}</td><td>${esc(FACE[row.status] ?? row.status)}</td><td>${esc(row.from ?? "")}</td><td>${esc(row.date)}</td></tr>`).join("")}</tbody></table>`
    : `<p class="empty-state">No decisions yet.</p>`
  return { html: `<div class="chips" role="group" aria-label="Decision status">${chips}</div>${table}<p class="meta">Decided records never change: a new decision supersedes them.</p>` }
}
