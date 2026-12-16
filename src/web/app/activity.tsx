import { useEffect, useState } from "preact/hooks"
import { formatCost, countPhrase } from "../../text.ts"
import { connected, getJson, go, openId, revision } from "./data.ts"
import { formatHash, hashParams } from "./route.ts"
import { noteDrawerOpener } from "./ui/drawer.tsx"
import { activityVerb, dayHeading, eventLabel, hourAxis, hourChart, lastActivityCopy, problemsLabel, sessionsCaption, toolFold } from "./present.ts"
import { Button } from "./ui/button.tsx"
import { Card } from "./ui/card.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { Segmented } from "./ui/segmented.tsx"

type Change = { field: string; from: string; to: string }
type Who = { kind: "agent" | "you" | "system"; name: string }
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
  summary: string
  eventCount: number
  updates?: number
  changes?: Change[]
  problem?: true
  who?: Who
  verb?: string
  pill?: { code: string; label: string }
  reason?: string
  events?: number
  tools?: { total: number; byName: Record<string, number> }
  signal?: string
  costUsd?: number
}
type Day = { day: string; items: number; costUsd: number }
type Summary = {
  sessions: number
  cardsDone: number
  mostActiveRole: string | null
  perHour: number[]
  mostlyRole?: string | null
  cardsAdvanced?: number
  waitingOnYou?: number
  costUsd?: number
  hours?: { count: number; minutes: number }[]
  peak?: { hour: number; minutes: number }
  lastActivityAt?: string
}
type Page = {
  range: string
  filter: string
  summary: Summary
  problems: number
  days?: Day[]
  rows: Row[]
  cursor?: string
}

const RANGES = [{ id: "24h", label: "24 h" }, { id: "7d", label: "7 d" }, { id: "30d", label: "30 d" }]

function readQuery(): { range: string; filter: string; q: string } {
  const params = hashParams(location.hash)
  const range = params.get("range")
  const filter = params.get("filter")
  return {
    range: range === "7d" || range === "30d" ? range : "24h",
    filter: filter === "you" || filter === "agents" || filter === "problems" ? filter : "all",
    q: params.get("q") ?? "",
  }
}

function writeQuery(patch: { range?: string; filter?: string; q?: string }): void {
  const params = hashParams(location.hash)
  params.delete("screen")
  if (patch.range) params.set("range", patch.range)
  if (patch.filter) params.set("filter", patch.filter)
  if (patch.q !== undefined) {
    if (patch.q) params.set("q", patch.q)
    else params.delete("q")
  }
  const next = formatHash("/activity", params)
  if (location.hash !== next) location.hash = next
}

function activityPath(query: { range: string; filter: string; q: string }, cursor?: string): string {
  const q = query.q ? `&q=${encodeURIComponent(query.q)}` : ""
  const next = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""
  return `/api/activity?range=${query.range}&filter=${query.filter}${q}${next}`
}

function toolOnly(row: Row): boolean {
  return /used a tool/i.test(row.summary)
}

function CardLink({ row }: { row: Row }) {
  if (!row.card) return null
  return (
    <button type="button" class="linkish" onClick={(event) => { noteDrawerOpener(event.currentTarget); openId.value = row.card!; document.getElementById("card-title")?.focus() }}>
      <IdChip id={row.card} />{row.title ? <> {row.title}</> : null}
    </button>
  )
}

function Sentence({ row }: { row: Row }) {
  const name = row.who?.name || row.actor
  if (row.signal && row.card) return <>{name} created <CardLink row={row} /> from signal <IdChip id={row.signal} /></>
  if (row.card && row.verb && row.verb !== "updated") return <>{name} {activityVerb(row.verb)} <CardLink row={row} /></>
  if (row.kind === "runner" && row.eventCount > 1) return <>{row.summary} ×{row.eventCount}</>
  if (row.card) return <>{name} {activityVerb(row.verb)} <CardLink row={row} /></>
  return <>{row.summary.startsWith(name) ? row.summary : `${name} ${row.summary}`}</>
}

export function ActivityScreen() {
  const [query, setQuery] = useState(readQuery())
  const [page, setPage] = useState<Page | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [cursor, setCursor] = useState<string | undefined>()
  const [open, setOpen] = useState<string | null>(null)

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
      setOpen(null)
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
  const visible = rows.filter((row) => !toolOnly(row))
  const summary = page?.summary
  const hours = summary?.hours ?? (summary?.perHour ?? []).map((count) => ({ count, minutes: 0 }))
  const chart = hourChart(hours)
  const axis = hourAxis(hours.length)
  const advanced = summary?.cardsAdvanced ?? summary?.cardsDone ?? 0
  const waiting = summary?.waitingOnYou ?? 0
  const cost = summary?.costUsd ?? 0
  const caption = summary ? sessionsCaption(summary) : ""
  const emptyCopy = lastActivityCopy(summary?.lastActivityAt, query.range)
  const days = page?.days ?? []
  const groups: { day: string; items: number; costUsd: number; rows: Row[] }[] = []
  for (const row of visible) {
    const last = groups.at(-1)
    if (!last || last.day !== row.day) {
      const known = days.find((day) => day.day === row.day)
      groups.push({ day: row.day, items: known?.items ?? 1, costUsd: known?.costUsd ?? row.costUsd ?? 0, rows: [row] })
    } else {
      last.rows.push(row)
      if (!days.length && row.costUsd) last.costUsd += row.costUsd
    }
  }
  return (
    <section data-activity-rows={visible.length}>
      <header class="page-head">
        <div>
          <a class="back-home" href="#/" onClick={(event) => { event.preventDefault(); go("#/") }}>‹ Home</a>
          <h1 data-screen-name>Activity</h1>
          <p class="sub">What people and agents did, newest first. Grouped by card and session.</p>
        </div>
      </header>
      <div class="summary panel" data-activity-summary>
        <div class="act-stats">
          <p class="act-stat"><span>Sessions</span><strong>{summary ? String(summary.sessions) : "n/a"}</strong>{caption ? <small>{caption}</small> : null}</p>
          <p class="act-stat"><span>Cards advanced</span><strong>{summary ? String(advanced) : "n/a"}</strong></p>
          <p class="act-stat">
            <span>Waiting on you</span>
            <strong>{summary ? String(waiting) : "n/a"}</strong>
            {waiting > 0
              ? <a class="linkish" href="#/needs" onClick={(event) => { event.preventDefault(); go("#/needs") }}>Open Needs me</a>
              : <small>Nothing to answer</small>}
          </p>
          <p class="act-stat">
            <span>Cost</span>
            <strong>{summary ? formatCost(cost) : "n/a"}</strong>
            {summary && summary.sessions > 0 ? <small>{formatCost(cost / summary.sessions)} per session</small> : null}
          </p>
        </div>
        <div data-activity-chart>
          <p>Agent time per hour</p>
          {chart.empty && query.range === "24h"
            ? <p>No agent work in the last 24 h · <button type="button" class="linkish" onClick={() => writeQuery({ range: "7d" })}>Show 7 days</button></p>
            : chart.peak ? <p>{chart.peak}</p> : null}
          <div class="bars" role="img" aria-label={chart.empty ? "No agent time in this range" : `Agent time per hour, peak ${chart.peak}`}>
            {chart.bars.map((bar, index) => <span key={index} data-hour data-stub={bar.stub ? "" : undefined} style={bar.stub ? undefined : { height: `${bar.height}%` }} />)}
          </div>
          <div class="act-axis">{axis.map((label, index) => <span key={`${label}-${index}`}>{label}</span>)}</div>
        </div>
      </div>
      <div class="filters">
        <Segmented label="Activity filter" value={query.filter} options={[
          { id: "all", label: "All" },
          { id: "you", label: "You" },
          { id: "agents", label: "Agents" },
          { id: "problems", label: problemsLabel(page?.problems) },
        ]} onChange={(id) => writeQuery({ filter: id })} />
        <Segmented label="Range" value={query.range} options={RANGES} onChange={(id) => writeQuery({ range: id })} />
        {tokens.map((token) => (
          <button type="button" class="token" key={token} aria-label={`Remove ${token}`} onClick={() => writeQuery({ q: tokens.filter((item) => item !== token).join(" ") })}>{token} ×</button>
        ))}
        <input class="search" type="search" placeholder="Filter by role, card or tag" aria-label="Filter by role, card or tag" value={query.q} onInput={(event) => writeQuery({ q: event.currentTarget.value })} />
      </div>
      {groups.map((group) => (
        <section key={group.day}>
          <h2 class="day-head">{dayHeading(group.day)}<span>{countPhrase(group.items, "item")} · {formatCost(group.costUsd)}</span></h2>
          <ul class="feed">
            {group.rows.map((row, index) => {
              const key = `${row.ts}-${row.card ?? ""}-${index}`
              const opened = open === key
              return (
                <li key={key}>
                  <article class="feed-row">
                    <p class="feed-line"><span class="type-tile" aria-hidden="true">{(row.who?.name || row.actor).slice(0, 1)}</span><Sentence row={row} /><span class="feed-end">{row.pill ? <Pill kind={row.pill.code} label={row.pill.label} /> : null} <time>{row.clock}</time></span></p>
                    <p class="feed-sub">
                      {row.reason ? <span>{row.reason}</span> : null}
                      {(row.changes ?? []).map((change) => <span key={change.field}>{change.field} {change.from} → {change.to}</span>)}
                      {row.tools && row.tools.total > 0 && row.events && row.events > 1 ? <button type="button" class="linkish" aria-expanded={opened} onClick={() => setOpen(opened ? null : key)}>{eventLabel(row.events)}</button> : null}
                    </p>
                    {opened && row.tools ? <p class="tool-fold">{toolFold(row.tools)}</p> : null}
                  </article>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      {cursor ? <button type="button" class="btn" onClick={loadMore}>Load more</button> : null}
      {visible.length === 0 ? (
        <Card>
          <div class="empty-state" data-empty="activity">
            <h2>{emptyCopy.title}</h2>
            <p>{emptyCopy.body}</p>
            {query.range === "24h" ? <Button label="Show 7 days" onClick={() => writeQuery({ range: "7d" })} /> : null}
          </div>
        </Card>
      ) : null}
    </section>
  )
}
