import { useEffect, useState } from "preact/hooks"
import { liveEvents, loadCardEvents, loadRecord, needs, openId } from "./data.ts"
import { ActionRow } from "./actions.tsx"
import { Activity, AlertTriangle, Check, GitBranch, Play, Square, X } from "lucide-preact"
import { activityIconName } from "./activity-icon.ts"
import { commitChip, drawerMeta, durationLabel, elapsedClock, eventLine, historyLayout, offsetLabel, type TimelineEvent } from "./model.ts"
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

function parentOf(record: Record<string, unknown>): string {
  const link = list(record.links).find((row) => row.type === "part_of")
  return typeof link?.target === "string" ? link.target : ""
}

export function CardDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [record, setRecord] = useState<Record<string, unknown> | null>(null)
  const [events, setEvents] = useState<TimelineEvent[]>([])
  const [older, setOlder] = useState(false)
  useEffect(() => {
    let stop = false
    void loadRecord(id).then((row) => { if (!stop) setRecord(row) }).catch(() => { if (!stop) setRecord(null) })
    void loadCardEvents(id).then((page) => {
      if (stop) return
      setEvents((current) => {
        const seen = new Set(page.events.map((event) => event.seq))
        const extra = current.filter((event) => !seen.has(event.seq))
        return extra.length ? [...page.events, ...extra] : page.events
      })
      setOlder(page.truncated === true)
    }).catch(() => { if (!stop) setEvents([]) })
    return () => { stop = true }
  }, [id])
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
  const kind = String(record?.kind ?? "")
  const decision = kind === "decision"
  const pending = decision && (record?.status === "approved" || record?.status === "done")
  const chip = decision ? commitChip(record?.decisionFile, pending && !record?.decisionFile) : null
  const acceptance = list(record?.acceptance)
  const scope = record?.scope && typeof record.scope === "object" ? record.scope as { in?: unknown; out?: unknown } : {}
  const evidence = list(record?.evidence && typeof record.evidence === "object" ? (record.evidence as { files?: unknown }).files : [])
  const handoff = list(record?.handoffs)[0]
  const history = historyLayout(list(record?.history) as { ts?: string; milestone?: string; event?: string; reason?: string }[], events)
  const origin = events[0]?.t ?? ""
  const lease = record?.lease && typeof record.lease === "object" ? record.lease as { role?: string; model?: string; expiresAt?: string } : null
  const last = record?.last && typeof record.last === "object" ? record.last as { model?: string; role?: string } : null
  const usage = record?.usage && typeof record.usage === "object" ? record.usage as { tokens?: unknown; cost_usd?: unknown } : {}
  const branch = record?.branch && typeof record.branch === "object" ? (record.branch as { name?: string }).name : ""
  const meta = drawerMeta([
    { value: Array.isArray(record?.acceptance) ? acceptance.length : undefined, label: "criteria" },
    { value: record?.evidence ? evidence.length : undefined, label: "files" },
    { value: usage.tokens, label: "tokens" },
    { value: usage.cost_usd, label: "cost" },
    { value: branch },
  ])
  const copy = (path: string) => { void navigator.clipboard?.writeText(path) }
  return (
    <Drawer title={decision ? "Decision" : "Card"} onClose={onClose}>
      <header class="drawer-head">
        <IdChip id={id} />
        <p class="meta">{[kind, record?.domain, parentOf(record ?? {})].filter(Boolean).join(" · ")}</p>
        {decision && record?.domainTag ? <span class="pill pill-info">{String(record.domainTag)}</span> : null}
        <Button label="Close" icon={X} iconOnly onClick={onClose} />
      </header>
      <div class="drawer-body">
        <h2>{String(record?.title ?? "")}</h2>
        {record?.waitingReason && typeof record.waitingReason === "object" && typeof (record.waitingReason as { text?: unknown }).text === "string"
          ? <p class="status-line">{(record.waitingReason as { text: string }).text}</p> : null}
        <p class="status-line">{[lease?.role ?? last?.role, lease?.model ?? last?.model, elapsedClock(record?.ageSeconds), lease?.expiresAt ? `lease ${lease.expiresAt}` : ""].filter(Boolean).join(" · ")}</p>
        {meta ? <p class="meta">{meta}</p> : null}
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
      <footer class="drawer-foot"><ActionRow item={withGroup(record, id)} /></footer>
    </Drawer>
  )
}

export function openFromHash(): void {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""))
  const id = params.get("record") || params.get("card")
  if (id) openId.value = id
}
