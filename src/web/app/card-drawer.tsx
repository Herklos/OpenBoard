import { useEffect, useState } from "preact/hooks"
import { liveEvents, loadCardEvents, loadRecord, needs, openId, panel } from "./data.ts"
import { ActionRow } from "./actions.tsx"
import { Activity, AlertTriangle, Check, Copy, GitBranch, Play, Square, X } from "lucide-preact"
import { activityIconName } from "./activity-icon.ts"
import { blockCopy, claimLine, commitChip, copyCommand, doneCopy, drawerFace, drawerMeta, durationLabel, eventLine, historyLayout, kindDomain, offsetLabel, reviewCopy, runningCopy, stateDwell, unblockActions, type TimelineEvent } from "./model.ts"
import { leaseView } from "./present.ts"
import { Drawer } from "./ui/drawer.tsx"
import { Button } from "./ui/button.tsx"
import { IdChip } from "./ui/id-chip.tsx"


function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : []
}

const EVENT_ICON = { alert: AlertTriangle, check: Check, branch: GitBranch, play: Play, stop: Square, activity: Activity }

function EventIcon({ event }: { event: TimelineEvent }) {
  const Icon = EVENT_ICON[activityIconName(`${event.kind ?? ""} ${event.verb}`)]
  return <Icon size={16} aria-hidden="true" />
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

function cardHash(id: string): void {
  try {
    if (typeof location === "undefined" || typeof history === "undefined") return
    const params = new URLSearchParams(location.hash.replace(/^#/, ""))
    if (params.get("card") === id || params.get("record") === id) return
    params.delete("record")
    params.set("card", id)
    history.pushState({ obCard: id }, "", `${location.pathname}${location.search}#${params.toString()}`)
  } catch { /* unit tests have no document URL */ }
}

function dropCard(id: string): void {
  try {
    if (typeof location === "undefined" || typeof history === "undefined") return
    const params = new URLSearchParams(location.hash.replace(/^#/, ""))
    if (params.get("card") !== id && params.get("record") !== id) return
    const state = history.state as { obCard?: string } | null
    if (state?.obCard === id) { history.back(); return }
    params.delete("card")
    params.delete("record")
    const next = params.toString()
    history.replaceState(null, "", `${location.pathname}${location.search}${next ? `#${next}` : ""}`)
  } catch { /* unit tests have no document URL */ }
}

export function CardDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [record, setRecord] = useState<Record<string, unknown> | null>(null)
  const [events, setEvents] = useState<TimelineEvent[]>([])
  const [older, setOlder] = useState(false)
  const [phase, setPhase] = useState<"loading" | "ready" | "error" | "missing">("loading")
  const [attempt, setAttempt] = useState(0)
  const [skeleton, setSkeleton] = useState(false)
  useEffect(() => { cardHash(id) }, [id])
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
  const scope = row.scope && typeof row.scope === "object" ? row.scope as { in?: unknown; out?: unknown } : {}
  const evidence = list(row.evidence && typeof row.evidence === "object" ? (row.evidence as { files?: unknown }).files : [])
  const handoff = list(row.handoffs)[0]
  const history = historyLayout(list(row.history) as { ts?: string; milestone?: string; event?: string; reason?: string }[], events)
  const origin = events[0]?.t ?? ""
  const usage = row.usage && typeof row.usage === "object" ? row.usage as { tokens?: unknown; cost_usd?: unknown } : {}
  const branch = row.branch && typeof row.branch === "object" ? (row.branch as { name?: string }).name : ""
  const meta = drawerMeta([
    { value: Array.isArray(row.acceptance) ? acceptance.length : undefined, label: "criteria" },
    { value: row.evidence ? evidence.length : undefined, label: "files" },
    { value: usage.tokens, label: "tokens" },
    { value: usage.cost_usd, label: "cost" },
    { value: branch },
  ])
  const copy = (path: string) => { void navigator.clipboard?.writeText(path) }
  const title = String(row.title ?? "").trim() || id
  const face = drawerFace({ ...row, id })
  const who = claimLine(row)
  const dwell = stateDwell(row)
  const metaLine = [who, dwell].filter(Boolean).join(" · ")
  const kindLine = kindDomain(row.kind, row.domain)
  const blocked = blockCopy(row)
  const running = runningCopy(row, events)
  const lease = row.lease && typeof row.lease === "object" ? row.lease as { expiresAt?: unknown; startedAt?: unknown } : null
  const leaseBar = leaseView(typeof lease?.startedAt === "string" ? lease.startedAt : undefined, typeof lease?.expiresAt === "string" ? lease.expiresAt : undefined, Date.now())
  const unblocks = unblockActions(row)
  const runUnblock = (action: string) => {
    if (action.startsWith("open:")) { openId.value = action.slice(5); return }
    if (action === "file-spec") {
      try { sessionStorage.setItem("openboard-kind", "spec_row") } catch { /* private mode */ }
      panel.value = "new"
    }
  }
  return (
    <Drawer title={phase === "ready" ? title : id} labelledBy={phase === "ready" ? "card-title" : undefined} focusSelector={phase === "ready" ? "#card-title" : undefined} onClose={close}>
      <header class="drawer-head">
        <div class="drawer-idrow">
          {id ? <IdChip id={id} /> : null}
          {phase === "ready" && kindLine ? <p class="meta">{kindLine}</p> : null}
          {phase === "ready" && decision && row.domainTag ? <span class="pill pill-info">{String(row.domainTag)}</span> : null}
          <Button label="Close (Esc)" icon={X} iconOnly onClick={close} />
        </div>
        {phase === "ready" ? <h2 id="card-title" class="drawer-title" tabIndex={-1}>{title}</h2> : null}
        {phase === "ready" ? (
          <div class="drawer-state">
            <span class={`pill pill-${face.tone}`}>{face.badge}</span>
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
      </header>
      <div class="drawer-body">
        {phase === "loading" && skeleton ? <div class="skeleton" aria-hidden="true"><span /><span /><span /></div> : null}
        {phase === "error" ? <p class="callout">Could not load {id} <Button label="Retry" onClick={() => setAttempt((value) => value + 1)} /></p> : null}
        {phase === "missing" ? <p class="callout">{id} no longer exists <Button label="Close" onClick={close} /></p> : null}
        {phase === "ready" && face.callout === "blocked" ? (
          <p class="callout callout-danger" role="alert">
            <strong>Blocked: {blocked.title}</strong>
            {blocked.detail ? <span>{blocked.detail}</span> : null}
            {unblocks.length ? <span class="actions">{unblocks.map((action) => <Button key={action.id} label={action.label} variant={action.id.startsWith("open:") ? "accent" : "ghost"} onClick={() => runUnblock(action.id)} />)}</span> : null}
          </p>
        ) : null}
        {phase === "ready" && face.callout === "running" ? (
          <p class="callout callout-accent">
            <strong>{running.work}</strong>
            {running.extra ? <span>{running.extra}</span> : null}
            {running.leaseLeft ? <span class={leaseBar.warn ? "lease warn" : "lease"} aria-hidden="true"><i style={`width:${Math.round(leaseBar.ratio * 100)}%`} /></span> : null}
          </p>
        ) : null}
        {phase === "ready" && face.callout === "review" ? <p class="callout callout-warn"><strong>{reviewCopy(row)}</strong></p> : null}
        {phase === "ready" && face.callout === "done" ? <p class="callout callout-ok"><strong>{doneCopy(row)}</strong></p> : null}
        {phase === "ready" && face.callout === "wait" && row.waitingReason && typeof row.waitingReason === "object" && typeof (row.waitingReason as { text?: unknown }).text === "string"
          ? <p class="callout">{(row.waitingReason as { text: string }).text}</p> : null}
        {chip ? (
          chip.copy
            ? <button type="button" class={`pill pill-${chip.tone}`} aria-label={chip.text} title={chip.text} onClick={() => copy(chip.copy!)}>{chip.text}</button>
            : <span class={`pill pill-${chip.tone}`}>{chip.text}</span>
        ) : null}
        {typeof record?.goal === "string" ? <section><h3>Goal</h3><p>{record.goal}</p></section> : null}
        {acceptance.length ? (
          <section><h3>Acceptance</h3><ul>{acceptance.map((row) => <li><span class={row.state === "pass" ? "pill pill-ok" : "pill pill-neutral"}>{row.state === "pass" ? "pass" : "pending"}</span> {String(row.text ?? "")}</li>)}</ul></section>
        ) : null}
        {list(scope.in).length || list(scope.out).length ? (
          <section class="split">
            <div><h3>In</h3><ul>{list(scope.in).map((row) => <li>{String(row)}</li>)}</ul></div>
            <div><h3>Out</h3><ul>{list(scope.out).map((row) => <li>{String(row)}</li>)}</ul></div>
          </section>
        ) : null}
        {evidence.length ? <section><h3>Evidence</h3><div class="chips">{evidence.map((row) => <span class="idchip">{String(row.path ?? row)}</span>)}</div></section> : null}
        {handoff ? <section><h3>Latest handoff</h3><p>{String(handoff.text ?? "")}</p></section> : null}
        <section>
          <h3>History</h3>
          {older ? <button type="button" class="btn btn-ghost" onClick={loadOlder}>Older</button> : null}
          <ol>
            {history.map((entry) => (
              <li>
                {entry.label}
                {entry.reason ? ` ${entry.reason}` : ""}
                {entry.changes.map((change) => ` ${change.field} ${change.from} -> ${change.to}`)}
                {entry.sessions.map((block) => (
                  <details open={block.open}>
                    <summary>{`${block.events.length} events`}</summary>
                    <ol>
                      {block.events.map((event) => (
                        <li><EventIcon event={event} /> {offsetLabel(origin, event.t)} {eventLine(event)} {durationLabel(event.durationMs)}</li>
                      ))}
                    </ol>
                  </details>
                ))}
              </li>
            ))}
          </ol>
        </section>
      </div>
      <footer class="drawer-foot">
        {phase === "ready" ? <ActionRow item={withGroup(record, id)} place="drawer" /> : null}
        {phase === "ready" ? <Button label="Copy CLI" icon={Copy} iconOnly onClick={() => { const command = copyCommand(withGroup(record ?? { id }, id)); if (command) void navigator.clipboard?.writeText(command) }} /> : null}
      </footer>
    </Drawer>
  )
}

export function openFromHash(): void {
  if (typeof location === "undefined") return
  const params = new URLSearchParams(location.hash.replace(/^#/, ""))
  const next = params.get("card") || params.get("record") || ""
  if (openId.value !== next) openId.value = next
}
