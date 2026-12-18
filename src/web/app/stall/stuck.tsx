import type { NeedRow } from "../model.ts"
import { IdChip } from "../ui/id-chip.tsx"
import { formatReset } from "./time.ts"
import { runStallAction } from "./act.ts"
import type { StallBlocker } from "./types.ts"

export type StuckFace = {
  chip: string
  title: string
  pill: string
  line: string
  meta?: string
  error?: string
  actions: { id: string; label: string }[]
}

function roleOf(id: string): string {
  return id.startsWith("runner:") ? id.slice("runner:".length) : ""
}

export function stuckFace(item: NeedRow, blockers: StallBlocker[], now = new Date()): StuckFace | null {
  const id = String(item.id ?? "")
  const role = roleOf(id)
  if (item.kind !== "runner" && id !== "runner:daily_limit") return null
  const daily = blockers.find((row) => row.reason === "daily_limit")
  const usage = blockers.find((row) => row.reason === "usage_stopped")
  const paused = blockers.find((row) => row.reason === "paused")
  const suspended = blockers.find((row) => row.reason === "suspended" && (row.roles === "all" || row.roles.includes(role)))
  const when = (row?: StallBlocker) => row?.resetsAt ? formatReset(row.resetsAt, now) : ""
  const holding = (row?: StallBlocker) => {
    const n = row?.readyBlockedCount ?? 0
    return n === 1 ? "Holding 1 Ready card" : `Holding ${n} Ready cards`
  }
  if (id === "runner:daily_limit" || role === "daily_limit") {
    const sessions = daily?.dailySessions
    const hm = when(daily)
    const heavy = daily?.triggerCard?.starts ? `${daily.triggerCard.id} used ${daily.triggerCard.starts} sessions` : ""
    return {
      chip: "runner",
      title: "Daily session limit reached",
      pill: "Stops all roles",
      line: sessions ? `${sessions.used} of ${sessions.limit} sessions used today.${hm ? ` Resets at ${hm}.` : ""}` : "Today's session limit is used.",
      ...(heavy ? { meta: `${holding(daily)} · ${heavy}` } : { meta: holding(daily) }),
      actions: [{ id: "raise_limit", label: "Raise limit" }, { id: "open_agents", label: "Open Agents" }],
    }
  }
  if (id === "runner:usage" || role === "usage") {
    const hm = when(usage)
    const money = usage?.usage
    const spent = money ? money.key === "cost" ? `$${money.used} of $${money.limit}` : `${money.used} of ${money.limit}` : "today's limit"
    return {
      chip: "runner",
      title: "Usage limit reached",
      pill: "Stops all roles",
      line: `${spent} used today.${hm ? ` Resumes at ${hm}.` : ""}`,
      meta: `${holding(usage)} · running sessions finished`,
      actions: [{ id: "resume_usage", label: hm ? `Resume until ${hm}` : "Resume until reset" }, { id: "raise_limit", label: "Raise limit" }],
    }
  }
  if (id === "runner:paused" || role === "paused") {
    const n = paused?.readyBlockedCount ?? 0
    return {
      chip: "runner",
      title: "Runner paused",
      pill: "Paused by you",
      line: n === 1 ? "1 Ready card is waiting." : `${n} Ready cards are waiting.`,
      actions: [{ id: "resume_runner", label: "Resume runner" }],
    }
  }
  if (!role || role === "daily_limit") return null
  const hm = when(suspended)
  const trigger = suspended?.triggerCard
  const times = trigger?.starts ? ` after ${trigger.id} failed ${trigger.starts} times in a row` : ""
  return {
    chip: role,
    title: `${role} suspended${hm ? ` until ${hm}` : ""}`,
    pill: holding(suspended),
    line: trigger ? `Suspended${times}. Its error is below.` : "Suspended until you resume it.",
    ...(trigger?.error ? { error: trigger.error } : {}),
    actions: [
      { id: "resume_role", label: `Resume ${role}` },
      ...(trigger ? [{ id: "inspect_card", label: `Inspect ${trigger.id}` }] : []),
    ],
  }
}

export function StuckNeed({ item, face, causedBy, blocker }: { item: NeedRow; face: StuckFace; causedBy?: string; blocker?: StallBlocker }) {
  const id = String(item.id ?? "")
  const go = (action: string) => {
    const card = blocker?.triggerCard?.id ?? ""
    void runStallAction(action, blocker, card)
  }
  return (
    <article class="need" data-row data-id={id} data-stall="runner" data-caused-by={causedBy} tabIndex={-1}>
      <header class="need-head">
        <IdChip id={face.chip} />
        <h3>{face.title}</h3>
      </header>
      <div class="status-line">
        <span class="pill pill-warn">{face.pill}</span>
        <span>{face.line}</span>
      </div>
      {face.meta ? <p class="meta">{face.meta}</p> : null}
      {face.error ? <pre class="need-err">{face.error}</pre> : null}
      <div class="action-row"><div class="actions">
        {face.actions.map((action) => <button type="button" class="btn btn-ghost" key={action.id} onClick={() => go(action.id)}>{action.label}</button>)}
      </div></div>
    </article>
  )
}


