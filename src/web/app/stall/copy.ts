import { bannerLine2 } from "../fallback/model.ts"
import { formatReset, relativeIn } from "./time.ts"
import type { StallBlocker } from "./types.ts"

export type StripButton = { id: string; label: string; aria?: string }

export type StallStripModel = {
  reason: StallBlocker["reason"]
  lead: string
  cause: string
  note?: string
  also?: string
  more?: number
  primary?: StripButton
  secondary?: StripButton
}

const TIE = ["usage_stopped", "daily_limit", "suspended", "paused"] as const

export function rankBlockers(blockers: StallBlocker[]): StallBlocker[] {
  const ranked = blockers.filter((row): row is StallBlocker & { reason: (typeof TIE)[number] } => row.readyBlockedCount > 0 && row.reason !== "offline")
  return ranked.slice().sort((a, b) => b.readyBlockedCount - a.readyBlockedCount || TIE.indexOf(a.reason) - TIE.indexOf(b.reason))
}

export function resumeRoleBodies(roles: StallBlocker["roles"]): { action: "runner_resume"; role: string }[] {
  const list = roles === "all" ? [] : roles.filter((role) => role.length > 0)
  return list.map((role) => ({ action: "runner_resume", role }))
}

function rolesOf(blocker: StallBlocker): string[] {
  return blocker.roles === "all" ? [] : blocker.roles.filter((role) => role.length > 0)
}

function lead(blocker: StallBlocker): string {
  const n = blocker.readyBlockedCount
  const cards = n === 1 ? "1 Ready card" : `${n} Ready cards`
  return blocker.reason === "paused" ? `${cards} ${n === 1 ? "is" : "are"} waiting.` : `${cards} can't start.`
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
  const after = trigger && trigger.starts ? ` after ${trigger.id} failed ${trigger.starts} ${trigger.starts === 1 ? "time" : "times"} in a row` : ""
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

export function stallFallbackNote(blocker: StallBlocker): { text: string; addLink: boolean } | null {
  const listed = blocker.roles === "all" ? "" : blocker.roles.length === 1 ? blocker.roles[0] ?? "" : ""
  const role = blocker.role || listed
  return bannerLine2({
    cause: blocker.causeKind,
    role,
    provider: blocker.provider,
    model: blocker.lastModel,
    cardId: blocker.triggerCard?.id,
    fallbackCount: blocker.fallbackCount ?? blocker.triedFallbacks?.length ?? 0,
    triedCount: blocker.triedFallbacks?.length ?? 0,
    parked: blocker.triggerCard?.parked,
  })
}

export function stallActive(blockers: StallBlocker[], running: number): boolean {
  return Boolean(rankBlockers(blockers)[0] && running === 0)
}

export function shortCause(blocker: StallBlocker, now = new Date()): string {
  const when = blocker.resetsAt ? formatReset(blocker.resetsAt, now) : ""
  if (blocker.reason === "daily_limit") {
    const n = blocker.dailySessions?.limit ?? 0
    return `daily limit of ${n} sessions reached.${when ? ` Resets at ${when}.` : ""}`
  }
  if (blocker.reason === "usage_stopped") return `usage limit reached.${when ? ` Resumes at ${when}.` : ""}`
  if (blocker.reason === "suspended") {
    const roles = rolesOf(blocker)
    const who = roles.length === 1 ? roles[0] : roles.length > 1 ? `${roles.length} roles` : "a role"
    return `${who} suspended${when ? ` until ${when}` : ""}.`
  }
  return "runner paused."
}

export function stallLiveLine(kind: "start" | "change" | "end", blocker: StallBlocker | null, now = new Date()): string {
  if (kind === "end" || !blocker) return "Board running again."
  if (blocker.reason === "paused") {
    const n = blocker.readyBlockedCount
    return `Runner paused. ${n === 1 ? "1 Ready card is" : `${n} Ready cards are`} waiting.`
  }
  const cards = blocker.readyBlockedCount === 1 ? "1 Ready card can't start" : `${blocker.readyBlockedCount} Ready cards can't start`
  if (kind === "change") return `Board still stalled: ${shortCause(blocker, now)}`
  return `Board stalled. ${cards}: ${shortCause(blocker, now)}`
}

export function popBlock(blocker: StallBlocker, now = new Date()): { text: string; lead: string; rest: string; primary?: StripButton; secondary?: StripButton; skip?: boolean } {
  const when = blocker.resetsAt ? formatReset(blocker.resetsAt, now) : ""
  const acts = buttons(blocker, now)
  if (blocker.reason === "paused") return { text: "Runner paused. Nothing starts until you resume it.", lead: "", rest: "", skip: true }
  if (blocker.reason === "daily_limit") {
    const heavy = blocker.triggerCard?.starts ? ` ${blocker.triggerCard.id} used ${blocker.triggerCard.starts}.` : ""
    const rest = `${when ? `Resets at ${when}.` : ""}${heavy}`.trim()
    return { text: `Daily limit reached.${rest ? ` ${rest}` : ""}`, lead: "Daily limit reached.", rest, ...acts }
  }
  if (blocker.reason === "usage_stopped") {
    const rest = when ? `Resumes at ${when}.` : ""
    return { text: `Usage limit reached.${rest ? ` ${rest}` : ""}`, lead: "Usage limit reached.", rest, ...acts }
  }
  const roles = rolesOf(blocker)
  const who = roles.length === 1 ? `${roles[0]} suspended` : roles.length === 2 ? `${roles[0]} and ${roles[1]} are suspended` : roles.length > 2 ? `${roles.length} roles are suspended` : "A role is suspended"
  const rest = `${when ? `until ${when}` : "until you resume it"}.`
  return { text: `${who} ${rest}`, lead: who, rest, ...acts }
}

export function stallStrip(blockers: StallBlocker[], now = new Date()): StallStripModel | null {
  const ranked = rankBlockers(blockers)
  const blocker = ranked[0]
  if (!blocker) return null
  const next = ranked[1]
  const extra = ranked.length - 2
  const acts = buttons(blocker, now)
  return {
    reason: blocker.reason,
    lead: lead(blocker),
    cause: causeOf(blocker, now),
    ...(noteOf(blocker) ? { note: noteOf(blocker) } : {}),
    ...(next ? { also: causeOf(next, now) } : {}),
    ...(extra > 0 ? { more: extra } : {}),
    ...acts,
  }
}
