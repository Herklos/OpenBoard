import { AlertCircle, AlertTriangle, CirclePause, CircleX, FileText, GitBranch, Paperclip, Pencil, Play, Search, Square, TriangleAlert } from "lucide-preact"
import type { LucideIcon } from "lucide-preact"
import { useEffect, useState } from "preact/hooks"
import { doneSummary } from "../../view-query.ts"
import { cardCost, cardFooter, cardReason, cardTap, oneTapPayload, progressLabel, type CardProgress } from "./card-format.ts"
import { connected, getJson, openId, revision, routeKey } from "./data.ts"
import { readBoardQuery, withBoardQuery, type BoardQuery } from "./route.ts"
import { EmptyState } from "./states.tsx"
import { loopPauseLabel } from "./stall/face.ts"
import { ParkActs } from "./stall/parked.tsx"
import { formatReset } from "./stall/time.ts"
import { readyMark, type ReadyStall } from "./stall/ready.ts"
import { ActionButton } from "./ui/action-button.tsx"
import { Drawer } from "./ui/drawer.tsx"
import { PickList, PickMenu, type PickOption } from "./ui/pick.tsx"
import { ViewMenu, boardHashWithView, explicitBoardFilters, localViewQuery, storedDefault } from "./views-menu.tsx"

function replaceBoardHash(next: string, tell: boolean) {
  if (location.hash === next) return
  history.replaceState(null, "", location.pathname + location.search + next)
  if (tell) dispatchEvent(new HashChangeEvent("hashchange"))
}

function initialBoardQuery(): BoardQuery {
  const hash = location.hash
  if (explicitBoardFilters(hash)) return readBoardQuery(hash)
  const picked = storedDefault()
  if (picked?.scope === "browser") {
    const query = localViewQuery(picked.name)
    if (query) {
      const next = boardHashWithView(hash, query)
      replaceBoardHash(next, false)
      return readBoardQuery(next)
    }
  }
  return readBoardQuery(hash)
}

type CardAttention = {
  tone: "needs" | "blocked" | "fail" | "warn"
  text: string
  action?: { verb: string; label: string; oneTap: boolean; option?: string; hash?: string; seen?: { phase: string; step: string; pendingHash: string } }
  moreOptions?: number
}
type Card = {
  id: string
  type: string
  title: string
  stage: string
  ctx?: { area?: { name: string; color?: string }; parent?: { id: string; title: string; kind: string }; release?: { name: string } }
  progress?: CardProgress
  attention?: CardAttention
  repeat?: { cadence: string; run: number }
  whoLine?: { role?: string; verb: string; since: string; live: boolean }
  cost: { usd: number; partial?: boolean; budgetUsd?: number } | null
  attachments?: number
  version?: number
  parked?: { reason?: string; attempts?: number; error?: string; last?: string }
  seen?: { phase: string; step: string; pendingHash: string }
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
  stall?: { stalled?: boolean; paused?: boolean; runningCount?: number; readyBlockedCount?: number; blockers?: { reason: "suspended" | "daily_limit" | "paused" | "usage_stopped" | "offline"; roles: string[] | "all"; readyBlockedCount: number }[] }
}

const STAGES: [string, string][] = [["needs_you", "Needs you"], ["draft", "Draft"], ["ready", "Ready"], ["running", "Running"], ["review", "Review"], ["done", "Done"]]
const TYPE_ICON: Record<string, LucideIcon> = {
  Epic: GitBranch, Spec: FileText, Feature: Square, Bug: AlertTriangle, Incident: AlertCircle,
  Chore: Pencil, Spike: Search, Deploy: Play, Release: GitBranch,
}
const SCOPES: [string, string][] = [["all", "All"], ["features", "Features"], ["bugs", "Bugs"], ["ops", "Ops"]]
const DENSITY_KEY = "openboard-density"
const ATTN_ICON: Record<CardAttention["tone"], LucideIcon> = { needs: CirclePause, blocked: TriangleAlert, fail: CircleX, warn: TriangleAlert }
const ATTN_LABEL: Record<CardAttention["tone"], string> = { needs: "Needs you", blocked: "Blocked", fail: "Failed", warn: "Warning" }

function readDensity(): "comfortable" | "compact" {
  try { return localStorage.getItem(DENSITY_KEY) === "compact" ? "compact" : "comfortable" } catch { return "comfortable" }
}

function jump(q: string): string | null {
  return /^#?([A-Za-z]+-\d+)$/.exec(q.trim())?.[1] ?? null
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
  const [density, setDensity] = useState(readDensity)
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
      replaceBoardHash(boardHashWithView(location.hash, row.query), true)
    }).catch(() => {})
    return () => { stop = true }
  }, [])
  useEffect(() => {
    if (!live) return
    const controller = new AbortController()
    let stop = false
    let retryTimer = 0
    const params = new URLSearchParams({ scope: query.scope })
    if (query.q) params.set("q", query.q)
    if (query.epic) params.set("epic", query.epic)
    if (query.agent) params.set("agent", query.agent)
    if (query.type) params.set("type", query.type)
    if (query.blocked) params.set("blocked", "1")
    if (query.done !== "7d") params.set("done", query.done)
    const delays = [150, 300, 600]
    const load = (attempt: number) => {
      getJson(`/api/board?${params}`, { signal: controller.signal }).then((body) => {
        if (!stop) setPayload(body as Payload)
      }).catch(() => {
        if (stop || controller.signal.aborted || attempt >= delays.length) return
        retryTimer = window.setTimeout(() => load(attempt + 1), delays[attempt])
      })
    }
    load(0)
    return () => {
      stop = true
      controller.abort()
      window.clearTimeout(retryTimer)
    }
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
  const selected = picked ?? columns.find((column) => column.cards.length)?.stage ?? STAGES[0][0]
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
    <section data-board data-density={density === "compact" ? "compact" : undefined}>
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
        <DisplayMenu density={density} onDensity={(next) => { try { localStorage.setItem(DENSITY_KEY, next) } catch { /* ignore */ } setDensity(next) }} />
      </div>
      <div class="board-line filter-chips" data-filter-chips>
        {chips.map((chip) => <button type="button" class="chip-x" key={chip.key} aria-label={`Remove filter ${chip.label}`} onClick={() => write(chip.clear)}>{chip.label} ✕</button>)}
        {filtered ? <button type="button" class="linkish" data-clear-filters onClick={() => write({ q: "", epic: "", agent: "", type: "", blocked: false })}>Clear all</button> : null}
        <p data-board-count>{filtered ? `${shown} of ${payload?.total ?? shown} cards` : `${shown} cards`}</p>
        {offText ? <button type="button" data-offscreen onClick={() => setOff((value) => !value)}>{offText}</button> : null}
      </div>
      {sheet ? <FilterSheet query={query} epics={epicOptions} agents={agentOptions} types={typeOptions} onClose={() => setSheet(false)} onApply={(next) => { write(next); setSheet(false) }} /> : null}
      <div class="col-switch" data-col-switch role="group" aria-label="Column">
        {STAGES.map(([id, label]) => {
          const stalled = id === "ready" && readyMark(payload?.stall)
          return <button type="button" data-col={id} data-stalled={stalled ? "true" : undefined} aria-pressed={selected === id ? "true" : "false"} onClick={() => setPicked(id)}>{label} {columns.find((column) => column.stage === id)?.cards.length ?? 0}{stalled ? <span class="vh">, can't start</span> : null}</button>
        })}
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
                  {column.stage === "ready" ? <ReadyLink mark={readyMark(payload?.stall)} /> : null}
                  {summary ? <div class="col-menu"><button type="button" class="btn-icon" data-col-menu aria-haspopup="menu" aria-expanded={colMenu ? "true" : "false"} aria-label="Done column menu" onClick={() => setColMenu((value) => !value)}>⋯</button>
                    {colMenu ? <ul class="menu" role="menu" data-done-menu>
                      <li class="view-kicker" role="none">Done cards shown for</li>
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

function DisplayMenu({ density, onDensity }: { density: "comfortable" | "compact"; onDensity: (next: "comfortable" | "compact") => void }) {
  const [open, setOpen] = useState(false)
  const pick = (next: "comfortable" | "compact") => { onDensity(next); setOpen(false) }
  return (
    <div class="pick">
      <button type="button" data-display aria-haspopup="menu" aria-expanded={open ? "true" : "false"} onClick={() => setOpen((value) => !value)}>Display</button>
      {open ? (
        <div class="pick-menu" role="menu" data-density-menu aria-label="Density">
          <button type="button" role="menuitemradio" aria-checked={density === "comfortable" ? "true" : "false"} onClick={() => pick("comfortable")}>Comfortable</button>
          <button type="button" role="menuitemradio" aria-checked={density === "compact" ? "true" : "false"} onClick={() => pick("compact")}>Compact</button>
        </div>
      ) : null}
    </div>
  )
}

function ReadyLink({ mark }: { mark: ReadyStall | null }) {
  if (!mark) return null
  const open = (event: Event) => {
    event.preventDefault()
    if (mark.partial) window.dispatchEvent(new Event("openboard-agents"))
    else document.getElementById("stall")?.focus()
  }
  return <a class={`pill pill-${mark.tone} stall-mark`} href="#stall" aria-label={mark.aria} onClick={open}>{mark.text}</a>
}

function CardView({ card }: { card: Card }) {
  const Icon = TYPE_ICON[card.type] ?? Square
  const cost = cardCost(card.cost)
  const label = progressLabel(card.progress)
  const loop = card.parked?.reason === "loop_guard"
  const foot = loop ? `${card.whoLine?.role} · paused${card.parked?.last ? ` ${formatReset(card.parked.last)}` : ""}` : cardFooter(card)
  const attn = card.attention
  const AttnIcon = attn ? ATTN_ICON[attn.tone] : null
  const open = (event: Event) => { event.preventDefault(); openId.value = card.id }
  const act = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    if (cardTap(attn?.action) === "open") openId.value = card.id
  }
  return (
    <article class="bcard" data-tone={loop ? "needs" : attn?.tone} onClick={open}>
      <a class="st bcard-title" href={`#card=${encodeURIComponent(card.id)}`} onClick={open}>{card.title}</a>
      <header class="bcard-head">
        <span class="type-tile" role="img" aria-label={card.type}><Icon size={14} aria-hidden="true" /></span>
        <span class="bcard-id">{card.id}</span>
        {card.repeat?.cadence ? <span class="bcard-repeat">↻ {card.repeat.cadence}</span> : null}
        {card.attachments ? <span class="bcard-att"><Paperclip size={14} aria-hidden="true" />{card.attachments}<span class="clip"> attachment{card.attachments === 1 ? "" : "s"}</span></span> : null}
      </header>
      {card.ctx ? (
        <p class="bcard-ctx">
          {card.ctx.area ? <span class="ctx-area"><i class="area-sq" style={{ background: card.ctx.area.color || "var(--ink-3)" }} aria-hidden="true" />{card.ctx.area.name}</span> : null}
          {card.ctx.parent ? <span class="ctx-parent">{card.ctx.parent.id} {card.ctx.parent.title}</span> : null}
          {card.ctx.release ? <span class="ctx-release">{card.ctx.release.name}</span> : null}
        </p>
      ) : null}
      {card.progress ? (
        <div class="bcard-progress">
          {card.progress.mode === "steps" ? (
            <span class="cseg" aria-hidden="true">{card.progress.steps.map((step, index) => <i key={index} data-mark={step} />)}</span>
          ) : (
            <span class="cseg" aria-hidden="true"><i data-mark="done" style={{ flexGrow: card.progress.done }} /><i data-mark="todo" style={{ flexGrow: Math.max(0, card.progress.total - card.progress.done) }} /></span>
          )}
          {label ? <p class="prog-label">{label}</p> : null}
        </div>
      ) : null}
      {(attn && AttnIcon) || loop ? (
        <div class="bcard-attn" data-attention>
          {(AttnIcon ? <AttnIcon size={16} aria-hidden="true" /> : <CirclePause size={16} aria-hidden="true" />)}
          <div class="attn-copy">
            <p class="attn-label">{loop && card.parked?.attempts ? loopPauseLabel(card.parked.attempts, card.parked.attempts, false) : attn ? ATTN_LABEL[attn.tone] : "Paused"}</p>
            {loop && card.parked?.error ? <p class="attn-err">{card.parked.error.split("\n")[0]}</p> : <p>{cardReason(card.id, attn?.text ?? "")}</p>}
          </div>
          {loop ? <ParkActs id={card.id} record={card} /> : attn?.action || attn?.moreOptions ? (
            <div class="attn-acts">
              {attn.action && cardTap(attn.action) === "act" ? <ActionButton cardId={card.id} action={attn.action.verb} label={attn.action.label} variant="ghost" baseVersion={card.version} payload={oneTapPayload(card.id, attn.action)} /> : attn.action ? <button type="button" data-act onClick={act}>{attn.action.label}</button> : null}
              {attn.moreOptions ? <button type="button" class="more-opt" data-act onClick={act}>{`or ${attn.moreOptions} other ›`}</button> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <footer class="bcard-foot">{card.whoLine?.live ? <span class="live-dot" title="Live" /> : null}<span>{foot}</span>{cost.show ? <span class={`bcard-cost${cost.warn ? " is-warn" : ""}`} title={cost.title} aria-label={cost.name}>{cost.text}</span> : null}</footer>
    </article>
  )
}
