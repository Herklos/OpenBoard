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
import { bulkApprovable, eb, ec, el, en, questionFormKey, questionReplacesCard, settledFilterOptions } from "./settled/copy.ts"
import { QuestionCard, QuestionForm } from "./settled/question-card.tsx"
import { useActionWatch } from "./settled/follow.tsx"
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
  return en("section",
    en("h2", "Context & rules ", count),
    el("article", { class: "need sugg", "data-suggestions-need": true },
      ec("div", "t", en("b", count === 1 ? "1 suggestion" : `${count} suggestions`), en("span", meta)),
      eb("btn btn-ghost", { onClick: review }, "Review"),
    ),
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
    return ec("div", "split",
      goal ? en("section", en("h3", "Goal"), en("p", goal)) : null,
      acceptance.length ? en("section", en("h3", "Acceptance"), en("ul", acceptance.map((text) => en("li", text)))) : null,
    )
  }
  const options = list(item.options)
  if (kind === "decision" && options.length) {
    return ec("div", "split",
      options.map((option) => ec("section", "option",
        option.recommended ? ec("span", "pill pill-ok", "Recommended") : null,
        en("p", String(option.label ?? "")),
      )),
    )
  }
  const blockers = list(item.blockers)
  if (!blockers.length) {
    const lines = needSentences(item)
    const summary = typeof item.summary === "string" ? item.summary : ""
    if (!summary || lines.includes(summary)) return null
    return en("p", summary)
  }
  return ec("ul", "blockers",
    blockers.map((row) => en("li",
      ec("span", "pill pill-neutral", String(row.kind ?? "other")),
      en("span", String(row.cause ?? "")),
      ec("span", "meta", blockerAge(row.since ?? item.sinceUtc, item.ageSeconds)),
    )),
  )
}

function EmbeddedQuestion({ item }: { item: NeedRow }) {
  const question = item.question as { text?: string; route?: string; why?: string; ref?: number }
  const reason = question.why || question.route
  return el("div", { class: "q-embed", onClick: (event: Event) => event.stopPropagation() },
    ec("p", "q-text", question.text || ""),
    reason ? ec("p", "q-why", reason) : null,
    el(QuestionForm, { key: questionFormKey(item), item }),
  )
}

function NeedCard({ item, left, picked, onPick, causedBy, blockers = [] }: { item: NeedRow; left: number; picked: boolean; onPick: (id: string) => void; causedBy?: string; blockers?: StallBlocker[] }) {
  const card = useRef<HTMLElement>(null)
  const id = String(item.id ?? "")
  const asked = item.question && typeof item.question === "object" ? item : null
  const form = asked ? el(EmbeddedQuestion, { item }) : null
  if (asked && questionReplacesCard(item)) return el(QuestionCard, { item })
  const face = stuckFace(item, blockers)
  if (face) {
    const role = id.startsWith("runner:") ? id.slice("runner:".length) : ""
    const blocker = blockers.find((row) =>
      (row.reason === "daily_limit" && id === "runner:daily_limit")
      || (row.reason === "usage_stopped" && id === "runner:usage")
      || (row.reason === "paused" && id === "runner:paused")
      || (row.reason === "suspended" && row.roles !== "all" && row.roles.includes(role))
      || row.triggerCard?.id === id)
    const one = blocker && blocker.reason === "suspended" && blocker.roles !== "all" ? { ...blocker, roles: [role] } : blocker
    return ec("div", "need-mix", el(StuckNeed, { item, face, causedBy, blocker: one, onOpen: face.loop ? () => { openId.value = id } : undefined }), form)
  }
  const section = needSection(item)
  const tag = groupTag(item)
  const lines = needSentences(item)
  const openable = !/^(provider|runner|login|breaker):/.test(id)
  const pending = inboxItems.value.find((row) => row.state === "queued" && row.targetId === id)
  return el("article", { ref: card, class: "need", "data-row": true, "data-id": id, "data-stall": section === "stuck" ? "runner" : undefined, "data-caused-by": causedBy, tabIndex: -1, onClick: () => { if (openable) openId.value = id } },
    ec("header", "need-head",
      section === "approval" && bulkApprovable(item) ? el("input", { type: "checkbox", "aria-label": `Select ${id}`, checked: picked, onClick: (event: Event) => event.stopPropagation(), onChange: () => onPick(id) }) : null,
      el(IdChip, { id }),
      decisionTag(item) ? ec("span", "pill pill-info", decisionTag(item)) : null,
      en("h3", lines[0] || cardTitle(item)),
      ec("span", "age", ageLabel(item.ageSeconds)),
    ),
    ec("div", "status-line",
      el(Pill, { kind: PILL[section] }),
      en("span", lines.slice(1).join(" ")),
      tag ? ec("span", "pill pill-neutral", tag) : null,
    ),
    meta(item) ? ec("p", "meta", meta(item)) : null,
    el(Body, { item }),
    <ActionRow item={item} left={left} onExit={() => { if (card.current) focusAfterLeave(card.current) }} />,
    form,
    pending ? el(PendingAction, { action: pending.action, state: actionState({ writerAlive: writerAlive.value }, Date.now(), Date.now() - (pending.ageMs ?? 0)), onCancel: pending.requestId ? () => { void cancelQueued(pending.requestId).catch(() => 0) } : undefined }) : null,
  )
}

export function NeedsScreen() {
  const items = (needs.value.items ?? []) as NeedRow[]
  const blockers = asBlockers(needs.value.blockers)
  const orderedStuck = stuckOrder(items, blockers)
  const categories = kindFilters(items).filter((row) => row.id !== "all").map((row) => row.id === "stuck" ? { ...row, count: orderedStuck.length } : row)
  const settledCount = needs.value.settled?.rows?.length ?? 0
  const filterOptions = settledFilterOptions(categories, settledCount)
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
    return [{ id, seen: row as Seen, baseVersion: version }]
  })
  const active = filterOptions.some((row) => row.id === filter) ? filter : (filterOptions[0]?.id ?? "all")
  const showSettled = active === "all" || active === "settled"
  const visible = active === "all" ? items : active === "settled" ? [] : items.filter((item) => needSection(item) === active)
  const sections: SectionId[] = ["approval", "blocked", "question"]
  const stuckRows = (active === "all" || active === "stuck") ? orderedStuck : []
  const approve = async () => {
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
  }
  const age = oldestLine(items)
  useActionWatch()
  return el("div", { "data-needs-page": true },
    ec("header", "page-head",
      el("h1", { "data-screen-name": true, "data-needs-title": true, tabIndex: -1 }, "Needs me"),
      el("span", { "data-needs-count": true }, needsCount.value),
      age ? el("span", { "data-needs-age": true }, age) : null,
    ),
    filterOptions.length > 1 ? el(Segmented, { label: "Filters", value: active, options: filterOptions, onChange: setFilter }) : null,
    selected.length ? el("div", { class: "actions", "data-bulk": true },
      en("span", bar || `${selected.length} selected`),
      bar ? <progress data-bulk-progress value={mark} aria-label={bar} max={selected.length} /> : null,
      bar ? el("button", { type: "button", "data-bulk-stop": true, onClick: () => { stop.current = true } }, "Stop") : null,
      <ActionButton cardId="needs-bulk" action="bulk_approve" label={`Approve ${selected.length}`} send={approve} />,
    ) : null,
    items.length === 0 && !needs.value.suggestions?.count && !(showSettled && settledCount) ? el(EmptyState, { kind: "needs" }) : null,
    el("div", { "data-list": true },
      stuckRows.length ? el("section", { key: "stuck" },
        en("h2", sectionLabel("stuck"), " ", ec("span", "count", stuckRows.length)),
        stuckRows.map(({ item, causedBy }) => {
          const id = String(item.id ?? "")
          return el(NeedCard, { key: `${id}-${causedBy ?? ""}`, item, causedBy, blockers, left: 0, picked: selected.includes(id), onPick: pick })
        }),
      ) : null,
      sections.flatMap((section) => {
        const rows = visible.filter((item) => needSection(item) === section)
        if (!rows.length) return []
        return el("section", { key: section },
          en("h2", sectionLabel(section)),
          rows.map((item) => {
            const id = String(item.id ?? "")
            const ref = (item.question as { ref?: number } | undefined)?.ref
            return el(NeedCard, { key: questionFormKey(id, ref), item, left: remainingAfter(visible.indexOf(item), visible.length), picked: selected.includes(id), onPick: pick })
          }),
        )
      }),
      el(ContextRulesRow, { key: "context-rules" }),
      showSettled ? el(SettledSection, null) : null,
    ),
    el(RejectedCard, null),
  )
}
