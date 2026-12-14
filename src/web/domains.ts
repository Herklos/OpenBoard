import { cardArticle } from "./render.ts"
import type { DomainScreen } from "../config.ts"
import { canonicalDomain, COLUMN_LABEL, kindLabel } from "./text.ts"

const esc = (value: unknown) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export type { DomainScreen }

export type DomainInfo = {
  name: string
  scope?: "global" | "domain"
  title: string
  icon?: string
  owns?: string[]
  screens?: DomainScreen[]
  default_new?: string
  badge: number
}

export function resolveNew(
  domains: DomainInfo[], name: string, screen?: string, filter?: string,
  open?: { id: string; kind: string; parent?: string }, last?: string,
) {
  const domain = domains.find((item) => item.name === name)
  const preset = domain?.screens?.find((item) => item.id === screen)
  const global = domain?.scope === "global" || ["needs", "activity", "stats", "agents"].includes(screen ?? "")
  const owner = (kind?: string) => domains.find((item) => kind && item.owns?.includes(kind))
  const child = !global && open ? preset?.new?.child_of?.[open.kind] : undefined
  const parent = open && child && owner(child) ? child === open.kind ? open.parent : open.id : undefined
  const kind = [child, ...(global ? [] : [filter, preset?.new?.kind, domain?.default_new]), last, global ? "spec_row" : undefined]
    .find((kind) => owner(kind)) ?? domains.find((item) => item.owns?.length)?.owns?.[0] ?? "spec_row"
  return { kind, domain: owner(kind)?.name, parent }
}

export type RecordRow = {
  id: string
  title: string
  kind: string
  status: string
  column: string
  step?: string
  role?: string | null
  refs?: string[]
  domain?: string | null
  untrusted?: boolean
  fields?: Record<string, unknown>
}

const TITLE_MAX = 2000
const titleAttr = (value: unknown) => esc(String(value ?? "").slice(0, TITLE_MAX))

function columnLabel(id: string): string {
  return COLUMN_LABEL[id]?.label ?? id
}

export function domainLabel(name: string, title?: string): string {
  const canonical = canonicalDomain(name)
  return title?.trim() || (canonical.charAt(0).toUpperCase() + canonical.slice(1))
}

export function globalHome(domains: DomainInfo[]): { name: string; id: string } | undefined {
  const domain = domains.find((item) => item.scope === "global" && item.screens?.some((row) => row.builtin === "home"))
  const id = domain?.screens?.find((row) => row.builtin === "home")?.id
  return domain && id ? { name: domain.name, id } : undefined
}

export function homeHref(home: { name: string; id: string }): string {
  return `#${new URLSearchParams({ domain: home.name, dscreen: home.id })}`
}

export function renderDomainSwitcher(domains: DomainInfo[], current: string): string {
  if (!domains.length) return ""
  const active = domains.find((d) => d.name === current) ?? domains[0]!
  const badge = (n: number) => n > 0 ? `<span class="badge">${n}</span>` : ""
  if (domains.length === 1) return renderDomainChip(active.name, active.title)
  const options = domains.map((d) => {
    const selected = d.name === active.name
    return `<button type="button" role="menuitemradio" data-domain="${esc(d.name)}" aria-checked="${selected ? "true" : "false"}">${esc(domainLabel(d.name, d.title))}${badge(d.badge)}</button>`
  }).join("")
  const label = esc(domainLabel(active.name, active.title))
  return `<details class="domain-switch" data-domain-switch>
  <summary aria-haspopup="menu" aria-label="${label}"><span class="domain-switch-label">${label}</span><span class="caret" aria-hidden="true">▾</span></summary>
  <div class="domain-menu" role="menu">${options}</div>
</details>`
}

export function renderDomainChip(name: string, title?: string): string {
  return `<span class="domain-chip" data-domain-chip="${esc(name)}">${esc(domainLabel(name, title))}</span>`
}

function rowMeta(row: RecordRow): string {
  const parts = [
    kindLabel(row.kind),
    row.status,
    row.column ? columnLabel(row.column) : "",
    row.role ?? "",
    row.step ?? "",
  ].filter(Boolean)
  return parts.map((p) => esc(String(p))).join(" · ")
}

export function renderRecordsList(rows: RecordRow[], emptyText = "Nothing here yet."): string {
  if (!rows.length) return `<p class="empty">${esc(emptyText)}</p>`
  const items = rows.map((row) => `<li class="record-row">${cardArticle(row, row.column, false)}</li>`).join("")
  return `<ul class="record-list dense">${items}</ul>`
}

export function renderRecordsBoard(rows: RecordRow[], columns?: string[]): string {
  const ids = columns?.length ? columns : ["queued", "in_progress", "in_review", "needs_you", "done", "held", "failed"]
  const by = new Map<string, RecordRow[]>()
  for (const id of ids) by.set(id, [])
  for (const row of rows) {
    const col = by.has(row.column) ? row.column : ids[0]!
    by.get(col)!.push(row)
  }
  const cols = ids.map((id) => {
    const cards = by.get(id) ?? []
    const body = cards.length
      ? cards.map((row) => cardArticle(row, id, false)).join("")
      : `<p class="empty col-empty">${esc("—")}</p>`
    return `<details class="col" open><summary>${esc(columnLabel(id))} <span class="n">${cards.length}</span></summary><div class="col-body">${body}</div></details>`
  }).join("")
  return `<div class="cols domain-board">${cols}</div>`
}

export function renderRecordsTimeline(rows: RecordRow[]): string {
  if (!rows.length) return `<p class="empty">${esc("Nothing here yet.")}</p>`
  const sorted = [...rows].sort((a, b) => {
    const da = String(a.fields?.date ?? a.fields?.order ?? "")
    const db = String(b.fields?.date ?? b.fields?.order ?? "")
    if (da && db && da !== db) return da < db ? -1 : 1
    const ka = ["roadmap_phase", "epic", "milestone"].indexOf(a.kind)
    const kb = ["roadmap_phase", "epic", "milestone"].indexOf(b.kind)
    if (ka !== kb && ka >= 0 && kb >= 0) return ka - kb
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  const items = sorted.map((row) => {
    const when = row.fields?.date ? esc(String(row.fields.date)) : ""
    return `<li class="timeline-item">
  <div class="timeline-mark" aria-hidden="true"></div>
  <div class="timeline-body">
    <button type="button" class="chip" data-id="${esc(row.id)}">${esc(row.id)}</button>
    <div class="record-body">
      <span class="title" title="${titleAttr(row.title)}">${esc(row.title)}</span>
      <span class="meta">${rowMeta(row)}${when ? ` · ${when}` : ""}</span>
    </div>
  </div>
</li>`
  }).join("")
  return `<ol class="timeline">${items}</ol>`
}

export function renderDomainScreen(
  screen: DomainScreen,
  rows: RecordRow[],
  builtins?: { board?: string },
): string {
  if (screen.builtin === "board" && builtins?.board) return builtins.board
  if (screen.builtin === "home") return ""
  if (screen.layout === "board") return renderRecordsBoard(rows, screen.columns)
  if (screen.layout === "timeline") return renderRecordsTimeline(rows)
  return renderRecordsList(rows)
}
