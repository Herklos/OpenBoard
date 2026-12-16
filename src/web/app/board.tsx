import { AlertCircle, AlertTriangle, FileText, GitBranch, Pencil, Play, Search, Square } from "lucide-preact"
import type { LucideIcon } from "lucide-preact"
import { useEffect, useState } from "preact/hooks"
import { formatCost, stepChip } from "../../text.ts"
import { connected, getJson, openId, revision, routeKey } from "./data.ts"
import { ageText, BOARD_COLUMNS, kindChips, metaLine, pillKind, placeColumn, type BoardItem } from "./present.ts"
import { readBoardQuery, withBoardQuery } from "./route.ts"
import { EmptyState } from "./states.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { Segmented } from "./ui/segmented.tsx"

type Card = {
  id: string
  type: string
  title: string
  stage: string
  steps: { done: number; total: number; current: string }
  state: string
  reason?: string
  area?: string
  crumb?: { epic?: string }
  badges: { kind: string; text: string }[]
  who?: string
  since?: string
  cost: { usd: number; partial?: true } | null
}
type Column = { stage: string; cards: Card[] }
type Payload = { columns: Column[]; offscreen: { failed: number; cancelled: number; columns: Column[] }; counts: Record<string, number>; total: number }

const STAGES: [string, string][] = [["draft", "Draft"], ["ready", "Ready"], ["running", "Running"], ["review", "Review"], ["needs_you", "Needs you"], ["done", "Done"]]
const TYPE_ICON: Record<string, LucideIcon> = {
  Epic: GitBranch, Spec: FileText, Feature: Square, Bug: AlertTriangle, Incident: AlertCircle,
  Chore: Pencil, Spike: Search, Deploy: Play, Release: GitBranch,
}
const SCOPES: [string, string][] = [["all", "All"], ["features", "Features"], ["bugs", "Bugs"], ["ops", "Ops"]]

function money(cost: Card["cost"]): string {
  if (!cost) return "no cost yet"
  const text = formatCost(cost.usd)
  return cost.partial ? `at least ${text}` : text
}

function jump(q: string): string | null {
  return /^#?([A-Za-z]+-\d+)$/.exec(q.trim())?.[1] ?? null
}

function tone(stage: string): string {
  if (stage === "needs_you") return "warn"
  if (stage === "review") return "info"
  if (stage === "failed" || stage === "cancelled") return "danger"
  if (stage === "done") return "ok"
  if (stage === "running") return "accent"
  return "neutral"
}

function labelOf(stage: string): string {
  return stage === "failed" ? "Failed" : stage === "cancelled" ? "Cancelled" : (STAGES.find(([id]) => id === stage)?.[1] ?? stage)
}

export function BoardScreen({ title }: { title: string }) {
  const [payload, setPayload] = useState<Payload | null>(null)
  const [items, setItems] = useState<BoardItem[]>([])
  const [kind, setKind] = useState("all")
  const [query, setQuery] = useState(() => readBoardQuery(location.hash))
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [off, setOff] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    const sync = () => setQuery(readBoardQuery(location.hash))
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  useEffect(() => {
    if (!live) return
    let stop = false
    const q = query.q ? `&q=${encodeURIComponent(query.q)}` : ""
    void getJson(`/api/board?scope=${query.scope}${q}`).then((body) => { if (!stop) setPayload(body as Payload) }).catch(() => { if (!stop) setPayload(null) })
    return () => { stop = true }
  }, [routeKey.value, live, tick, query.scope, query.q])
  useEffect(() => {
    if (!live) return
    let stop = false
    void getJson("/api/view/records").then((body) => {
      if (stop) return
      const rows = (body as { items?: BoardItem[] }).items ?? []
      setItems(rows)
    }).catch(() => { if (!stop) setItems([]) })
    return () => { stop = true }
  }, [routeKey.value, live, tick])
  useEffect(() => {
    const id = jump(query.q)
    const cards = payload ? [...payload.columns, ...payload.offscreen.columns].flatMap((column) => column.cards) : []
    const card = id ? cards.find((item) => item.id.toLowerCase() === id.toLowerCase()) : undefined
    if (card) openId.value = card.id
  }, [payload, query.q])
  const write = (scope: string, q: string) => {
    const next = withBoardQuery(location.hash, scope, q)
    if (location.hash !== next) location.hash = next
    else setQuery(readBoardQuery(next))
  }
  const columns = payload?.columns ?? []
  const needs = columns.find((column) => column.stage === "needs_you")?.cards.length ?? 0
  const selected = picked ?? (needs > 0 ? "needs_you" : "draft")
  const shown = columns.reduce((sum, column) => sum + column.cards.length, 0)
  const filtered = query.q.trim().length > 0
  const hidden = payload?.offscreen
  const parts = [["Failed", hidden?.failed ?? 0], ["Cancelled", hidden?.cancelled ?? 0]].filter(([, count]) => Number(count) > 0)
  const offText = parts.length ? `Off screen: ${parts.map(([name, count]) => `${name} ${count}`).join(", ")}` : "Nothing"
  const visible = [...columns, ...(off ? hidden?.columns ?? [] : [])]
  const chips = kindChips(items)
  const active = chips.some((chip) => chip.id === kind) ? kind : "all"
  const kindShown = items.filter((item) => active === "all" || item.kind === active)
  return (
    <>
    <section>
      {title || chips.length > 1 ? <header class="page-head">
        {title ? <h1 data-screen-name>{title}</h1> : null}
        {chips.length > 1 ? <Segmented label="Kind" value={active} options={chips.map((chip) => ({ id: chip.id, label: chip.label }))} onChange={setKind} /> : null}
      </header> : null}
      {items.length === 0 ? <EmptyState kind="board" /> : null}
      <div class="board-cols">
        {BOARD_COLUMNS.map((column) => {
          const cards = kindShown.filter((item) => placeColumn(item) === column.id)
          return (
            <section class="column" key={column.id} aria-label={column.label}>
              <h2>{column.label} <span class="count">{cards.length}</span></h2>
              {cards.length === 0 ? <p class="empty">Nothing here</p> : cards.map((card) => (
                <button type="button" class="bcard" key={card.id} aria-label={`${card.id} ${card.title ?? ""}`} onClick={() => { openId.value = card.id }}>
                  <span class="bcard-top"><IdChip id={card.id} /><Pill kind={pillKind(card)} /></span>
                  <span class="bcard-title">{card.title}</span>
                  <span class="bcard-meta">{metaLine(card)}</span>
                </button>
              ))}
            </section>
          )
        })}
      </div>
    </section>
    <section data-board>
      <header class="page-head"><h1 data-screen-name>{title}</h1></header>
      <div class="board-tools" data-board-tools>
        <input data-board-search class="search" placeholder="Filter by title, ID or tag" value={query.q} onInput={(event) => write(query.scope, (event.currentTarget as HTMLInputElement).value)} />
        <div role="radiogroup" aria-label="Scope" class="scope">
          {SCOPES.map(([id, label]) => <button type="button" role="radio" data-scope={id} aria-checked={query.scope === id ? "true" : "false"} onClick={() => write(id, query.q)}>{label} {payload?.counts[id] ?? 0}</button>)}
        </div>
      </div>
      <div class="board-line">
        <p>{filtered ? `${shown} of ${payload?.total ?? shown} cards` : `${shown} cards · Done for the last 7 days`}</p>
        {filtered ? <button type="button" data-board-clear onClick={() => write(query.scope, "")}>Clear</button> : null}
        <button type="button" data-offscreen onClick={() => setOff((value) => !value)}>{offText}</button>
      </div>
      <div class="col-switch" data-col-switch role="group" aria-label="Column">
        {STAGES.map(([id, label]) => <button type="button" data-col={id} aria-pressed={selected === id ? "true" : "false"} onClick={() => setPicked(id)}>{label} {columns.find((column) => column.stage === id)?.cards.length ?? 0}</button>)}
      </div>
      {payload && shown + (hidden?.failed ?? 0) + (hidden?.cancelled ?? 0) === 0 ? <EmptyState kind="board" /> : null}
      <div class="board-wrap">
        <div class="board-scroll" data-board-scroll role="region" aria-label="Board columns, scroll horizontally" tabIndex={0}>
          {visible.map((column) => {
            const label = labelOf(column.stage)
            const on = selected === column.stage ? " is-on" : ""
            if (!column.cards.length && !open[column.stage]) {
              return <button type="button" class={`bcol-fold${on}`} data-stage={column.stage} key={column.stage} onClick={() => setOpen({ ...open, [column.stage]: true })}><span>{label}</span><span>0</span></button>
            }
            return (
              <section class={`bcol${on}`} data-stage={column.stage} key={column.stage} aria-label={label}>
                <h2>{label} <span class="count">{column.cards.length}</span></h2>
                {column.cards.length ? column.cards.map((card) => <CardView key={card.id} card={card} />) : <p class="empty">Nothing here</p>}
              </section>
            )
          })}
        </div>
        <div class="board-fade" aria-hidden="true" />
      </div>
    </section>
    </>
  )
}

function CardView({ card }: { card: Card }) {
  const meta = [card.area, card.crumb?.epic].filter(Boolean).join(" · ")
  const when = card.since ? ageText(Math.max(0, Math.round((Date.now() - Date.parse(card.since)) / 1000))) : ""
  const steps = card.steps
  const chip = stepChip(steps.current, card.state)
  const Icon = TYPE_ICON[card.type] ?? Square
  return (
    <button type="button" class="bcard" onClick={() => { openId.value = card.id }}>
      <span class="type-tile" aria-label={card.type}><Icon size={14} aria-hidden="true" /></span>
      <span class="bcard-top"><IdChip id={card.id} /></span>
      <span class="bcard-title">{card.title}</span>
      {meta ? <span class="bcard-meta">{card.area ? <span class="area-sq" aria-hidden="true" /> : null}{meta}</span> : null}
      {steps.total ? <span class="step-pipe">{Array.from({ length: steps.total }, (_, index) => {
        const current = index === steps.done && steps.done < steps.total && chip
        return <span key={index} class={current ? "step-now" : "step-dot"}>{current ? chip : index < steps.done ? "✓" : "○"}</span>
      })}</span> : null}
      <span class={`pill pill-${tone(card.stage)}`}>{card.state}</span>
      {card.reason ? <span class="bcard-reason">{card.reason}</span> : null}
      {card.badges.map((badge) => <span key={badge.kind} class={badge.kind === "blocked" ? "badge badge-blocked" : "badge"}>{badge.text}</span>)}
      <span class="bcard-foot"><span>{[card.who, when].filter(Boolean).join(" · ")}</span><span class="bcard-cost" title={card.cost ? undefined : "No cost reported yet"}>{money(card.cost)}</span></span>
    </button>
  )
}
