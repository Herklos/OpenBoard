import type { ComponentChildren } from "preact"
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
import { Drawer, noteDrawerOpener } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { applyAttachmentTimeline, sessionOrdinals } from "./attachments/lines.ts"
import { LogEntry } from "./log/entry.tsx"
import { groupItems } from "./log/tools.ts"
import { clearSession, logHref, openLog, sessionInHash } from "./log/open.ts"
import { openSession } from "./route.ts"
import { AttachSection, type SavedAttachment } from "./attachments/section.tsx"
import { ParkCallout, type ParkedInfo } from "./stall/parked.tsx"
import { useRecordReload } from "./attachments/reload.ts"
import { DrawerQuestions } from "./settled/drawer-questions.tsx"
import { AH, BT, Btn, Div, GHOST, Spn } from "./log/dom.tsx"
void groupItems([])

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
const str = (value: unknown) => typeof value === "string" ? value : ""
const EVENT_ICON = { alert: AlertTriangle, check: Check, branch: GitBranch, play: Play, stop: Square, activity: Activity }
const CHILD_ICON: Record<ChildIconName, typeof Activity> = { ...EVENT_ICON, terminal: Terminal, file: FileText, pencil: Pencil, search: Search, shield: Check }
function shout(tone: string, Icon: typeof AlertTriangle, title: string, role: "alert" | undefined, ...rest: ComponentChildren[]) {
  return <p class={`callout callout-${tone}`} role={role}><Spn class="callout-title"><Icon size={16} {...AH} /><strong>{title}</strong></Spn>{rest}</p>
}
function section(title: string, ...rest: ComponentChildren[]) {
  return <section class="drawer-section"><h3>{title}</h3>{rest}</section>
}
function ChildIcon({ event }: { event: TimelineEvent }) {
  const Icon = CHILD_ICON[childIconName(event)]
  return <Icon size={14} {...AH} />
}
function groupOrigin(group: TimelineGroup): string {
  let origin = "", best = Infinity
  for (const event of group.events) {
    const ms = Date.parse(event.t)
    if (ms < best) { best = ms; origin = event.t }
  }
  return origin
}

function EventIcon({ event }: { event: TimelineEvent }) {
  const Icon = EVENT_ICON[activityIconName(`${event.kind ?? ""} ${event.verb}`)]
  return <Icon size={16} {...AH} />
}

function Inline({ text }: { text: string }) {
  return <>{inlineParts(text).map((part, index) => part.kind === "code" ? <code key={index}>{part.text}</code> : part.kind === "strong" ? <strong key={index}>{part.text}</strong> : part.kind === "em" ? <em key={index}>{part.text}</em> : part.text)}</>
}

function historyEvents(rows: Record<string, unknown>[]): TimelineEvent[] {
  return rows.flatMap((entry, index) => {
    const verb = str(entry.event) || str(entry.milestone)
    if (!verb) return []
    const by = entry.by && typeof entry.by === "object" ? entry.by as { role?: unknown; via?: unknown } : {}
    const reason = str(entry.reason), role = str(by.role), via = str(by.via), target = str(entry.milestone)
    return [{
      seq: typeof entry.seq === "number" ? entry.seq : -(index + 1),
      t: str(entry.ts),
      verb,
      kind: "history",
      ...(reason ? { reason } : {}),
      ...(role ? { role } : {}),
      ...(via ? { via } : {}),
      ...(target ? { target } : {}),
    }]
  })
}

function TimelineBlock({ group, expanded, onToggle }: { group: TimelineGroup; expanded: boolean; onToggle: (next: boolean) => void }) {
  const bits = [group.label, group.time, group.single ? "" : group.steps, group.single ? "" : group.outcome].filter(Boolean)
  if (group.single) {
    return <li class="timeline-line"><EventIcon event={{ seq: 0, t: "", verb: group.label }} /> <Spn>{bits.join(" · ")}</Spn></li>
  }
  return (
    <li>
      <Btn {...BT} class="timeline-toggle" aria-expanded={expanded ? "true" : "false"} onClick={() => onToggle(!expanded)} onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        onToggle(!expanded)
        event.currentTarget.focus()
      }}>
        <Spn class="chev"><ChevronRight size={16} {...AH} /></Spn>
        <EventIcon event={{ seq: 0, t: "", verb: group.outcome || group.label }} />
        <Spn>{bits.join(" · ")}</Spn>
      </Btn>
      {group.key.startsWith("session:") ? <a class="linkish cluster" href={logHref(group.key.slice(8))} onClick={(event) => { event.preventDefault(); noteDrawerOpener(event.currentTarget); openLog(group.key.slice(8), undefined, event.currentTarget) }}>View log</a> : null}
      {expanded ? <ul>{group.events.map((event) => {
        const label = eventLabel(event)
        return <li key={`${event.seq}-${event.target ?? ""}`} class="timeline-child"><ChildIcon event={event} /><Spn class="label" title={label}>{label}</Spn><time dateTime={event.t}>{childTime(groupOrigin(group), event.t)}</time></li>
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

function editHash(id: string, push: boolean): void {
  try {
    if (!id || typeof location === "undefined") return
    const params = hashParams(location.hash)
    if (push === (params.get("card") === id || params.get("record") === id)) return
    if (!push && (history.state as { obCard?: string } | null)?.obCard === id) { history.back(); return }
    for (const name of ["card", "record", "screen", "domain", "dscreen"]) params.delete(name)
    if (push) params.set("card", id)
    history[push ? "pushState" : "replaceState"](push ? { obCard: id } : null, "", location.pathname + location.search + formatHash(cardPath() || "/", params))
  } catch { /* unit tests have no document URL */ }
}

function cardHash(id: string): void { editHash(id, true) }
function dropCard(id: string): void { editHash(id, false) }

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
  const close = () => { clearSession(); dropCard(id); onClose() }
  useEffect(() => {
    if (!id) return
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
    const min = events.reduce((low, event) => Math.min(low, event.seq), 1 / 0)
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
  const ready = phase === "ready"
  const parked = parkedInfo(row, id)
  const gate = useDecision(id, ready ? face.badge : "")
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
  const journey = str(row.journey)
  const done = doneCopy(row)
  const runUnblock = (action: string) => {
    if (action.startsWith("open:")) { openId.value = action.slice(5); return }
    if (action === "file-spec") {
      try { sessionStorage.setItem("openboard-kind", "spec_row") } catch { /* private mode */ }
      panel.value = "new"
    }
  }
  if (openSession.value) return <LogEntry session={openSession.value} card={id} onClose={close} />
  return (
    <Drawer title={ready ? title : id} labelledBy={ready ? "card-title" : undefined} focusSelector={ready ? "#card-title" : undefined} onClose={close}>
      <Div class="drawer-head">
        <Div class="drawer-idrow">
          {id ? <IdChip id={id} /> : null}
          {ready && kindLine ? <p class="meta">{kindLine}</p> : null}
          {ready && decision && row.domainTag ? <Spn class="pill pill-info">{String(row.domainTag)}</Spn> : null}
          <Button label="Close (Esc)" icon={X} iconOnly onClick={close} />
        </Div>
        {ready ? <h2 id="card-title" class="drawer-title" tabIndex={-1}>{title}</h2> : null}
        {ready ? (
          <Div class="drawer-state">
            <Spn class={`pill pill-${gate.pill?.tone ?? face.tone}`}>{gate.pill?.text ?? face.badge}</Spn>
            {face.stepTotal > 0 ? <Spn class="meta">Step {face.stepN} of {face.stepTotal}</Spn> : null}
          </Div>
        ) : null}
        {ready && face.stepTotal > 0 ? (
          <Div class="stepper" role="img" aria-label={`Step ${face.stepN} of ${face.stepTotal}: ${face.stage}`}>
            <Div class="stepper-bar">{[0, 1, 2, 3].map((index) => <i key={index} class={index < Math.min(4, face.stepN) ? "on" : ""} />)}</Div>
            <Div class="stepper-labels">{["Draft", "Ready", "Running", "Review", "Done"].map((label) => <Spn key={label} class={label === face.stage ? "now" : ""}>{label}</Spn>)}</Div>
          </Div>
        ) : null}
        {ready && metaLine ? <p class="meta">{metaLine}</p> : null}
      </Div>
      <p class="vh" role="status" aria-live="polite">{gate.live}</p>
      <Div class="drawer-body">
        {ready && parked ? <ParkCallout id={id} parked={parked} role={String(row.owner_role ?? row.role ?? "")} limit={dailyLimit()} record={row} /> : null}
        {phase === "loading" && skeleton ? <Div class="skeleton" {...AH}><Spn /><Spn /><Spn /></Div> : null}
        {phase === "error" ? <p class="callout">Could not load {id} <Button label="Retry" onClick={() => setAttempt((value) => value + 1)} /></p> : null}
        {phase === "missing" ? <p class="callout">{id} no longer exists <Button label="Close" onClick={close} /></p> : null}
        {ready && gate.callout ? <DecisionCalloutView callout={gate.callout} /> : null}
        {ready && !gate.callout && face.callout === "blocked" && !parked ? shout("danger", AlertTriangle, `Blocked: ${blocked.title}`, "alert", blocked.detail ? <Spn>{blocked.detail}</Spn> : null, unblocks.length ? <Spn class="actions">{unblocks.map((action) => <Button key={action.id} label={action.label} variant={action.id === unblockPrimary ? "accent" : "ghost"} onClick={() => runUnblock(action.id)} />)}</Spn> : null) : null}
        {ready && !gate.callout && face.callout === "running" ? shout("accent", Play, running.work, undefined, running.extra ? <Spn>{running.extra}</Spn> : null, running.leaseLeft ? <Spn class={leaseBar.warn ? "lease warn" : "lease"} {...AH}><i style={`width:${Math.round(leaseBar.ratio * 100)}%`} /></Spn> : null) : null}
        {ready && !gate.callout && face.callout === "review" ? shout("warn", AlertCircle, review.title, undefined, <Spn>{review.sentence}</Spn>) : null}
        {ready && !gate.callout && face.callout === "done" ? shout("ok", Check, done.title, undefined, done.line ? <Spn>{done.line}</Spn> : null) : null}
        {ready && !gate.callout && face.callout === "wait" && row.waitingReason && typeof row.waitingReason === "object" && typeof (row.waitingReason as { text?: unknown }).text === "string"
          ? <p class="callout">{(row.waitingReason as { text: string }).text}</p> : null}
        {chip ? (
          chip.copy
            ? <Btn {...BT} class={`pill pill-${chip.tone}`} aria-label={chip.text} title={chip.text} onClick={() => copy(chip.copy!)}>{chip.text}</Btn>
            : <Spn class={`pill pill-${chip.tone}`}>{chip.text}</Spn>
        ) : null}
        {summary ? section("Summary", <p><Inline text={summary} /></p>) : null}
        {ready ? <AttachSection id={id} readOnly={!writeMode.value} noRemove={row.status === "done" || row.status === "cancelled" || row.phase === "done" || row.phase === "cancelled"} ordinals={sessionOrdinals(events)} saved={list(row.attachments) as SavedAttachment[]} /> : null}
        {sentLabel ? (
          <p class="callout callout-danger">
            <Spn class="callout-title"><strong>{sentLabel}</strong>{str(sent?.rule) ? <Spn>rule {str(sent?.rule)}</Spn> : null}</Spn>
            {str(sent?.clause) ? <Spn>Failing clause: "{str(sent?.clause)}"</Spn> : null}
          </p>
        ) : null}
        {acceptance.length ? (
          <section class="drawer-section">
            <Div class="section-head">
              <h3>Acceptance</h3>
              {frozen ? <Spn class="meta">Frozen at claim</Spn> : null}
              {metLine ? <Spn class="meta">{metLine}</Spn> : null}
            </Div>
            <ul class="checks">{acceptance.map((item) => {
              const state = item.state === "pass" ? "met" : item.state === "fail" ? "failed" : "pending"
              const Icon = item.state === "pass" ? Check : item.state === "fail" ? X : Square
              const gate = item.gate === "test" ? "test" : "review"
              const check = str(item.check)
              return <li key={String(item.id ?? item.text)}><Icon size={16} {...AH} /> <Spn><Spn class="clip">{state}</Spn>{String(item.text ?? "")}<Spn class="meta gate">gate {gate}{check ? ` · ${check}` : ""}</Spn></Spn></li>
            })}</ul>
          </section>
        ) : null}
        {journey ? section("Journey", <p class="meta">{journey}</p>) : null}
        <DrawerQuestions questions={questions} />
        {ready ? <LinkedSection relations={row.relations as Record<string, unknown> | undefined} rollup={row.rollup as { done?: number; total?: number } | undefined} selfDone={face.badge === "Done"} onOpen={(next) => { openId.value = next }} /> : null}
        {usageText ? section("Usage", <p>
              {typeof usage.tokens === "number" ? <Spn title={String(Math.trunc(usage.tokens))}>{formatTokenCount(usage.tokens)} tokens</Spn> : null}
              {typeof usage.tokens === "number" && typeof usage.cost_usd === "number" ? " · " : ""}
              {typeof usage.cost_usd === "number" ? formatCost(usage.cost_usd) : null}
              {usageLine(usage, 0) && fileLabel ? " · " : ""}
              {fileLabel ? <Btn {...BT} class="usage-files" aria-expanded={filesOpen ? "true" : "false"} onClick={() => setFilesOpen((value) => !value)}><Spn class="chev"><ChevronRight size={16} {...AH} /></Spn>{fileLabel}</Btn> : null}
            </p>, filesOpen ? <ul class="files">{evidence.map((item) => <li key={String(item.path ?? item)}>{String(item.path ?? item)}</li>)}</ul> : null) : null}
        {visible.length ? section("Timeline", <ul class="timeline">
              {visible.map((group) => <TimelineBlock key={group.key} group={group} expanded={opened[group.key] ?? group.open} onToggle={(next) => setOpened((current) => ({ ...current, [group.key]: next }))} />)}
            </ul>, timeline.length > shown || older ? <Btn {...BT} class={GHOST} onClick={() => { setShown((value) => value + 20); if (older) loadOlder() }}>Show older</Btn> : null) : null}
      </Div>
      <Div class="drawer-foot">
        {ready && gate.hold ? <DecisionHoldView hold={gate.hold} /> : ready ? <ActionRow item={withGroup(record, id)} place="drawer" retry={gate.retry ?? undefined} onDecide={gate.mark} /> : null}
        {ready ? <Button label="Copy CLI" icon={Copy} class="quiet" onClick={() => { const command = copyCommand(withGroup(record ?? { id }, id)); if (command) copy(command) }} /> : null}
      </Div>
    </Drawer>
  )
}

export function openFromHash(): void {
  if (typeof location === "undefined") return
  const picked = sessionInHash(location.hash)
  if (openId.value !== picked.card) openId.value = picked.card
  if (openSession.value !== picked.session) openSession.value = picked.session
}
