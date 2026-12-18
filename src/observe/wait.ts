import type { BoardRecord } from "../store.ts"
import { hasOpenQuestion } from "../routing/questions.ts"
import { clip, isObject, type JournalEvent } from "./shared.ts"

function mergeWaitOf(events: readonly JournalEvent[], id: string): { branch: string; base: string } | undefined {
  let wait: { branch: string; base: string } | undefined
  for (const event of events) {
    if (event.data.id !== id) continue
    if (event.type === "worktree_unblocked" || event.type === "worktree_created" || event.type === "worktree_reused" || event.type === "worktree_removed") {
      wait = undefined
      continue
    }
    if (event.type !== "worktree_waiting") continue
    const branch = clip(event.data.branch)
    const base = clip(event.data.base)
    if (branch && base) wait = { branch, base }
  }
  return wait
}

function lastStopFor(events: readonly JournalEvent[], id: string): JournalEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.type !== "runner_stopped") continue
    const data = event.data
    if (data.id === id || data.record === id || data.resume_for === id || (isObject(data.diag) && data.diag.card === id)) return event
  }
}

export function waitingReason(input: {
  column: string
  depends: string[]
  gate: { on: boolean; why: string; usageStopped: boolean }
  busy: boolean
  leaseActive: boolean
  triggered: boolean
  heldText?: string
  approvalText?: string
  id?: string
  events?: readonly JournalEvent[]
  leaseExpired?: boolean
  guard?: { code: string; text: string }
}): { kind?: string; code: string; text: string; ids?: string[] } | undefined {
  const asked = !!(input.id && input.events && hasOpenQuestion(input.events, input.id))
  if (asked && (input.column === "in_progress" || input.column === "in_review" || input.column === "failed"))
    return { kind: "question", code: "question", text: "Waiting for an answer." }
  if (input.column !== "queued" && input.column !== "held" && input.column !== "needs_you") return
  if (asked) return { kind: "question", code: "question", text: "Waiting for an answer." }
  if (input.depends.length) return { code: "blocked_by", text: `waiting on ${input.depends.join(", ")}`, ids: input.depends }
  if (input.column === "queued" && input.guard) return { kind: "guard", code: input.guard.code, text: input.guard.text }
  if (input.column === "needs_you") return { code: "needs_approval", text: input.approvalText || "Needs approval" }
  if (input.column === "held") return { code: "held", text: input.heldText || "Held" }
  const events = input.events ?? []
  const merge = input.id ? mergeWaitOf(events, input.id) : undefined
  if (merge) return { code: "merge_wait", text: `Waiting to merge ${merge.branch} into ${merge.base} first.` }
  if (input.gate.usageStopped) return { code: "usage_stopped", text: "Stopped: usage limit. New sessions are paused." }
  if (!input.gate.on) return { code: "no_runner", text: input.gate.why }
  if (input.leaseActive) return { code: "lease_active", text: "A session is running on this card." }
  if (input.busy) return { code: "role_busy", text: "The runner is at its session cap." }
  if (input.leaseExpired) return { code: "lease_expired", text: "The lease expired." }
  const stop = input.id ? lastStopFor(events, input.id) : undefined
  if (stop?.data.reason === "step_limit") return { code: "step_limit", text: "The last session stopped at the step limit." }
  const cause = stop && isObject(stop.data.cause) ? stop.data.cause : undefined
  if (typeof cause?.status === "number") {
    const provider = clip(cause.provider) || "provider"
    return { code: "provider_failing", text: `${provider} is failing (HTTP ${cause.status}).` }
  }
  if (!input.triggered) return { code: "not_triggered", text: "no trigger matches" }
  return { code: "queued", text: "Queued" }
}

export function failureOf(record: BoardRecord, events: readonly JournalEvent[], atFallback?: string): { code: string; text: string; at: string; session?: string; role?: string } | undefined {
  const id = record.id
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    const data = event.data
    const mine = data.id === id || data.record === id || data.resume_for === id || (isObject(data.diag) && data.diag.card === id)
    if (!mine) continue
    if (event.type === "advanced" && (data.status === "done" || data.phase === "done")) return
    if (event.type === "runner_stopped" && data.outcome === "advanced") return
    const session = typeof data.session === "string" ? data.session : undefined
    const role = typeof data.role === "string" ? data.role : undefined
    const who = { ...(session ? { session } : {}), ...(role ? { role } : {}) }
    if (event.type === "runner_stopped" && (data.outcome === "failed" || data.reason === "lease_expired")) {
      const cause = isObject(data.cause) ? data.cause : undefined
      const code = data.reason === "lease_expired" ? "lease_expired" : typeof cause?.kind === "string" ? cause.kind : typeof data.reason === "string" ? data.reason : "failed"
      const text = clip(cause?.message) || clip(data.reason) || code
      return { code, text, at: event.ts, ...who }
    }
    if (event.type === "requeued") {
      const text = clip(data.note) || clip(data.reason) || "requeued"
      return { code: "requeued", text, at: event.ts, ...who }
    }
    if ((event.type === "held" || event.type === "rejected") && typeof data.reason === "string" && data.reason.startsWith("rejected:")) {
      const text = clip(data.reason.slice("rejected:".length).trim()) || "rejected"
      return { code: "rejected", text, at: event.ts, ...who }
    }
  }
  const evidence = record.run.last?.evidence
  if (isObject(evidence) && typeof evidence.exit_code === "number" && evidence.exit_code !== 0 && atFallback) {
    return { code: "check", text: `exit ${evidence.exit_code}`, at: atFallback, ...(record.run.last?.role ? { role: record.run.last.role } : {}) }
  }
}
