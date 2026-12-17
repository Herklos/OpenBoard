import { useRef, useState } from "preact/hooks"
import { cancelQueued, dismissRejected, inboxItems, inboxRefused, needs, needsCount, openId, retryRejected, writeMode, writerAlive } from "./data.ts"
import { ActionRow } from "./actions.tsx"
import { ageLabel, blockerAge, cardTitle, decidePayload, decisionTag, groupTag, kindFilters, needSection, needSentences, oldestLine, sectionLabel, type NeedRow, type SectionId, type Seen } from "./model.ts"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { Segmented } from "./ui/segmented.tsx"
import { composerReadOnly } from "../text.ts"
import { actionState } from "./states.ts"
import { PendingAction } from "./states.tsx"
import { EmptyState } from "./states.tsx"
import { ActionButton } from "./ui/action-button.tsx"
import { approveBody, bulkLine, focusAfterLeave, remainingAfter, whenDone } from "./ui/action.ts"
import { runner, say } from "./ui/use-action.tsx"
import { toast } from "./ui/toast.tsx"

const PILL: Record<SectionId, string> = { approval: "approval", blocked: "blocked", question: "waiting" }

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row) => row && typeof row === "object") as Record<string, unknown>[] : []
}

function meta(item: NeedRow): string {
  const submitter = item.submitter && typeof item.submitter === "object" ? (item.submitter as { role?: unknown }).role : ""
  const role = item.owner_role ?? item.role ?? submitter
  const acceptance = list(item.acceptance).length
  const blockers = list(item.blockers).length
  return [item.domain, role, acceptance ? `${acceptance} criteria` : "", blockers ? `${blockers} blockers` : ""].filter(Boolean).join(" · ")
}

function Body({ item }: { item: NeedRow }) {
  const kind = String(item.kind ?? "")
  if (kind === "spec" || kind === "spec_row") {
    const goal = typeof item.goal === "string" ? item.goal.trim() : ""
    const acceptance = list(item.acceptance).map((row) => String(row.text ?? row).trim()).filter(Boolean)
    if (!goal && !acceptance.length) return null
    return (
      <div class="split">
        {goal ? <section><h3>Goal</h3><p>{goal}</p></section> : null}
        {acceptance.length ? <section><h3>Acceptance</h3><ul>{acceptance.map((text) => <li>{text}</li>)}</ul></section> : null}
      </div>
    )
  }
  const options = list(item.options)
  if (kind === "decision" && options.length) {
    return (
      <div class="split">
        {options.map((option) => (
          <section class="option">
            {option.recommended ? <span class="pill pill-ok">Recommended</span> : null}
            <p>{String(option.label ?? "")}</p>
          </section>
        ))}
      </div>
    )
  }
  const blockers = list(item.blockers)
  if (!blockers.length) {
    const lines = needSentences(item)
    const summary = typeof item.summary === "string" ? item.summary : ""
    if (!summary || lines.includes(summary)) return null
    return <p>{summary}</p>
  }
  return (
    <ul class="blockers">
      {blockers.map((row) => (
        <li>
          <span class="pill pill-neutral">{String(row.kind ?? "other")}</span>
          <span>{String(row.cause ?? "")}</span>
          <span class="meta">{blockerAge(row.since ?? item.sinceUtc, item.ageSeconds)}</span>
        </li>
      ))}
    </ul>
  )
}

function NeedCard({ item, left, picked, onPick }: { item: NeedRow; left: number; picked: boolean; onPick: (id: string) => void }) {
  const id = String(item.id ?? "")
  const section = needSection(item)
  const tag = groupTag(item)
  const card = useRef<HTMLElement>(null)
  return (
    <article ref={card} class="need" data-row data-id={id} tabIndex={-1} onClick={() => { if (!id.startsWith("provider:") && !id.startsWith("runner:") && !id.startsWith("login:") && !id.startsWith("breaker:")) openId.value = id }}>
      <header class="need-head">
        {section === "approval" ? <input type="checkbox" aria-label={`Select ${id}`} checked={picked} onClick={(event) => event.stopPropagation()} onChange={() => onPick(id)} /> : null}
        <IdChip id={id} />
        {decisionTag(item) ? <span class="pill pill-info">{decisionTag(item)}</span> : null}
        <h3>{needSentences(item)[0] || cardTitle(item)}</h3>
        <span class="age">{ageLabel(item.ageSeconds)}</span>
      </header>
      <div class="status-line">
        <Pill kind={PILL[section]} />
        <span>{needSentences(item).slice(1).join(" ")}</span>
        {tag ? <span class="pill pill-neutral">{tag}</span> : null}
      </div>
      {meta(item) ? <p class="meta">{meta(item)}</p> : null}
      <Body item={item} />
      <ActionRow item={item} left={left} onExit={() => { if (card.current) focusAfterLeave(card.current) }} />
      {(() => {
        const pending = inboxItems.value.find((row) => row.state === "queued" && row.targetId === id)
        if (!pending) return null
        const state = actionState({ writerAlive: writerAlive.value }, Date.now(), Date.now() - (pending.ageMs ?? 0))
        return <PendingAction action={pending.action} state={state} onCancel={pending.requestId ? () => { void cancelQueued(pending.requestId) } : undefined} />
      })()}
    </article>
  )
}

export function NeedsScreen() {
  const items = (needs.value.items ?? []) as NeedRow[]
  const filters = kindFilters(items)
  const [filter, setFilter] = useState("all")
  const [selected, setSelected] = useState<string[]>([])
  const [bar, setBar] = useState("")
  const [mark, setMark] = useState(0)
  const stop = useRef(false)
  const clickIds = useRef(new Map<string, string>())
  const pick = (id: string) => setSelected((prev) => prev.includes(id) ? prev.filter((row) => row !== id) : [...prev, id])
  const rowsOf = () => selected.flatMap((id) => {
    const item = items.find((row) => String(row.id ?? "") === id)
    const seen = item?.seen
    if (!item || !seen || typeof seen !== "object") return []
    const row = seen as { phase?: unknown; step?: unknown; pendingHash?: unknown }
    if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return []
    const version = typeof item.version === "number" ? item.version : undefined
    return [{ id, seen: { phase: row.phase, step: row.step, pendingHash: row.pendingHash } as Seen, baseVersion: version }]
  })
  const active = filters.some((row) => row.id === filter) ? filter : (filters[0]?.id ?? "all")
  const visible = active === "all" ? items : items.filter((item) => needSection(item) === active)
  const refused = inboxRefused.value
  const write = writeMode.value
  const sections: SectionId[] = ["approval", "blocked", "question"]
  return (
    <div data-needs-page>
      <header class="page-head">
        <h1 data-screen-name data-needs-title>Needs me</h1>
        <span data-needs-count>{needsCount.value}</span>
        {oldestLine(items) ? <span data-needs-age>{oldestLine(items)}</span> : null}
      </header>
      {filters.length > 1 ? <Segmented label="Filters" value={active} options={filters.map((row) => ({ id: row.id, label: `${row.label} ${row.count}` }))} onChange={setFilter} /> : null}
      {selected.length ? <div class="actions" data-bulk><span>{bar || `${selected.length} selected`}</span>{bar ? <progress data-bulk-progress value={mark} aria-label={bar} max={selected.length} /> : null}{bar ? <button type="button" data-bulk-stop onClick={() => { stop.current = true }}>Stop after this one</button> : null}<ActionButton cardId="needs-bulk" action="bulk_approve" label={`Approve ${selected.length}`} send={async () => {
        stop.current = false
        const rows = rowsOf()
        const result = await bulkLine(rows, async (row) => {
          const source = rows.find((item) => item.id === row.id)!
          const clickId = clickIds.current.get(row.id) ?? crypto.randomUUID()
          clickIds.current.set(row.id, clickId)
          const outcome = await whenDone(runner.start.bind(runner), {
            cardId: row.id, action: "approve", label: "Approve", baseVersion: row.baseVersion, left: 0,
            payload: approveBody(decidePayload("approve", row.id, source.seen), row.baseVersion, clickId),
          })
          if (outcome.ok) clickIds.current.delete(row.id)
          return outcome
        }, { onStep: (text) => { setBar(text); setMark(Number(/^Approving (\d+)/.exec(text)?.[1] ?? 0)) }, stopAfter: () => stop.current })
        setBar("")
        setMark(0)
        setSelected(result.failed)
        toast(result.toast)
        say(result.live, "polite")
        return { status: 202 }
      }} /></div> : null}
      {refused.length ? (
        <section class="card" data-rejected-files>
          <h2>Rejected inbox files</h2>
          <ul class="rejected-list">
            {refused.map((item) => (
              <li key={item.id}>
                <strong>{item.action}{item.target ? ` ${item.target}` : ""}</strong>
                <span>{item.message}{item.next ? ` ${item.next}` : ""}</span>
                <code>{item.path}</code>
                <span class="quiet">{ageLabel((item.ageMs ?? 0) / 1000)}</span>
                <span class="rejected-actions">
                  <ActionButton cardId={item.id} action="retry" label="Retry" variant="ghost" disabled={!write} title={write ? "Retry" : composerReadOnly} send={async () => { await retryRejected(item.id); return { status: 202 } }} />
                  <ActionButton cardId={item.id} action="dismiss" label="Dismiss" variant="ghost" disabled={!write} title={write ? "Dismiss" : composerReadOnly} send={async () => { await dismissRejected(item.id); return { status: 202 } }} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {items.length === 0 ? <EmptyState kind="needs" /> : null}
      <div data-list>
        {sections.map((section) => {
          const rows = visible.filter((item) => needSection(item) === section)
          if (!rows.length) return null
          return (
            <section>
              <h2>{sectionLabel(section)}</h2>
              {rows.map((item) => {
                const id = String(item.id ?? "")
                return <NeedCard key={id} item={item} left={remainingAfter(visible.indexOf(item), visible.length)} picked={selected.includes(id)} onPick={pick} />
              })}
            </section>
          )
        })}
      </div>
    </div>
  )
}
