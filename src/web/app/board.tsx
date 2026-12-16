import { AlertCircle, AlertTriangle, FileText, GitBranch, Pencil, Play, Search, Square } from "lucide-preact"
import type { LucideIcon } from "lucide-preact"
import { useEffect, useState } from "preact/hooks"
import { formatCost, stepChip } from "../../text.ts"
import { doneSummary } from "../../view-query.ts"
import { connected, getJson, openId, revision, routeKey } from "./data.ts"
import { ageText } from "./present.ts"
import { readBoardQuery, withBoardQuery, type BoardQuery } from "./route.ts"
import { EmptyState } from "./states.tsx"
import { Drawer } from "./ui/drawer.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { PickList, PickMenu, type PickOption } from "./ui/pick.tsx"
import { ViewMenu, boardHashWithView, explicitBoardFilters, localViewQuery, storedDefault } from "./views-menu.tsx"

function replaceBoardHash(next: string) {
  if (location.hash === next) return
  history.replaceState(null, "", `${location.pathname}${location.search}${next}`)
  window.dispatchEvent(new HashChangeEvent("hashchange"))
}

function initialBoardQuery(): BoardQuery {
  const hash = location.hash
  if (explicitBoardFilters(hash)) return readBoardQuery(hash)
  const picked = storedDefault()
  if (picked?.scope === "browser") {
    const query = localViewQuery(picked.name)
    if (query) {
      const next = boardHashWithView(hash, query)
      if (next !== hash) history.replaceState(null, "", `${location.pathname}${location.search}${next}`)
      return readBoardQuery(next)
    }
  }
  return readBoardQuery(hash)
}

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
type EpicOption = { id: string; title: string; done: number; total: number; draft: boolean }
type Payload = {
  columns: Column[]
  offscreen: { failed: number; cancelled: number; columns: Column[] }
  counts: Record<string, number>
  total: number
  options?: { epics: EpicOption[]; agents: string[]; types: string[]; noEpic: number }
  done?: { period: "24h" | "7d" | "30d" | "all"; hidden: number; total: number; counts: Record<"24h" | "7d" | "30d" | "all", number> }
}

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

export function BoardScreen({ title = "Board", menu = true }: { title?: string; menu?: boolean } = {}) {
  const [payload, setPayload] = useState<Payload | null>(null)
  const [query, setQuery] = useState(initialBoardQuery)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [off, setOff] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [colMenu, setColMenu] = useState(false)
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const [pick, setPick] = useState("")
  const [sheet, setSheet] = useState(false)
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    const sync = () => setQuery(readBoardQuery(location.hash))
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  useEffect(() => {
    const picked = storedDefault()
    if (!picked || picked.scope !== "board" || explicitBoardFilters(location.hash)) return
    let stop = false
    void getJson("/api/views").then((body) => {
      if (stop || explicitBoardFilters(location.hash)) return
      const saved = (body as { saved?: { name: string; query: string }[] }).saved ?? []
      const row = saved.find((item) => item.name.toLowerCase() === picked.name.toLowerCase())
      if (!row) return
      replaceBoardHash(boardHashWithView(location.hash, row.query))
    }).catch(() => { /* the board stays unfiltered */ })
    return () => { stop = true }
  }, [])
  useEffect(() => {
    if (!live) return
    let stop = false
    const params = new URLSearchParams({ scope: query.scope })
    if (query.q) params.set("q", query.q)
    if (query.epic) params.set("epic", query.epic)
    if (query.agent) params.set("agent", query.agent)
    if (query.type) params.set("type", query.type)
    if (query.blocked) params.set("blocked", "1")
    if (query.done !== "7d") params.set("done", query.done)
    void getJson(`/api/board?${params}`).then((body) => { if (!stop) setPayload(body as Payload) }).catch(() => { if (!stop) setPayload(null) })
    return () => { stop = true }
  }, [routeKey.value, live, tick, query.scope, query.q, query.epic, query.agent, query.type, query.blocked, query.done])
  useEffect(() => {
    const id = jump(query.q)
    const cards = payload ? [...payload.columns, ...payload.offscreen.columns].flatMap((column) => column.cards) : []
    const card = id ? cards.find((item) => item.id.toLowerCase() === id.toLowerCase()) : undefined
    if (card) openId.value = card.id
  }, [payload, query.q])
  const write = (patch: Partial<BoardQuery>) => {
    const nextQuery = { ...query, ...patch }
    const next = withBoardQuery(location.hash, nextQuery.scope, nextQuery.q, nextQuery)
    if (location.hash !== next) location.hash = next
    else setQuery(readBoardQuery(next))
  }
  const columns = payload?.columns ?? []
  const needs = columns.find((column) => column.stage === "needs_you")?.cards.length ?? 0
  const selected = picked ?? (needs > 0 ? "needs_you" : "draft")
  const shown = columns.reduce((sum, column) => sum + column.cards.length, 0)
  const filtered = query.q.trim().length > 0 || query.epic.length > 0 || query.agent.length > 0 || query.type.length > 0 || query.blocked
  const options = payload?.options
  const epicOptions: PickOption[] = [
    ...(options?.epics ?? []).map((epic) => ({ id: epic.id, label: `${epic.id} ${epic.title}`, meta: epic.draft ? undefined : `${epic.done} of ${epic.total}`, draft: epic.draft, progress: epic.total ? epic.done / epic.total : 0 })),
    { id: "none", label: "No epic", meta: `${options?.noEpic ?? 0} cards` },
  ]
  const agentOptions: PickOption[] = (options?.agents ?? []).map((role) => ({ id: role, label: role }))
  const typeOptions: PickOption[] = (options?.types ?? []).map((type) => ({ id: type, label: type }))
  const epicTitle = new Map((options?.epics ?? []).map((epic) => [epic.id, epic.title]))
  const chips = filterChips(query, epicTitle)
  const hidden = payload?.offscreen
  const parts = [["Failed", hidden?.failed ?? 0], ["Cancelled", hidden?.cancelled ?? 0]].filter(([, count]) => Number(count) > 0)
  const offText = parts.length ? `Off screen: ${parts.map(([name, count]) => `${name} ${count}`).join(", ")}` : ""
  const visible = [...columns, ...(off ? hidden?.columns ?? [] : [])]
  return (
    <section data-board>
      {menu ? <header class="page-head"><h1 data-screen-name>{title}</h1><ViewMenu tab="board" tabLabel={title} /></header> : null}
      <div class="board-tools" data-board-tools>
        <input data-board-search class="search" placeholder="Filter by title, ID or tag" value={query.q} onInput={(event) => write({ q: (event.currentTarget as HTMLInputElement).value })} />
        <div role="radiogroup" aria-label="Scope" class="scope">
          {SCOPES.map(([id, label]) => <button type="button" role="radio" data-scope={id} aria-checked={query.scope === id ? "true" : "false"} onClick={() => write({ scope: id as BoardQuery["scope"] })}>{label} {payload?.counts[id] ?? 0}</button>)}
        </div>
        <div class="board-menus" data-board-menus>
          <PickMenu name="epic" label={menuLabel("Epic", query.epic)} search="Search epics" options={epicOptions} value={splitList(query.epic)} open={pick === "epic"} onOpen={() => setPick("epic")} onClose={() => setPick("")} onApply={(value) => { write({ epic: value.join(",") }); setPick("") }} />
          <PickMenu name="agent" label={menuLabel("Agent", query.agent)} options={agentOptions} value={splitList(query.agent)} open={pick === "agent"} onOpen={() => setPick("agent")} onClose={() => setPick("")} onApply={(value) => { write({ agent: value.join(",") }); setPick("") }} />
          <PickMenu name="filter" label="Filter" options={typeOptions} value={splitList(query.type)} toggle={{ label: "Blocked", on: query.blocked }} open={pick === "filter"} onOpen={() => setPick("filter")} onClose={() => setPick("")} onApply={(value, blocked) => { write({ type: value.join(","), blocked }); setPick("") }} />
        </div>
        <button type="button" class="board-filter board-filters-btn" data-board-filters onClick={() => setSheet(true)}>Filters</button>
      </div>
      <div class="board-line filter-chips" data-filter-chips>
        {chips.map((chip) => <button type="button" class="chip-x" key={chip.key} aria-label={`Remove filter ${chip.label}`} onClick={() => write(chip.clear)}>{chip.label} ✕</button>)}
        {filtered ? <button type="button" class="linkish" data-clear-filters onClick={() => write({ q: "", epic: "", agent: "", type: "", blocked: false })}>Clear all</button> : null}
        <p data-board-count>{filtered ? `${shown} of ${payload?.total ?? shown} cards` : `${shown} cards`}</p>
        {offText ? <button type="button" data-offscreen onClick={() => setOff((value) => !value)}>{offText}</button> : null}
      </div>
      {sheet ? <FilterSheet query={query} epics={epicOptions} agents={agentOptions} types={typeOptions} onClose={() => setSheet(false)} onApply={(next) => { write(next); setSheet(false) }} /> : null}
      <div class="col-switch" data-col-switch role="group" aria-label="Column">
        {STAGES.map(([id, label]) => <button type="button" data-col={id} aria-pressed={selected === id ? "true" : "false"} onClick={() => setPicked(id)}>{label} {columns.find((column) => column.stage === id)?.cards.length ?? 0}</button>)}
      </div>
      {payload && shown + (hidden?.failed ?? 0) + (hidden?.cancelled ?? 0) === 0 ? <EmptyState kind="board" /> : null}
      <div class="board-wrap">
        <div class="board-scroll" data-board-scroll role="region" aria-label="Board columns, scroll horizontally" tabIndex={0}>
          {visible.map((column) => {
            const label = labelOf(column.stage)
            const on = selected === column.stage ? " is-on" : ""
            const summary = column.stage === "done" ? doneSummary(payload?.done?.period ?? query.done, column.cards.length, payload?.done?.hidden ?? 0) : null
            if (folded[column.stage] || (!column.cards.length && !open[column.stage] && !summary)) {
              return <button type="button" class={`bcol-fold${on}`} data-stage={column.stage} key={column.stage} onClick={() => { setFolded({ ...folded, [column.stage]: false }); setOpen({ ...open, [column.stage]: true }) }}><span>{label}</span><span>{column.cards.length}</span></button>
            }
            return (
              <section class={`bcol${on}`} data-stage={column.stage} key={column.stage} aria-label={label}>
                <div class="bcol-head">
                  <h2>{label} <span class="count">{column.cards.length}</span></h2>
                  {summary ? <div class="col-menu"><button type="button" class="btn-icon" data-col-menu aria-haspopup="menu" aria-expanded={colMenu ? "true" : "false"} aria-label="Done column menu" onClick={() => setColMenu((value) => !value)}>⋯</button>
                    {colMenu ? <ul class="menu" role="menu" data-done-menu>
                      <li class="view-kicker" role="none">Show done cards from</li>
                      {(["24h", "7d", "30d", "all"] as const).map((period) => <li role="none" key={period}><button type="button" role="menuitemradio" aria-checked={(payload?.done?.period ?? query.done) === period ? "true" : "false"} data-done-period={period} onClick={() => { write({ done: period }); setColMenu(false) }}><span>{period === "24h" ? "Last 24 hours" : period === "30d" ? "Last 30 days" : period === "all" ? "All time" : "Last 7 days"}</span><span>{payload?.done?.counts[period] ?? 0}</span></button></li>)}
                      <li role="none"><button type="button" role="menuitem" onClick={() => { setFolded({ ...folded, done: true }); setColMenu(false) }}>Collapse column</button></li>
                    </ul> : null}
                  </div> : null}
                </div>
                {summary ? <p class="done-line" data-done-line>{summary.line}{summary.action ? <> · <button type="button" data-done-action onClick={() => write({ done: summary.action.startsWith("Show") ? "all" : "7d" })}>{summary.action}</button></> : null}</p> : null}
                {column.cards.length ? column.cards.map((card) => <CardView key={card.id} card={card} />) : summary ? null : <p class="empty">Nothing here</p>}
              </section>
            )
          })}
        </div>
        <div class="board-fade" aria-hidden="true" />
      </div>
    </section>
  )
}

function splitList(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean)
}

function menuLabel(name: string, value: string): string {
  const items = splitList(value)
  if (!items.length) return name
  if (items.length === 1) return `${name} ${items[0] === "none" ? "No epic" : items[0]}`
  return `${name} ${items.length}`
}

function filterChips(query: BoardQuery, titles: Map<string, string>): { key: string; label: string; clear: Partial<BoardQuery> }[] {
  const chips: { key: string; label: string; clear: Partial<BoardQuery> }[] = []
  for (const id of splitList(query.epic)) {
    const label = id === "none" ? "Epic: No epic" : `Epic: ${id}${titles.get(id) ? ` ${titles.get(id)}` : ""}`
    chips.push({ key: `epic:${id}`, label, clear: { epic: splitList(query.epic).filter((item) => item !== id).join(",") } })
  }
  for (const role of splitList(query.agent)) chips.push({ key: `agent:${role}`, label: `Agent: ${role}`, clear: { agent: splitList(query.agent).filter((item) => item !== role).join(",") } })
  if (query.blocked) chips.push({ key: "blocked", label: "Blocked", clear: { blocked: false } })
  for (const type of splitList(query.type)) chips.push({ key: `type:${type}`, label: type, clear: { type: splitList(query.type).filter((item) => item !== type).join(",") } })
  return chips
}

function FilterSheet(props: {
  query: BoardQuery
  epics: PickOption[]
  agents: PickOption[]
  types: PickOption[]
  onClose: () => void
  onApply: (next: Partial<BoardQuery>) => void
}) {
  const [epic, setEpic] = useState(splitList(props.query.epic))
  const [agent, setAgent] = useState(splitList(props.query.agent))
  const [type, setType] = useState(splitList(props.query.type))
  const [blocked, setBlocked] = useState(props.query.blocked)
  return (
    <Drawer title="Filters" onClose={props.onClose}>
      <div class="filter-sheet" data-filter-sheet>
        <h2>Filters</h2>
        <section>
          <h3>Epic</h3>
          <PickList name="sheet-epic" search="Search epics" options={props.epics} draft={epic} onDraft={setEpic} onClear={() => setEpic([])} onApply={(ids) => props.onApply({ epic: ids.join(","), agent: agent.join(","), type: type.join(","), blocked })} />
        </section>
        <section>
          <h3>Agent</h3>
          <PickList name="sheet-agent" options={props.agents} draft={agent} onDraft={setAgent} onClear={() => setAgent([])} onApply={(ids) => props.onApply({ epic: epic.join(","), agent: ids.join(","), type: type.join(","), blocked })} />
        </section>
        <section>
          <h3>Blocked</h3>
          <label class="pick-row"><input type="checkbox" checked={blocked} onChange={(event) => setBlocked((event.currentTarget as HTMLInputElement).checked)} /><span>Blocked</span></label>
        </section>
        <section>
          <h3>Type</h3>
          <PickList name="sheet-type" options={props.types} draft={type} onDraft={setType} onClear={() => setType([])} onApply={(ids) => props.onApply({ epic: epic.join(","), agent: agent.join(","), type: ids.join(","), blocked })} />
        </section>
      </div>
    </Drawer>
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
