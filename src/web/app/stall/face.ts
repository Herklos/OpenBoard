import type { NeedRow } from "../model.ts"
import { formatReset } from "./time.ts"
import type { StallBlocker, StallTrigger } from "./types.ts"

export type StuckFace = {
  chip: string
  title: string
  pill: string
  tone: "warn" | "info"
  line: string
  meta?: string
  error?: string
  hint?: string
  loop?: boolean
  actions: { id: string; label: string; aria?: string }[]
}

type LoopBits = { reason?: string; attempts?: number; sessions?: string[]; error?: string }

const LOOP_HINT = "Fix the cause first, or it will likely fail the same way."

function loopInfo(item: NeedRow): LoopBits | null {
  const parked = item.parked
  if (!parked || typeof parked !== "object") return null
  const info = parked as LoopBits
  if (info.reason !== "loop_guard") return null
  return info
}

function roleOf(id: string): string {
  return id.startsWith("runner:") ? id.slice("runner:".length) : ""
}

function joinedTrigger(item: NeedRow): StallTrigger | null {
  const trigger = item.trigger
  if (!trigger || typeof trigger !== "object") return null
  const row = trigger as StallTrigger
  return typeof row.id === "string" && row.id ? row : null
}

export function loopPauseLabel(attempts: number | undefined, n: number, identical = true): string {
  if (attempts === 1) return "Paused again after the same failure"
  return `Paused after ${n} ${identical ? "identical " : ""}failures`
}

export function stuckPill(face: StuckFace): string {
  return face.tone === "info" ? "pill pill-info" : "pill pill-warn"
}

export function stuckFace(item: NeedRow, blockers: StallBlocker[], now = new Date()): StuckFace | null {
  const id = String(item.id ?? "")
  const loop = loopInfo(item)
  if (loop) {
    const n = loop.attempts ?? loop.sessions?.length ?? 0
    const role = String(item.owner_role ?? item.role ?? "builder")
    const error = typeof loop.error === "string" ? loop.error.split("\n")[0] : ""
    return {
      chip: id,
      title: String(item.title ?? id),
      pill: loopPauseLabel(loop.attempts, n),
      tone: "warn",
      line: `${role} · ${n} sessions`,
      ...(error ? { error } : {}),
      hint: LOOP_HINT,
      loop: true,
      actions: [],
    }
  }
  const joined = joinedTrigger(item)
  if (joined) {
    const n = joined.starts ?? 0
    const error = (joined.error ?? "").split("\n")[0]
    return {
      chip: joined.id,
      title: joined.title || String(item.title ?? joined.id),
      pill: "Trigger card",
      tone: "warn",
      line: item.reason === "daily_limit" ? `Used ${n} sessions today.` : `Failed ${n} ${n === 1 ? "time" : "times"} in a row. Inspect before resuming.`,
      ...(error ? { error } : {}),
      actions: [{ id: "inspect_card", label: `Inspect ${joined.id}` }],
    }
  }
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
      tone: "warn",
      line: sessions ? `${sessions.used} of ${sessions.limit} sessions used today.${hm ? ` Resets at ${hm}.` : ""}` : "Today's session limit is used.",
      ...(heavy ? { meta: `${holding(daily)} · ${heavy}` } : { meta: holding(daily) }),
      actions: [{ id: "raise_limit", label: "Raise limit", aria: "Raise limit in Settings" }, { id: "open_agents", label: "Open Agents" }],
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
      tone: "warn",
      line: `${spent} used today.${hm ? ` Resumes at ${hm}.` : ""}`,
      meta: `${holding(usage)} · running sessions finished`,
      actions: [{ id: "resume_usage", label: hm ? `Resume until ${hm}` : "Resume until reset" }, { id: "raise_limit", label: "Raise limit", aria: "Raise limit in Settings" }],
    }
  }
  if (id === "runner:paused" || role === "paused") {
    const n = paused?.readyBlockedCount ?? 0
    return {
      chip: "runner",
      title: "Runner paused",
      pill: "Paused by you",
      tone: "info",
      line: n === 1 ? "1 Ready card is waiting." : `${n} Ready cards are waiting.`,
      actions: [{ id: "resume_runner", label: "Resume runner" }],
    }
  }
  if (!role || role === "daily_limit" || !suspended) return null
  const hm = when(suspended)
  const trigger = suspended?.triggerCard
  const times = trigger?.starts ? ` after ${trigger.id} failed ${trigger.starts} ${trigger.starts === 1 ? "time" : "times"} in a row` : ""
  return {
    chip: role,
    title: `${role} suspended${hm ? ` until ${hm}` : ""}`,
    pill: holding(suspended),
    tone: "warn",
    line: trigger ? `Suspended${times}. Its error is below.` : "Suspended until you resume it.",
    ...(trigger?.error ? { error: trigger.error } : {}),
    actions: [
      { id: "resume_role", label: `Resume ${role}` },
      ...(trigger ? [{ id: "inspect_card", label: `Inspect ${trigger.id}` }] : []),
    ],
  }
}
