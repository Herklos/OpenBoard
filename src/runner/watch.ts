import { appendActivity, shortenTarget } from "../activity.ts"
import { makeCause, runnerDiagDetail, sanitizeProviderText, type Cause } from "../cause.ts"
import { limitsFor } from "../config.ts"
import { hasOpenQuestion } from "../routing/questions.ts"
import { syncRoutingQuestions } from "../routing/runner.ts"
import type { Runner } from "./class.ts"
import { denialCause } from "./facts.ts"
import type { ActiveSession } from "./types.ts"

export function needsModelCheck(this: Runner, id: string): boolean {
  const session = this.active.get(id)
  if (!session) return false
  if (session.modelMismatch) return true
  return !session.stopping && !session.modelChecked && this.config().require_configured_model !== false
}
export function owns(this: Runner, id: string): boolean {
  const seen = new Set<string>()
  let cur = id
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    if (this.retained.has(cur)) return true
    const session = this.active.get(cur)
    if (session) return cur !== id || !session.stopping
    const parent = this.children.get(cur)
    if (!parent) return false
    cur = parent
  }
  return false
}
export function tracking(this: Runner, id: string): boolean {
  const seen = new Set<string>()
  let cur = id
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    if (this.active.has(cur) || this.retained.has(cur)) return true
    const parent = this.children.get(cur)
    if (!parent) return false
    cur = parent
  }
  return false
}
const CHILD_ID = /^[A-Za-z0-9_.:-]{1,200}$/
export function noteChild(this: Runner, parent: string, child: string): void {
  if (!child || child === parent || !CHILD_ID.test(child) || !this.tracking(parent)) return
  if (!this.active.has(parent) && !this.children.has(parent) && !this.retained.has(parent)) return
  this.children.set(child, parent)
}
export function keepChildren(this: Runner, id: string): void {
  const card = this.active.get(id)?.card || this.retained.get(id) || ""
  for (const [child, parent] of this.children) if (parent === id) this.retained.set(child, card)
}
export function childDone(this: Runner, id: string): void {
  const parent = this.children.get(id)
  const card = this.cardOf(id) || this.retained.get(id) || ""
  this.children.delete(id)
  this.retained.delete(id)
  for (const [child, owner] of this.children) {
    if (owner !== id) continue
    if (parent && parent !== child && this.tracking(parent)) this.children.set(child, parent)
    else { this.retained.set(child, card); this.children.delete(child) }
  }
}
export function cardOf(this: Runner, id: string): string | undefined {
  const seen = new Set<string>()
  let cur: string | undefined = id
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const session = this.active.get(cur)
    if (session && (cur !== id || !session.stopping)) return session.card
    const held = this.retained.get(cur)
    if (held) return held
    if (cur !== id && !this.children.has(cur) && !this.retained.has(cur)) return
    cur = this.children.get(cur)
  }
}
export function directoryOf(this: Runner, id: string): string | undefined {
  const card = this.cardOf(id)
  if (!card) return
  return this.deps.board.worktree(card)?.path
}
export function noteClaim(this: Runner, id: string): void {
  const session = this.active.get(id)
  if (!session) return
  const prev = session.lastClaimed
  session.claimedAny = true
  session.lastClaimed = this.deps.board.heldBy(id) ?? session.lastClaimed
  session.claimMs ??= this.deps.now().getTime() - session.startedAt
  if (!session.lastClaimed || session.lastClaimed === prev) return
  let step: string | undefined
  try {
    const record = this.deps.board.get(session.lastClaimed)
    const entry = record.flow[record.run.pos]
    if (entry && "step" in entry) step = entry.step
  } catch {}
  this.act({ session: id, role: session.role, type: "claim", card: session.lastClaimed, ...(step ? { step } : {}) })
}
export function checkModel(this: Runner, id: string, actual: string | undefined, configured: string | undefined): "skip" | "off" | "ok" | "unknown" | "mismatch" {
  const session = this.active.get(id)
  if (!session) return "skip"
  if (session.modelMismatch) return "mismatch"
  if (session.stopping) return "skip"
  if (session.modelChecked) return "skip"
  session.modelChecked = true
  if (this.config().require_configured_model === false) return "off"
  configured = session.override ? session.model : configured
  if (!actual || !configured) {
    this.deps.board.note("runner_model", {
      role: session.role, session: id, kind: "unknown",
      message: "the model in use could not be read",
    })
    return "unknown"
  }
  if (actual === configured) return "ok"
  session.modelMismatch = true
  session.stopping = true
  const cause = makeCause("model_mismatch", `configured ${configured}, in use ${actual}`, undefined, undefined, { configured, actual })
  void this.enqueue(() => this.stop(id, session, "model_mismatch", cause))
  return "mismatch"
}
export function noteText(this: Runner, id: string, text: string, final = false): void {
  const recordText = typeof this.deps.activityText === "function" ? this.deps.activityText() : this.deps.activityText
  if (!recordText) return
  const session = this.active.get(id)
  if (!session || (session.stopping && !final)) return
  const body = text.trim()
  if (!body) return
  const now = this.deps.now().getTime()
  if (!final && session.lastTextAt !== undefined && now - session.lastTextAt < 5_000) return
  session.lastTextAt = now
  this.act({ session: id, role: session.role, type: "text", text: body })
}
export function noteActivity(this: Runner, id: string): void {
  const now = this.deps.now().getTime()
  const seen = new Set<string>()
  let cur: string | undefined = id
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const session = this.active.get(cur)
    if (session && !session.stopping) session.lastActivity = now
    cur = this.children.get(cur)
  }
}
export function noteDenial(this: Runner, id: string, pending: { action: string; resource: string }, via: "plugin" | "client" = "plugin"): void {
  const session = this.active.get(id)
  if (!session || session.stopping) return
  void via
  const action = sanitizeProviderText(pending.action, 40)
  const resource = sanitizeProviderText(pending.resource, 300)
  session.lastDenial = { action, resource }
  const key = `${action}\0${resource}`
  const n = (session.denials.get(key) ?? 0) + 1
  session.denials.set(key, n)
  if (n < 3) return
  session.stopping = true
  void this.enqueue(() => this.stop(id, session, "permission_denied", denialCause(session.lastDenial!)))
}
export function permissionPending(this: Runner, id: string, pending: { tool: string; action: string; resource: string }): void {
  const session = this.active.get(id)
  if (!session || session.stopping) return
  session.stopping = true
  const cause = makeCause("permission_pending", pending.resource || pending.action || pending.tool)
  cause.tool = sanitizeProviderText(pending.tool)
  cause.action = sanitizeProviderText(pending.action)
  cause.resource = sanitizeProviderText(pending.resource)
  void this.enqueue(() => this.stop(id, session, "permission_pending", cause))
}
function askedQuestion(events: readonly { type: string; data: Record<string, unknown> }[], card: string, session: string): boolean {
  return events.some((event) => event.type === "block" && event.data.id === card && event.data.kind === "question" && event.data.session === session)
}

function holdCard(runner: Runner, id: string, session: ActiveSession): string | undefined {
  const card = session.lastClaimed ?? runner.deps.board.heldBy(id)
  if (card) return card
  const events = runner.deps.board.events
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!
    if (event.data.session === id && typeof event.data.id === "string") return event.data.id
  }
}

export function toolCalled(this: Runner, id: string, tool: string, ok: boolean, none?: boolean, extra?: { target?: string; ms?: number; call?: string }): void {
  try {
    const session = this.active.get(id)
    if (!session) return
    session.lastActivity = this.deps.now().getTime()
    session.lastTool = tool
    this.deps.board.note("runner_tool", { session: id, tool: sanitizeProviderText(tool, 80) })
    const target = extra?.target ? shortenTarget(extra.target, [this.deps.project, this.directoryOf(id)]) : undefined
    if (session.stopping) {
      this.act({
        session: id, role: session.role, type: "tool", tool, ok,
        ...(target ? { target } : {}),
        ...(typeof extra?.ms === "number" ? { ms: extra.ms } : {}),
        ...(extra?.call ? { call: extra.call } : {}),
      })
      return
    }
    session.steps++
    session.stepLimit = limitsFor(this.config(), this.deps.board.config.roles[session.role]).max_steps_per_session
    if (ok && ["board_submit", "board_verify", "board_request_approval", "board_answer", "board_escalate"].includes(tool)) session.progress = true
    if (ok && tool === "board_hold") {
      const card = holdCard(this, id, session)
      if (card && (hasOpenQuestion(this.deps.board.events, card) || askedQuestion(this.deps.board.events, card, id))) session.progress = true
    }
    if (ok && tool === "board_claim") {
      session.noneInARow = none ? session.noneInARow + 1 : 0
      if (!none) this.noteClaim(id)
    }
    this.act({
      session: id, role: session.role, type: "tool", tool, ok,
      ...(target ? { target } : {}),
      ...(typeof extra?.ms === "number" ? { ms: extra.ms } : {}),
      ...(extra?.call ? { call: extra.call } : {}),
    })
    const reason = session.noneInARow >= 2 ? "claim_none"
      : session.steps >= session.stepLimit ? "step_limit" : undefined
    if (reason) {
      session.stopping = true
      void this.enqueue(() => this.stop(id, session, reason))
    }
  } catch {}
}
export function sweep(this: Runner, ): Promise<void> {
  return this.enqueue(async () => {
    const cfg = this.config()
    const { board, now: clock } = this.deps
    if (board.writable) syncRoutingQuestions(board, this.deps.boardDir, clock())
    if (!await this.allowed(cfg)) return
    const now = this.deps.now().getTime()
    for (const [id, session] of this.active) {
      const idle = limitsFor(cfg, this.deps.board.config.roles[session.role]).idle_stop_seconds
      if (session.stopping) continue
      if (this.leaseDropped(id, session)) {
        await this.stop(id, session, "lease_expired")
        continue
      }
      if (session.waited) await this.checkWaited(id, session, Math.min(idle, 30) * 1000)
      else if (now - session.lastActivity > idle * 1000) {
        session.idleMs = now - session.lastActivity
        await this.stop(id, session, "idle")
      }
    }
    await this.run(cfg)
  })
}
export function leaseDropped(this: Runner, id: string, session: ActiveSession): boolean {
  const card = session.lastClaimed
  if (!card || this.deps.board.heldBy(id) === card) return false
  let held = false
  for (const event of this.deps.board.events) {
    if (event.data.id !== card) continue
    if (event.type === "claimed") {
      const lease = event.data.lease
      held = !!lease && typeof lease === "object" && (lease as { session?: unknown }).session === id
      continue
    }
    if (!held) continue
    if (event.type === "lease_expired" || event.type === "cancelled" || event.type === "requeued") return true
    if (event.type === "released" || event.type === "advanced" || event.type === "held" || event.type === "lease_released") held = false
  }
  return false
}
