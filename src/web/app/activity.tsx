import { useEffect, useState } from "preact/hooks"
import { connected, getJson } from "./data.ts"
import { shownStat, windowRange } from "./present.ts"
import { Drawer } from "./ui/drawer.tsx"
import { Field } from "./ui/field.tsx"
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
}

const RANGES = [{ id: "24h", label: "24 h" }, { id: "7d", label: "7 d" }, { id: "30d", label: "30 d" }]
const ROW = 64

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

export function ActivityScreen() {
  const [query, setQuery] = useState(readQuery())
  const [page, setPage] = useState<Page | null>(null)
  const [draft, setDraft] = useState("")
  const [scroll, setScroll] = useState(0)
  const [open, setOpen] = useState<Row | null>(null)
  const live = connected.value
  useEffect(() => {
    const onHash = () => setQuery(readQuery())
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  }, [])
  useEffect(() => {
    if (!live) return
    let stop = false
    const path = `/api/activity?range=${query.range}&filter=${query.filter}${query.q ? `&q=${encodeURIComponent(query.q)}` : ""}`
    void getJson(path).then((body) => { if (!stop) setPage(body as Page) }).catch(() => { if (!stop) setPage(null) })
    return () => { stop = true }
  }, [query.range, query.filter, query.q, live])
  const tokens = query.q.split(/\s+/).filter(Boolean)
  const rows = page?.rows ?? []
  const height = 520
  const span = windowRange(rows.length, scroll, height, ROW)
  const slice = rows.slice(span.start, span.end)
  const peak = Math.max(1, ...(page?.summary.perHour ?? [0]))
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
            { id: "problems", label: `Problems ${page?.problems ?? 0}` },
          ]} onChange={(id) => writeQuery({ filter: id })} />
          <Segmented label="Range" value={query.range} options={RANGES} onChange={(id) => writeQuery({ range: id })} />
        </div>
      </header>
      <div class="summary">
        <p><span>Sessions</span><strong>{sessions.text}</strong></p>
        <p><span>Cards done</span><strong>{done.text}</strong></p>
        <p><span>Most active role</span><strong>{page?.summary.mostActiveRole ?? "n/a"}</strong></p>
        <div class="bars" aria-label="Changes per hour">
          {(page?.summary.perHour ?? []).map((count, index) => <span key={index} style={{ height: `${Math.max(4, Math.round(count / peak * 100))}%` }} title={String(count)} />)}
        </div>
      </div>
      <div class="filters">
        {tokens.map((token) => (
          <button type="button" class="token" key={token} aria-label={`Remove ${token}`} onClick={() => writeQuery({ q: tokens.filter((item) => item !== token).join(" ") })}>{token} ×</button>
        ))}
        <Field label="Filter" value={draft} onChange={setDraft} />
        <button type="button" class="btn" onClick={() => { if (!draft.trim()) return; writeQuery({ q: [...tokens, draft.trim()].join(" ") }); setDraft("") }}>Add filter</button>
      </div>
      <div class="window" style={{ height }} onScroll={(event) => setScroll(event.currentTarget.scrollTop)}>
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
                  <span class="feed-icon" aria-hidden="true">{row.problem ? "×" : row.kind === "handoff" ? "↗" : "•"}</span>
                  <div>
                    {runner && row.eventCount > 1
                      ? <p>{row.eventCount} runner events · {row.summary}</p>
                      : <p class="feed-line"><span>{row.actor}</span> {row.card ? <IdChip id={row.card} /> : null} <strong>{row.title}</strong> {row.outcome ? <Pill kind={row.outcome} /> : null} <span>{row.role}</span> <time>{row.clock}</time></p>}
                    {!runner || row.eventCount <= 1 ? <p class="feed-sub">{row.summary} {row.updates && row.updates > 1 ? <span class="chip">{row.updates} updates</span> : null} {(row.changes ?? []).map((change) => <span key={change.field}>{change.field} {change.from} → {change.to}</span>)} <button type="button" class="linkish" onClick={() => setOpen(row)}>{row.eventCount} events</button></p> : null}
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
        <div style={{ height: Math.max(0, rows.length - span.end) * ROW }} />
      </div>
      {rows.length === 0 ? <p class="empty">Nothing here</p> : null}
      {open ? <Drawer title={open.card ?? open.actor} onClose={() => setOpen(null)}><p>{open.summary}</p></Drawer> : null}
    </section>
  )
}
