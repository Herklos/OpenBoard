import { useEffect, useState } from "preact/hooks"
import type { LucideIcon } from "lucide-preact"
import { Activity, AlertTriangle, ArrowRightLeft, Check, Clock, Pencil, Play, User, X } from "lucide-preact"
import { connected, getJson, revision } from "./data.ts"
import { countedSentence, eventSentence } from "../event-label.ts"
import { eventLabel, hourBars, problemsLabel, sameActor, shownStat, windowRange } from "./present.ts"
import { Drawer } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import { EmptyState } from "./states.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { Segmented } from "./ui/segmented.tsx"

type Change = { field: string; from: string; to: string }
type Row = {
  ts: string
  day: string
  clock: string
  kind: string
  card: string | null
  title?: string
  outcome?: string
  role?: string
  actor: string
  icon?: string
  summary: string
  eventCount: number
  updates?: number
  changes?: Change[]
  problem?: true
}
type Page = {
  range: string
  filter: string
  summary: { sessions: number; cardsDone: number; mostActiveRole: string | null; perHour: number[] }
  problems: number
  rows: Row[]
  cursor?: string
}

const RANGES = [{ id: "24h", label: "24 h" }, { id: "7d", label: "7 d" }, { id: "30d", label: "30 d" }]
const ROW_ICONS: Record<string, LucideIcon> = {
  rejected: X,
  expired: Clock,
  check: Check,
  failed: AlertTriangle,
  handoff: ArrowRightLeft,
  edit: Pencil,
  person: User,
  runner: Play,
  done: Check,
  session: Activity,
}
const ROW = 64

function RowIcon({ name }: { name: string }) {
  const Icon = ROW_ICONS[name] ?? Activity
  return <Icon size={16} aria-hidden="true" />
}

function readQuery(): { range: string; filter: string; q: string } {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""))
  const range = params.get("range")
  const filter = params.get("filter")
  return {
    range: range === "7d" || range === "30d" ? range : "24h",
    filter: filter === "you" || filter === "agents" || filter === "problems" ? filter : "all",
    q: params.get("q") ?? "",
  }
}

function writeQuery(patch: { range?: string; filter?: string; q?: string }): void {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""))
  params.set("screen", "activity")
  if (patch.range) params.set("range", patch.range)
  if (patch.filter) params.set("filter", patch.filter)
  if (patch.q !== undefined) {
    if (patch.q) params.set("q", patch.q)
    else params.delete("q")
  }
  const next = `#${params.toString()}`
  if (location.hash !== next) location.hash = next
}

function activityPath(query: { range: string; filter: string; q: string }, cursor?: string): string {
  const q = query.q ? `&q=${encodeURIComponent(query.q)}` : ""
  const next = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
  return `/api/activity?range=${query.range}&filter=${query.filter}${q}${next}`
}

export function ActivityScreen() {
  const [query, setQuery] = useState(readQuery())
  const [page, setPage] = useState<Page | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [cursor, setCursor] = useState<string | undefined>()
  const [scroll, setScroll] = useState(0)
  const [open, setOpen] = useState<Row | null>(null)
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    const onHash = () => setQuery(readQuery())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])
  useEffect(() => {
    if (!live) return
    let stop = false
    void getJson(activityPath(query)).then((body) => {
      if (stop) return
      const next = body as Page
      setPage(next)
      setRows(next.rows)
      setCursor(next.cursor)
    }).catch(() => { if (!stop) { setPage(null); setRows([]); setCursor(undefined) } })
    return () => { stop = true }
  }, [query.range, query.filter, query.q, live, tick])
  function loadMore(): void {
    if (!cursor) return
    const nextCursor = cursor
    void getJson(activityPath(query, nextCursor)).then((body) => {
      const next = body as Page
      setRows((current) => [...current, ...next.rows])
      setCursor(next.cursor)
    }).catch(() => {})
  }
  const tokens = query.q.split(/\s+/).filter(Boolean)
  const height = 520
  const span = windowRange(rows.length, scroll, height, ROW)
  const slice = rows.slice(span.start, span.end)
  const bars = hourBars(page?.summary.perHour ?? [])
  const sessions = shownStat(page?.summary.sessions)
  const done = shownStat(page?.summary.cardsDone)
  let lastDay = ""
  return (
    <section>
      <header class="page-head">
        <h1 data-screen-name>Activity</h1>
        <div class="head-controls">
          <Segmented label="Activity filter" value={query.filter} options={[
            { id: "all", label: "All" },
            { id: "you", label: "You" },
            { id: "agents", label: "Agents" },
            { id: "problems", label: problemsLabel(page?.problems) },
          ]} onChange={(id) => writeQuery({ filter: id })} />
          <Segmented label="Range" value={query.range} options={RANGES} onChange={(id) => writeQuery({ range: id })} />
        </div>
      </header>
      <div class="summary">
        <p><span>Sessions</span><strong>{sessions.text}</strong></p>
        <p><span>Cards done</span><strong>{done.text}</strong></p>
        <p><span>Most active role</span><strong>{page?.summary.mostActiveRole ?? "n/a"}</strong></p>
        {bars ? <div class="bars" role="img" aria-label={`Changes per hour: ${bars.map((bar) => bar.count).join(", ")}`}>
          {bars.map((bar, index) => <span key={index} style={{ height: `${bar.height}%` }} title={String(bar.count)} />)}
        </div> : null}
      </div>
      <div class="filters">
        {tokens.map((token) => (
          <button type="button" class="token" key={token} aria-label={`Remove ${token}`} onClick={() => writeQuery({ q: tokens.filter((item) => item !== token).join(" ") })}>{token} ×</button>
        ))}
        <input class="search" type="search" placeholder="Filter by role, card or tag" aria-label="Filter by role, card or tag" value={query.q} onInput={(event) => writeQuery({ q: event.currentTarget.value })} />
      </div>
      <div class="window" style={{ height }} data-activity-rows={rows.length} onScroll={(event) => setScroll(event.currentTarget.scrollTop)}>
        <div style={{ height: span.start * ROW }} />
        <ul class="feed">
          {slice.map((row, index) => {
            const day = row.day !== lastDay ? row.day : ""
            lastDay = row.day
            const runner = row.kind === "runner"
            return (
              <li key={`${row.ts}-${span.start + index}`}>
                {day ? <h2 class="day">{day}</h2> : null}
                <article class="feed-row">
                  <div>
                    {runner && row.eventCount > 1
                      ? <p class="feed-line">{row.icon ? <RowIcon name={row.icon} /> : null} {countedSentence(eventSentence({ sentence: row.summary }), row.eventCount)}</p>
                      : <p class="feed-line">{row.icon ? <RowIcon name={row.icon} /> : null} <time>{row.clock}</time> <span>{row.actor}</span> {row.card ? <IdChip id={row.card} /> : null} <strong>{row.title}</strong> <span>{row.summary}</span> {row.outcome ? <Pill kind={row.outcome} /> : null} {sameActor(row.actor, row.role) ? null : <span>{row.role}</span>}</p>}
                    {!runner || row.eventCount <= 1 ? <p class="feed-sub">{row.updates && row.updates > 1 ? <span class="chip">{row.updates} updates</span> : null} {(row.changes ?? []).map((change) => <span key={change.field}>{change.field} {change.from} → {change.to}</span>)} <button type="button" class="linkish" onClick={() => setOpen(row)}>{eventLabel(row.eventCount)}</button></p> : null}
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
        <div style={{ height: Math.max(0, rows.length - span.end) * ROW }} />
      </div>
      {cursor ? <button type="button" class="btn" onClick={loadMore}>Load more</button> : null}
      {rows.length === 0 ? <p class="empty">Nothing here</p> : null}
      {rows.length === 0 ? <EmptyState kind="activity" /> : null}
      {open ? (
        <Drawer title={open.card ?? open.actor} onClose={() => setOpen(null)}>
          <header class="drawer-head"><h2>{open.card ?? open.actor}</h2><Button label="Close" icon={X} iconOnly onClick={() => setOpen(null)} /></header>
          <div class="drawer-body"><p>{open.summary}</p></div>
        </Drawer>
      ) : null}
    </section>
  )
}
