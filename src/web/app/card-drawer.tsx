import { useEffect, useState } from "preact/hooks"
import { liveEvents, loadCardEvents, loadRecord, needs, openId, panel, routeKey, writeMode } from "./data.ts"
import { formatHash, hashParams, hashPath } from "./route.ts"
import { ActionRow } from "./actions.tsx"
import { Activity, AlertCircle, AlertTriangle, Check, ChevronRight, Copy, FileText, GitBranch, Pencil, Play, Search, Square, Terminal, X } from "lucide-preact"
import { activityIconName, childIconName, type ChildIconName } from "./activity-icon.ts"
import { formatCost, formatTokenCount } from "../../text.ts"
import { acceptanceLine, blockCopy, childTime, claimLine, commitChip, copyCommand, doneCopy, drawerFace, eventLabel, groupEvents, inlineParts, kindDomain, reviewCopy, runningCopy, stateDwell, summaryText, unblockActions, usageLine, type TimelineEvent, type TimelineGroup } from "./model.ts"
import { LinkedSection } from "./links/section.tsx"
import { DecisionCalloutView, DecisionHoldView } from "./decision/chrome.tsx"
import { useDecision } from "./decision/use-decision.ts"
import { leaseView } from "./present.ts"
import { Drawer } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { applyAttachmentTimeline, sessionOrdinals } from "./attachments/lines.ts"
import { AttachSection, type SavedAttachment } from "./attachments/section.tsx"
import { ParkCallout, type ParkedInfo } from "./stall/parked.tsx"
import { useRecordReload } from "./attachments/reload.ts"

function parkedInfo(record: Record<string, unknown>, id: string): ParkedInfo | null {
  const own = record.parked
  const fromNeeds = (needs.value.items ?? []).find((item) => item.id === id) as { parked?: ParkedInfo } | undefined
  const parked = (own && typeof own === "object" ? own : fromNeeds?.parked) as ParkedInfo | undefined
  if (!parked || parked.reason !== "loop_guard") return null
  return parked
}

function dailyLimit(): number | undefined {
  const stall = (needs.value as { stall?: { dailyLimit?: { limit?: number } } }).stall
  return typeof stall?.dailyLimit?.limit === "number" ? stall.dailyLimit.limit : undefined
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : []
}
const EVENT_ICON = { alert: AlertTriangle, check: Check, branch: GitBranch, play: Play, stop: Square, activity: Activity }
const CHILD_ICON: Record<ChildIconName, typeof Activity> = { ...EVENT_ICON, terminal: Terminal, file: FileText, pencil: Pencil, search: Search, shield: Check }
function ChildIcon({ event }: { event: TimelineEvent }) {
  const Icon = CHILD_ICON[childIconName(event)]
  return <Icon size={14} aria-hidden="true" />
}
function groupOrigin(group: TimelineGroup): string {
  let origin = ""
  let best = Infinity
  for (const event of group.events) {
    const ms = Date.parse(event.t)
    if (Number.isFinite(ms) && ms < best) { best = ms; origin = event.t }
  }
  return origin
}

function EventIcon({ event }: { event: TimelineEvent }) {
  const Icon = EVENT_ICON[activityIconName(`${event.kind ?? ""} ${event.verb}`)]
  return <Icon size={16} aria-hidden="true" />
}

function Inline({ text }: { text: string }) {
  return <>{inlineParts(text).map((part, index) => part.kind === "code" ? <code key={index}>{part.text}</code> : part.kind === "strong" ? <strong key={index}>{part.text}</strong> : part.kind === "em" ? <em key={index}>{part.text}</em> : part.text)}</>
}

function historyEvents(rows: Record<string, unknown>[]): TimelineEvent[] {
  return rows.flatMap((entry, index) => {
    const verb = typeof entry.event === "string" ? entry.event : typeof entry.milestone === "string" ? entry.milestone : ""
    if (!verb) return []
    const by = entry.by && typeof entry.by === "object" ? entry.by as { role?: unknown; via?: unknown } : {}
    return [{
      seq: typeof entry.seq === "number" ? entry.seq : -(index + 1),
      t: typeof entry.ts === "string" ? entry.ts : "",
      verb,
      kind: "history",
      ...(typeof entry.reason === "string" ? { reason: entry.reason } : {}),
      ...(typeof by.role === "string" ? { role: by.role } : {}),
      ...(typeof by.via === "string" ? { via: by.via } : {}),
      ...(typeof entry.milestone === "string" ? { target: entry.milestone } : {}),
    }]
  })
}

function TimelineBlock({ group, expanded, onToggle }: { group: TimelineGroup; expanded: boolean; onToggle: (next: boolean) => void }) {
  const bits = [group.label, group.time, group.single ? "" : group.steps, group.single ? "" : group.outcome].filter(Boolean)
  if (group.single) {
    return <li class="timeline-line"><EventIcon event={{ seq: 0, t: "", verb: group.label }} /> <span>{bits.join(" · ")}</span></li>
  }
  return (
    <li>
      <button type="button" class="timeline-toggle" aria-expanded={expanded ? "true" : "false"} onClick={() => onToggle(!expanded)} onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        onToggle(!expanded)
        event.currentTarget.focus()
      }}>
        <span class="chev"><ChevronRight size={16} aria-hidden="true" /></span>
        <EventIcon event={{ seq: 0, t: "", verb: group.outcome || group.label }} />
        <span>{bits.join(" · ")}</span>
      </button>
      {expanded ? <ul>{group.events.map((event) => {
        const label = eventLabel(event)
        return <li key={`${event.seq}-${event.target ?? ""}`} class="timeline-child"><ChildIcon event={event} /><span class="label" title={label}>{label}</span><time dateTime={event.t}>{childTime(groupOrigin(group), event.t)}</time></li>
      })}</ul> : null}
    </li>
  )
}

function withGroup(record: Record<string, unknown> | null, id: string): Record<string, unknown> {
  const item = { ...record, id }
  const group = (needs.value.items ?? []).find((row) => {
    const same = (row as { sameAs?: unknown }).sameAs
    return Array.isArray(same) && same.length > 0 && (row.id === id || (same as string[]).includes(id))
  }) as { id?: string; sameAs?: string[]; sameAsHash?: string } | undefined
  if (group?.id === id) return { ...item, sameAs: group.sameAs, sameAsHash: group.sameAsHash }
  if (group) return { ...item, options: [] }
  return item
}

function cardPath(): string {
  return hashPath(location.hash) || (routeKey.value === "home" ? "/" : "")
}

function cardHash(id: string): void {
  try {
    if (typeof location === "undefined" || typeof history === "undefined") return
    const params = hashParams(location.hash)
    if (params.get("card") === id || params.get("record") === id) return
    params.delete("record")
    params.delete("screen")
    params.delete("domain")
    params.delete("dscreen")
    params.set("card", id)
    const path = cardPath() || "/"
    history.pushState({ obCard: id }, "", `${location.pathname}${location.search}${formatHash(path, params)}`)
  } catch { /* unit tests have no document URL */ }
}

function dropCard(id: string): void {
  try {
    if (typeof location === "undefined" || typeof history === "undefined") return
    const params = hashParams(location.hash)
    if (params.get("card") !== id && params.get("record") !== id) return
    const state = history.state as { obCard?: string } | null
    if (state?.obCard === id) { history.back(); return }
    params.delete("card")
    params.delete("record")
    params.delete("screen")
    params.delete("domain")
    params.delete("dscreen")
    const path = cardPath() || "/"
    history.replaceState(null, "", `${location.pathname}${location.search}${formatHash(path, params)}`)
  } catch { /* unit tests have no document URL */ }
}

export function CardDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [record, setRecord] = useState<Record<string, unknown> | null>(null)
  const [events, setEvents] = useState<TimelineEvent[]>([])
  const [older, setOlder] = useState(false)
  const [phase, setPhase] = useState<"loading" | "ready" | "error" | "missing">("loading")
  const [attempt, setAttempt] = useState(0)
  const [skeleton, setSkeleton] = useState(false)
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [filesOpen, setFilesOpen] = useState(false)
  const [shown, setShown] = useState(20)
  useEffect(() => { cardHash(id); setOpened({}); setFilesOpen(false); setShown(20) }, [id])
  useRecordReload(id, setRecord)
  useEffect(() => {
    if (phase !== "ready") return
    document.getElementById?.("card-title")?.focus()
  }, [phase])
  const close = () => { dropCard(id); onClose() }
  useEffect(() => {
    let stop = false
    setPhase("loading")
    setRecord(null)
    setSkeleton(false)
    const timer = setTimeout(() => { if (!stop) setSkeleton(true) }, 300)
    void loadRecord(id).then((row) => {
      if (stop) return
      setRecord(row)
      setPhase("ready")
      setSkeleton(false)
    }).catch((error: unknown) => {
      if (stop) return
      setSkeleton(false)
      setPhase(error instanceof Error && error.message === "404" ? "missing" : "error")
    })
    void loadCardEvents(id).then((page) => {
      if (stop) return
      setEvents((current) => {
        const seen = new Set(page.events.map((event) => event.seq))
        const extra = current.filter((event) => !seen.has(event.seq))
        return extra.length ? [...page.events, ...extra] : page.events
      })
      setOlder(page.truncated === true)
    }).catch(() => { if (!stop) setEvents([]) })
    return () => { stop = true; clearTimeout(timer) }
  }, [id, attempt])
  useEffect(() => {
    const incoming = liveEvents.value.filter((row) => row.card === id)
    if (!incoming.length) return
    setEvents((current) => {
      const extra = incoming.filter((row) => !current.some((event) => event.seq === row.seq))
      return extra.length ? [...current, ...extra] : current
    })
  }, [liveEvents.value, id])
  const loadOlder = () => {
    const min = events.reduce((low, event) => Math.min(low, event.seq), Number.POSITIVE_INFINITY)
    const pull = async (after: number, guard: number): Promise<TimelineEvent[]> => {
      if (guard > 20) return []
      const page = await loadCardEvents(id, after)
      const rows = page.events.filter((event) => event.seq < min)
      if (page.next !== undefined && page.events.some((event) => event.seq < min)) return [...rows, ...await pull(page.next, guard + 1)]
      return rows
    }
    void pull(0, 0).then((rows) => {
      if (rows.length) setEvents([...rows, ...events].sort((a, b) => a.seq - b.seq))
      setOlder(false)
    })
  }
  const row = record ?? {}
  const kind = String(row.kind ?? "")
  const decision = kind === "decision"
  const pending = decision && (row.status === "approved" || row.status === "done")
  const chip = decision ? commitChip(row.decisionFile, pending && !row.decisionFile) : null
  const acceptance = list(row.acceptance)
  const evidence = list(row.evidence && typeof row.evidence === "object" ? (row.evidence as { files?: unknown }).files : [])
  const usage = row.usage && typeof row.usage === "object" ? row.usage as { tokens?: unknown; cost_usd?: unknown } : {}
  const seenSeq = new Set(events.map((event) => event.seq))
  const timeline = applyAttachmentTimeline(groupEvents([...events, ...historyEvents(list(row.history)).filter((event) => !seenSeq.has(event.seq))], row.lease), events)
  const visible = timeline.slice(0, shown)
  const summary = summaryText(row.goal, row.body)
  const review = reviewCopy(row)
  const fileLabel = evidence.length ? usageLine({}, evidence.length) : ""
  const usageText = [usageLine(usage, 0), fileLabel].filter(Boolean).join(" · ")
  const copy = (path: string) => { void navigator.clipboard?.writeText(path) }
  const title = String(row.title ?? "").trim() || id
  const face = drawerFace({ ...row, id })
  const gate = useDecision(id, phase === "ready" ? face.badge : "")
  const who = claimLine(row)
  const dwell = stateDwell(row)
  const metaLine = [who, dwell].filter(Boolean).join(" · ")
  const kindLine = kindDomain(row.kind, row.domain)
  const blocked = blockCopy(row)
  const running = runningCopy(row, events)
  const lease = row.lease && typeof row.lease === "object" ? row.lease as { expiresAt?: unknown; startedAt?: unknown } : null
  const leaseBar = leaseView(typeof lease?.startedAt === "string" ? lease.startedAt : undefined, typeof lease?.expiresAt === "string" ? lease.expiresAt : undefined, Date.now())
  const unblocks = unblockActions(row)
  const unblockPrimary = unblocks.find((action) => action.id === "file-spec")?.id ?? unblocks[0]?.id
  const metLine = acceptanceLine(acceptance)
  const frozen = row.acceptanceFrozen === true
  const sent = row.sentBack && typeof row.sentBack === "object" ? row.sentBack as { times?: unknown; rule?: unknown; clause?: unknown } : null
  const sentTimes = typeof sent?.times === "number" ? sent.times : 0
  const sentLabel = sentTimes === 1 ? "Sent back once" : sentTimes === 2 ? "Sent back twice" : sentTimes > 0 ? `Sent back ${sentTimes} times` : ""
  const questions = list(row.questions)
  const answered = questions.filter((item) => item.state === "answered").length
  const journey = typeof row.journey === "string" ? row.journey : ""
  const done = doneCopy(row)
  const runUnblock = (action: string) => {
    if (action.startsWith("open:")) { openId.value = action.slice(5); return }
    if (action === "file-spec") {
      try { sessionStorage.setItem("openboard-kind", "spec_row") } catch { /* private mode */ }
      panel.value = "new"
    }
  }
  return (
    <Drawer title={phase === "ready" ? title : id} labelledBy={phase === "ready" ? "card-title" : undefined} focusSelector={phase === "ready" ? "#card-title" : undefined} onClose={close}>
      <div class="drawer-head">
        <div class="drawer-idrow">
          {id ? <IdChip id={id} /> : null}
          {phase === "ready" && kindLine ? <p class="meta">{kindLine}</p> : null}
          {phase === "ready" && decision && row.domainTag ? <span class="pill pill-info">{String(row.domainTag)}</span> : null}
          <Button label="Close (Esc)" icon={X} iconOnly onClick={close} />
        </div>
        {phase === "ready" ? <h2 id="card-title" class="drawer-title" tabIndex={-1}>{title}</h2> : null}
        {phase === "ready" ? (
          <div class="drawer-state">
            <span class={`pill pill-${gate.pill?.tone ?? face.tone}`}>{gate.pill?.text ?? face.badge}</span>
            {face.stepTotal > 0 ? <span class="meta">Step {face.stepN} of {face.stepTotal}</span> : null}
          </div>
        ) : null}
        {phase === "ready" && face.stepTotal > 0 ? (
          <div class="stepper" role="img" aria-label={`Step ${face.stepN} of ${face.stepTotal}: ${face.stage}`}>
            <div class="stepper-bar">{[0, 1, 2, 3].map((index) => <i key={index} class={index < Math.min(4, face.stepN) ? "on" : ""} />)}</div>
            <div class="stepper-labels">{["Draft", "Ready", "Running", "Review", "Done"].map((label) => <span key={label} class={label === face.stage ? "now" : ""}>{label}</span>)}</div>
          </div>
        ) : null}
        {phase === "ready" && metaLine ? <p class="meta">{metaLine}</p> : null}
      </div>
      <p class="vh" role="status" aria-live="polite">{gate.live}</p>
      <div class="drawer-body">
        {phase === "ready" && parkedInfo(row, id) ? <ParkCallout id={id} parked={parkedInfo(row, id)!} role={String(row.owner_role ?? row.role ?? "")} limit={dailyLimit()} record={row} /> : null}
        {phase === "loading" && skeleton ? <div class="skeleton" aria-hidden="true"><span /><span /><span /></div> : null}
        {phase === "error" ? <p class="callout">Could not load {id} <Button label="Retry" onClick={() => setAttempt((value) => value + 1)} /></p> : null}
        {phase === "missing" ? <p class="callout">{id} no longer exists <Button label="Close" onClick={close} /></p> : null}
        {phase === "ready" && gate.callout ? <DecisionCalloutView callout={gate.callout} /> : null}
        {phase === "ready" && !gate.callout && face.callout === "blocked" && !parkedInfo(row, id) ? (
          <p class="callout callout-danger" role="alert">
            <span class="callout-title"><AlertTriangle size={16} aria-hidden="true" /><strong>Blocked: {blocked.title}</strong></span>
            {blocked.detail ? <span>{blocked.detail}</span> : null}
            {unblocks.length ? <span class="actions">{unblocks.map((action) => <Button key={action.id} label={action.label} variant={action.id === unblockPrimary ? "accent" : "ghost"} onClick={() => runUnblock(action.id)} />)}</span> : null}
          </p>
        ) : null}
        {phase === "ready" && !gate.callout && face.callout === "running" ? (
          <p class="callout callout-accent">
            <span class="callout-title"><Play size={16} aria-hidden="true" /><strong>{running.work}</strong></span>
            {running.extra ? <span>{running.extra}</span> : null}
            {running.leaseLeft ? <span class={leaseBar.warn ? "lease warn" : "lease"} aria-hidden="true"><i style={`width:${Math.round(leaseBar.ratio * 100)}%`} /></span> : null}
          </p>
        ) : null}
        {phase === "ready" && !gate.callout && face.callout === "review" ? <p class="callout callout-warn"><span class="callout-title"><AlertCircle size={16} aria-hidden="true" /><strong>{review.title}</strong></span><span>{review.sentence}</span></p> : null}
        {phase === "ready" && !gate.callout && face.callout === "done" ? <p class="callout callout-ok"><span class="callout-title"><Check size={16} aria-hidden="true" /><strong>{done.title}</strong></span>{done.line ? <span>{done.line}</span> : null}</p> : null}
        {phase === "ready" && !gate.callout && face.callout === "wait" && row.waitingReason && typeof row.waitingReason === "object" && typeof (row.waitingReason as { text?: unknown }).text === "string"
          ? <p class="callout">{(row.waitingReason as { text: string }).text}</p> : null}
        {chip ? (
          chip.copy
            ? <button type="button" class={`pill pill-${chip.tone}`} aria-label={chip.text} title={chip.text} onClick={() => copy(chip.copy!)}>{chip.text}</button>
            : <span class={`pill pill-${chip.tone}`}>{chip.text}</span>
        ) : null}
        {summary ? <section class="drawer-section"><h3>Summary</h3><p><Inline text={summary} /></p></section> : null}
        {phase === "ready" ? <AttachSection id={id} readOnly={!writeMode.value} noRemove={row.status === "done" || row.status === "cancelled" || row.phase === "done" || row.phase === "cancelled"} ordinals={sessionOrdinals(events)} saved={list(row.attachments) as SavedAttachment[]} /> : null}
        {sentLabel ? (
          <p class="callout callout-danger">
            <span class="callout-title"><strong>{sentLabel}</strong>{typeof sent?.rule === "string" && sent.rule ? <span>rule {sent.rule}</span> : null}</span>
            {typeof sent?.clause === "string" && sent.clause ? <span>Failing clause: "{sent.clause}"</span> : null}
          </p>
        ) : null}
        {acceptance.length ? (
          <section class="drawer-section">
            <div class="section-head">
              <h3>Acceptance</h3>
              {frozen ? <span class="meta">Frozen at claim</span> : null}
              {metLine ? <span class="meta">{metLine}</span> : null}
            </div>
            <ul class="checks">{acceptance.map((item) => {
              const state = item.state === "pass" ? "met" : item.state === "fail" ? "failed" : "pending"
              const Icon = item.state === "pass" ? Check : item.state === "fail" ? X : Square
              const gate = item.gate === "test" ? "test" : "review"
              const check = typeof item.check === "string" && item.check ? item.check : ""
              return <li key={String(item.id ?? item.text)}><Icon size={16} aria-hidden="true" /> <span><span class="clip">{state}</span>{String(item.text ?? "")}<span class="meta gate">gate {gate}{check ? ` · ${check}` : ""}</span></span></li>
            })}</ul>
          </section>
        ) : null}
        {journey ? <section class="drawer-section"><h3>Journey</h3><p class="meta">{journey}</p></section> : null}
        {questions.length ? (
          <section class="drawer-section">
            <div class="section-head"><h3>Questions</h3>{answered ? <span class="meta">{answered} answered</span> : null}</div>
            <ul class="threads">{questions.map((item) => <li key={String(item.at ?? item.question)}><p><b>{String(item.askedBy ?? "")}</b> · {item.state === "answered" ? "answered" : "open"}</p><p>{String(item.question ?? "")}</p>{typeof item.answer === "string" ? <p><b>{String(item.answeredBy ?? "")}</b> {item.answer}</p> : null}</li>)}</ul>
          </section>
        ) : null}
        {phase === "ready" ? <LinkedSection relations={row.relations as Record<string, unknown> | undefined} rollup={row.rollup as { done?: number; total?: number } | undefined} selfDone={face.badge === "Done"} onOpen={(next) => { openId.value = next }} /> : null}
        {usageText ? (
          <section class="drawer-section">
            <h3>Usage</h3>
            <p>
              {typeof usage.tokens === "number" ? <span title={String(Math.trunc(usage.tokens))}>{formatTokenCount(usage.tokens)} tokens</span> : null}
              {typeof usage.tokens === "number" && typeof usage.cost_usd === "number" ? " · " : ""}
              {typeof usage.cost_usd === "number" ? formatCost(usage.cost_usd) : null}
              {usageLine(usage, 0) && fileLabel ? " · " : ""}
              {fileLabel ? <button type="button" class="usage-files" aria-expanded={filesOpen ? "true" : "false"} onClick={() => setFilesOpen((value) => !value)}><span class="chev"><ChevronRight size={16} aria-hidden="true" /></span>{fileLabel}</button> : null}
            </p>
            {filesOpen ? <ul class="files">{evidence.map((item) => <li key={String(item.path ?? item)}>{String(item.path ?? item)}</li>)}</ul> : null}
          </section>
        ) : null}
        {visible.length ? (
          <section class="drawer-section">
            <h3>Timeline</h3>
            <ul class="timeline">
              {visible.map((group) => <TimelineBlock key={group.key} group={group} expanded={opened[group.key] ?? group.open} onToggle={(next) => setOpened((current) => ({ ...current, [group.key]: next }))} />)}
            </ul>
            {timeline.length > shown || older ? <button type="button" class="btn btn-ghost" onClick={() => { setShown((value) => value + 20); if (older) loadOlder() }}>Show older</button> : null}
          </section>
        ) : null}
      </div>
      <div class="drawer-foot">
        {phase === "ready" && gate.hold ? <DecisionHoldView hold={gate.hold} /> : phase === "ready" ? <ActionRow item={withGroup(record, id)} place="drawer" retry={gate.retry ?? undefined} onDecide={gate.mark} /> : null}
        {phase === "ready" ? <Button label="Copy CLI" icon={Copy} class="quiet" onClick={() => { const command = copyCommand(withGroup(record ?? { id }, id)); if (command) void navigator.clipboard?.writeText(command) }} /> : null}
      </div>
    </Drawer>
  )
}

export function openFromHash(): void {
  if (typeof location === "undefined") return
  const params = hashParams(location.hash)
  const next = params.get("card") || params.get("record") || ""
  if (openId.value !== next) openId.value = next
}
