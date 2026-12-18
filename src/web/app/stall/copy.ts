import { formatReset, relativeIn } from "./time.ts"
import type { StallBlocker } from "./types.ts"

export type StripButton = { id: string; label: string; aria?: string }

export type StallStripModel = {
  reason: StallBlocker["reason"]
  lead: string
  cause: string
  note?: string
  also?: string
  primary?: StripButton
  secondary?: StripButton
}

function rolesOf(blocker: StallBlocker): string[] {
  return blocker.roles === "all" ? [] : blocker.roles
}

function lead(blocker: StallBlocker): string {
  const n = blocker.readyBlockedCount
  const cards = n === 1 ? "1 Ready card" : `${n} Ready cards`
  return blocker.reason === "paused" ? `${cards} are waiting.` : `${cards} can't start.`
}

function until(blocker: StallBlocker, now: Date): string {
  if (!blocker.resetsAt) return "you resume it"
  const hm = formatReset(blocker.resetsAt, now)
  const rel = relativeIn(blocker.resetsAt, now)
  return rel ? `${hm} (${rel})` : hm
}

function suspendedCause(blocker: StallBlocker, now: Date): string {
  const roles = rolesOf(blocker)
  const when = until(blocker, now)
  const trigger = blocker.triggerCard
  const after = trigger && trigger.starts ? ` after ${trigger.id} failed ${trigger.starts} times in a row` : ""
  if (roles.length === 1) return `${roles[0]} is suspended until ${when}${after}.`
  if (roles.length === 2) return `${roles[0]} and ${roles[1]} are suspended until ${when}.`
  if (roles.length > 2) return `${roles.length} roles are suspended until ${when}.`
  return `A role is suspended until ${when}.`
}

function causeOf(blocker: StallBlocker, now: Date): string {
  if (blocker.reason === "paused") return "The runner is paused. Nothing starts until you resume it."
  if (blocker.reason === "daily_limit") {
    const sessions = blocker.dailySessions
    const used = sessions ? sessions.limit : 0
    const when = until(blocker, now)
    const heavy = blocker.triggerCard && blocker.triggerCard.starts ? ` ${blocker.triggerCard.id} used ${blocker.triggerCard.starts} of them.` : ""
    return `All roles used today's ${used} sessions. Resets at ${when}.${heavy}`
  }
  if (blocker.reason === "usage_stopped") {
    const usage = blocker.usage
    const money = usage?.key === "cost" ? `$${usage.used} of $${usage.limit}` : usage ? `${usage.used} of ${usage.limit}` : "today's usage limit"
    return `Agents stopped at today's usage limit (${money}). Resumes at ${until(blocker, now)}.`
  }
  if (blocker.reason === "suspended") return suspendedCause(blocker, now)
  return "The board is offline."
}

function noteOf(blocker: StallBlocker): string | undefined {
  const trigger = blocker.triggerCard
  if (blocker.reason !== "suspended" || !trigger) return undefined
  const code = trigger.errorCode ? `Last error: ${trigger.errorCode}. ` : ""
  if (trigger.parked) return `${code}${trigger.id} is parked in Needs me, so resuming won't retry it.`
  return `${code}Resuming now would run ${trigger.id} again.`
}

function buttons(blocker: StallBlocker, now: Date): { primary?: StripButton; secondary?: StripButton } {
  const trigger = blocker.triggerCard
  const inspect = trigger ? { id: "inspect_card", label: `Inspect ${trigger.id}` } : undefined
  if (blocker.reason === "suspended") {
    const roles = rolesOf(blocker)
    const resume = { id: "resume_role", label: roles.length > 1 ? "Resume all" : `Resume ${roles[0] ?? "role"}` }
    if (trigger && !trigger.parked && inspect) return { primary: inspect, secondary: resume }
    return { primary: resume, secondary: inspect }
  }
  if (blocker.reason === "daily_limit") {
    return { primary: { id: "raise_limit", label: "Raise limit", aria: "Raise limit in Settings" }, secondary: inspect }
  }
  if (blocker.reason === "paused") return { primary: { id: "resume_runner", label: "Resume runner" } }
  if (blocker.reason === "usage_stopped") {
    return {
      primary: { id: "resume_usage", label: `Resume until ${formatReset(blocker.resetsAt, now)}` },
      secondary: { id: "raise_limit", label: "Raise limit", aria: "Raise limit in Settings" },
    }
  }
  return {}
}

export function stallActive(blockers: StallBlocker[], running: number): boolean {
  const leadBlocker = blockers.find((row) => row.readyBlockedCount > 0 && row.reason !== "offline")
  return Boolean(leadBlocker && running === 0)
}

export function stallStrip(blockers: StallBlocker[], now = new Date()): StallStripModel | null {
  const ranked = blockers.filter((row) => row.readyBlockedCount > 0 && row.reason !== "offline")
  const blocker = ranked[0]
  if (!blocker) return null
  const next = ranked[1]
  const acts = buttons(blocker, now)
  return {
    reason: blocker.reason,
    lead: lead(blocker),
    cause: causeOf(blocker, now),
    ...(noteOf(blocker) ? { note: noteOf(blocker) } : {}),
    ...(next ? { also: causeOf(next, now) } : {}),
    ...acts,
  }
}
