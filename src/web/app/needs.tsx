import { useRef, useState } from "preact/hooks"
import { cancelQueued, go, inboxItems, needs, needsCount, openId, writerAlive } from "./data.ts"
import { RejectedCard } from "./rejected/card.tsx"
import { ActionRow } from "./actions.tsx"
import { ageLabel, blockerAge, cardTitle, decidePayload, decisionTag, groupTag, kindFilters, needSection, needSentences, oldestLine, sectionLabel, type NeedRow, type SectionId, type Seen } from "./model.ts"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { Segmented } from "./ui/segmented.tsx"
import { stuckOrder } from "./stall/order.ts"
import { stuckFace, StuckNeed } from "./stall/stuck.tsx"
import { asBlockers, type StallBlocker } from "./stall/types.ts"
import { actionState } from "./states.ts"
import { PendingAction } from "./states.tsx"
import { EmptyState } from "./states.tsx"
import { ActionButton } from "./ui/action-button.tsx"
import { approveBody, bulkLine, focusAfterLeave, remainingAfter, whenDone } from "./ui/action.ts"
import { runner, say } from "./ui/use-action.tsx"
import { QuestionCard } from "./settled/question-card.tsx"
import { SettledSection } from "./settled/settled-section.tsx"
import { toast } from "./ui/toast.tsx"

const PILL: Record<SectionId, string> = { stuck: "blocked", approval: "approval", blocked: "blocked", question: "waiting" }

function ContextRulesRow() {
  const summary = needs.value.suggestions
  const count = summary?.count ?? 0
  if (!count) return null
  const refs = summary?.refs ?? []
  const shown = refs.slice(0, 5)
  const extra = refs.length - shown.length
  const oldest = summary?.oldest ? Date.parse(summary.oldest) : NaN
  const age = Number.isFinite(oldest) ? ageLabel(Math.max(0, (Date.now() - oldest) / 1000)) : ""
  const meta = `${shown.join(" · ")}${extra > 0 ? ` · +${extra} more` : ""}${age ? ` · oldest ${age}` : ""}`
  const review = () => { go("#/product/context"); window.setTimeout(() => document.getElementById("suggestions")?.scrollIntoView(), 50) }
  return (
    <section>
      <h2>Context & rules {count}</h2>
      <article class="need sugg" data-suggestions-need>
        <div class="t"><b>{count === 1 ? "1 suggestion" : `${count} suggestions`}</b><span>{meta}</span></div>
        <button type="button" class="btn btn-ghost" onClick={review}>Review</button>
      </article>
    </section>
  )
}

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

function NeedCard({ item, left, picked, onPick, causedBy, blockers = [] }: { item: NeedRow; left: number; picked: boolean; onPick: (id: string) => void; causedBy?: string; blockers?: StallBlocker[] }) {
  const id = String(item.id ?? "")
  if (item.question && typeof item.question === "object") return <QuestionCard item={item} />
  const face = stuckFace(item, blockers)
  if (face) {
    const role = id.startsWith("runner:") ? id.slice("runner:".length) : ""
    const blocker = blockers.find((row) => row.reason === "daily_limit" && id === "runner:daily_limit")
      ?? blockers.find((row) => row.reason === "usage_stopped" && id === "runner:usage")
      ?? blockers.find((row) => row.reason === "paused" && id === "runner:paused")
      ?? blockers.find((row) => row.reason === "suspended" && row.roles !== "all" && row.roles.includes(role))
      ?? blockers.find((row) => row.triggerCard?.id === id)
    const one = blocker && blocker.reason === "suspended" && blocker.roles !== "all" ? { ...blocker, roles: [role] } : blocker
    return <StuckNeed item={item} face={face} causedBy={causedBy} blocker={one} onOpen={face.loop ? () => { openId.value = id } : undefined} />
  }
  const section = needSection(item)
  const tag = groupTag(item)
  const card = useRef<HTMLElement>(null)
  return (
    <article ref={card} class="need" data-row data-id={id} data-stall={section === "stuck" ? "runner" : undefined} data-caused-by={causedBy} tabIndex={-1} onClick={() => { if (!id.startsWith("provider:") && !id.startsWith("runner:") && !id.startsWith("login:") && !id.startsWith("breaker:")) openId.value = id }}>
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
  const blockers = asBlockers(needs.value.blockers)
  const orderedStuck = stuckOrder(items, blockers)
  const filters = kindFilters(items).map((row) => row.id === "stuck" ? { ...row, count: orderedStuck.length } : row)
  const settledCount = needs.value.settled?.rows?.length ?? 0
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
  const active = filter === "settled" || filters.some((row) => row.id === filter) ? filter : (filters[0]?.id ?? "all")
  const visible = active === "all" ? items : active === "settled" ? [] : items.filter((item) => needSection(item) === active)
  const filterOptions = [...filters.map((row) => ({ id: row.id, label: `${row.label} ${row.count}` })), ...(settledCount > 0 ? [{ id: "settled", label: `Settled ${settledCount}` }] : [])]
  const sections: SectionId[] = ["approval", "blocked", "question"]
  const stuckRows = (active === "all" || active === "stuck") ? orderedStuck : []
  return (
    <div data-needs-page>
      <header class="page-head">
        <h1 data-screen-name data-needs-title>Needs me</h1>
        <span data-needs-count>{needsCount.value}</span>
        {oldestLine(items) ? <span data-needs-age>{oldestLine(items)}</span> : null}
      </header>
      {filterOptions.length > 1 ? <Segmented label="Filters" value={active} options={filterOptions} onChange={setFilter} /> : null}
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
      {items.length === 0 && !(needs.value.suggestions?.count) ? <EmptyState kind="needs" /> : null}
      <div data-list>
        {stuckRows.length ? (
          <section key="stuck">
            <h2>{sectionLabel("stuck")} <span class="count">{stuckRows.length}</span></h2>
            {stuckRows.map(({ item, causedBy }) => {
              const id = String(item.id ?? "")
              return <NeedCard key={`${id}-${causedBy ?? ""}`} item={item} causedBy={causedBy} blockers={blockers} left={0} picked={selected.includes(id)} onPick={pick} />
            })}
          </section>
        ) : null}
        {sections.flatMap((section) => {
          const rows = visible.filter((item) => needSection(item) === section)
          const block = rows.length ? (
            <section key={section}>
              <h2>{sectionLabel(section)}</h2>
              {rows.map((item) => {
                const id = String(item.id ?? "")
                return <NeedCard key={id} item={item} left={remainingAfter(visible.indexOf(item), visible.length)} picked={selected.includes(id)} onPick={pick} />
              })}
            </section>
          ) : null
          return block
        })}
        <ContextRulesRow key="context-rules" />
        <SettledSection />
      </div>
      <RejectedCard />
    </div>
  )
}
