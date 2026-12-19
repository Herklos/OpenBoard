import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { readAgentModels } from "../agent-models.ts"
import { makeCause, type Cause } from "../cause.ts"
import { familyOf, loadRunnerConfig, type RunnerConfig } from "../config.ts"
import { usageStopReport } from "../stats.ts"
import { openRunnerSessions } from "../status.ts"
import type { BoardRecord } from "../store.ts"
import type { Unmerged } from "../worktree.ts"
import { appendActivity } from "../activity.ts"
import { escalateFailedQuestions, syncRoutingQuestions } from "../routing/runner.ts"
import { runnerNextSessions, type WorktreeNote } from "./next.ts"
import { runnerAvailability, type ActiveSession, type Fallback, type RunnerDeps, type RunnerGate, type StartResult } from "./types.ts"
import * as start from "./start.ts"
import * as watch from "./watch.ts"
import * as halt from "./halt.ts"

type Slot = { dir: string; key: string; role: string }
const slots: Slot[] = []
let slotSeq = 0

export interface Runner {
  start(role: string, skill?: string, probe?: string, preferId?: string, fallback?: Fallback, previous?: Cause, intend?: string): Promise<string | false>
  startBody(role: string, skill?: string, probe?: string, preferId?: string, fallback?: Fallback, previous?: Cause, intend?: string): Promise<string | false>
  providersFor(role: string): string[]
  noteStart(session: ActiveSession, id: string | null, probe?: string, cause?: string): void
  startQuestionSession(pending: { id: string; ref: number; title?: string; question?: string; askedBy?: string; topic?: string }[]): Promise<boolean | "busy">
  startQuestionBody(pending: { id: string; ref: number; title?: string; question?: string; askedBy?: string; topic?: string }[], fallback?: Fallback, previous?: Cause): Promise<string | false>
  retryStart(session: ActiveSession, cause: Cause, id?: string, facts?: unknown): Promise<string | false>
  journalWait(note: WorktreeNote): void
  dependencyWait(record: BoardRecord, cfg: RunnerConfig): Unmerged | undefined
  ended(id: string, session: ActiveSession, value: unknown, rejected: boolean): void
  checkWaited(id: string, session: ActiveSession, graceMs?: number): Promise<void>
  readSession(id: string): Promise<unknown>
  finishEnded(id: string, session: ActiveSession, value: unknown, rejected: boolean): Promise<void>
  causeOf(value: unknown, rejected: boolean): Cause | undefined
  needsModelCheck(id: string): boolean
  owns(id: string): boolean
  tracking(id: string): boolean
  noteChild(parent: string, child: string): void
  keepChildren(id: string): void
  childDone(id: string): void
  cardOf(id: string): string | undefined
  directoryOf(id: string): string | undefined
  noteClaim(id: string): void
  checkModel(id: string, actual: string | undefined, configured: string | undefined): "skip" | "off" | "ok" | "unknown" | "mismatch"
  noteText(id: string, text: string, final?: boolean): void
  noteActivity(id: string): void
  noteDenial(id: string, pending: { action: string; resource: string }, via?: "plugin" | "client"): void
  permissionPending(id: string, pending: { tool: string; action: string; resource: string }): void
  toolCalled(id: string, tool: string, ok: boolean, none?: boolean, extra?: { target?: string; ms?: number; call?: string }): void
  sweep(): Promise<void>
  leaseDropped(id: string, session: ActiveSession): boolean
  stop(id: string, session: ActiveSession, reason: string, cause?: Cause, why?: string, probe?: boolean): Promise<void>
  resumeDue(): Promise<Map<string, string>>
  providerReset(provider: string, ts: string, credentials?: string): Promise<string | undefined>
  providerPause(provider: string): Promise<Cause | undefined>
  pauseProvider(role: string, cause: Cause, fallback?: boolean): Promise<void>
  suspend(role: string, cause: Cause | undefined, reason?: string): Promise<void>
  finish(id: string | null, session: ActiveSession, reason: string, fromSession?: Cause, why?: string, probeAttempt?: boolean, facts?: unknown, retrying?: boolean): Promise<void>
  fileFailureSignal(role: string, cause: Cause, day: string, threshold: number): void
  act(line: Parameters<typeof appendActivity>[1]): void
}


export class Runner {
  readonly deps: RunnerDeps
  active = new Map<string, ActiveSession>()
  children = new Map<string, string>()
  retained = new Map<string, string>()
  reserved = new Map<string, string>()
  refused = new Set<string>()
  chain = Promise.resolve()
  constructor(deps: RunnerDeps) {
    this.deps = deps
  }

  config(): RunnerConfig {
    return this.deps.config?.() ?? loadRunnerConfig(this.deps.boardDir)
  }

  enqueue(work: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(work).catch(() => {})
    return this.chain
  }

  live(): { role: string; session: string; steps: number; claimMs?: number }[] {
    return [...this.active.entries()].filter(([, session]) => !session.stopping).map(([session, active]) => ({
      role: active.role, session, steps: active.steps, ...(active.claimMs === undefined ? {} : { claimMs: active.claimMs }),
    }))
  }

  trigger(): Promise<void> {
    return this.enqueue(() => this.run(this.config()))
  }

  /** Stop sessions. `write` records `runner_stopped` while this process still owns the journal. */
  halt(write: boolean, reason = "demoted"): Promise<void> {
    const live = [...this.active]
    for (const id of [...this.children.keys()]) this.childDone(id)
    for (const [, session] of live) session.stopping = true
    if (write) for (const [id, session] of live) void this.finish(id, session, reason)
    else this.active.clear()
    return this.enqueue(async () => {
      for (const [id] of live) {
        try { await this.deps.client.interrupt(id) } catch {}
      }
    })
  }

  refuse(reason: string) {
    if (this.refused.has(reason)) return
    const kind = /sandbox/.test(reason) ? "sandbox" : /read-only|read_only/.test(reason) ? "read_only" : "unknown"
    this.deps.board.note("runner_refused", { reason, cause: makeCause(kind, reason) })
    this.refused.add(reason)
  }

  gate(cfg: RunnerConfig = this.config()): RunnerGate {
    return runnerAvailability(cfg, this.deps.env, this.deps.sandbox, existsSync(join(this.deps.boardDir, "runner.stop")))
  }

  breakerStopPath(): string {
    return join(this.deps.boardDir, "runner.stop")
  }

  clearStaleBreakerStop() {
    const today = this.deps.now().toISOString().slice(0, 10)
    const path = this.breakerStopPath()
    if (existsSync(path)) {
      let text = ""
      try { text = readFileSync(path, "utf8") } catch { text = "" }
      const tripped = this.deps.board.runner.breaker?.tripped
      if (text === "breaker\n" && (!tripped || tripped.day !== today)) {
        try { rmSync(path) } catch { /* the next sweep tries again */ }
      }
    }
    const tally = this.deps.board.runner.breaker
    if (!tally?.day || tally.day === today) return
    if (!tally.tripped && tally.starts === 0 && tally.exhausted === 0) return
    this.deps.board.note("runner_breaker_reset", { role: tally.tripped?.role ?? tally.last?.role ?? "" })
  }

  armBreaker(cfg: RunnerConfig) {
    const limit = cfg.breaker?.max_failures_per_day ?? 10
    if (limit === 0) return
    const day = this.deps.now().toISOString().slice(0, 10)
    const tally = this.deps.board.runner.breaker
    if (!tally || tally.day !== day) return
    if (tally.starts + tally.exhausted < limit) return
    const path = this.breakerStopPath()
    if (!existsSync(path)) writeFileSync(path, "breaker\n")
    if (tally.tripped?.day === day) return
    const last = tally.last
    this.deps.board.note("runner_breaker_tripped", {
      count: tally.starts + tally.exhausted, role: last?.role ?? "", day,
      ...(last?.cause ? { cause: last.cause } : {}),
    })
  }

  async allowed(cfg: RunnerConfig): Promise<boolean> {
    const { board } = this.deps
    if (!board.writable) return false
    this.clearStaleBreakerStop()
    this.armBreaker(cfg)
    const gate = this.gate(cfg)
    if (gate.refused) this.refuse(gate.refused)
    if (gate.runner !== "on") {
      if (gate.stop) for (const [id, session] of this.active) await this.stop(id, session, gate.stop, undefined, gate.why)
      return false
    }
    return true
  }

  /** Journal a crossing and refuse new sessions. A session already running is left to finish. */
  blockNewSessions(): boolean {
    const limits = this.deps.board.config.usage?.stop
    if (!limits) return false
    const now = this.deps.now()
    let report = usageStopReport(this.deps.board.events, limits, now)
    for (const item of report.journal) this.deps.board.note("runner_usage_stopped", item)
    if (report.journal.length) report = usageStopReport(this.deps.board.events, limits, now)
    return report.stopped
  }

  async run(cfg: RunnerConfig) {
    const { board, now } = this.deps
    const routed = board.writable ? syncRoutingQuestions(board, this.deps.boardDir, now()) : { enabled: false, pending: [] }
    if (!await this.allowed(cfg)) return
    if (this.blockNewSessions()) return
    const due = await this.resumeDue()
    const families: Record<string, string | undefined> = {}
    for (const [role, def] of Object.entries(board.config.roles)) {
      if (!def.independent_of) continue
      families[role] = await schedulingFamily(this, role)
    }
    if (routed.enabled && routed.pending.length) {
      const plannerDef = board.config.roles.planner
      const retryAt = board.runner.retryUntil.planner
      const plannerReady = !!plannerDef && plannerDef.mode !== "interactive" && !(retryAt && Date.parse(retryAt) > now().getTime())
      const busy = [...this.active.values()].some((session) => session.cause === "question_open" && !session.stopping)
      const day = now().toISOString().slice(0, 10)
      const room = this.active.size < cfg.max_concurrent && (board.runner.days[day] ?? 0) < cfg.max_sessions_per_day
      const occ = this.occupied()
      const free = occ.total < cfg.max_concurrent && occ.role("planner") < this.roleCap("planner", cfg)
      if (!busy && plannerReady && !board.runner.suspended.planner && room && free) {
        if ((await this.startQuestionSession(routed.pending)) === false) escalateFailedQuestions(board, routed.pending, this.deps.boardDir)
      }
    }
    while (board.writable && this.active.size < cfg.max_concurrent
      && (board.runner.days[now().toISOString().slice(0, 10)] ?? 0) < cfg.max_sessions_per_day) {
      const active = [...this.active.entries()].map(([session, row]) => ({ role: row.role, session, held: !!board.heldBy(session) }))
      board.sweep()
      const plan = runnerNextSessions(board, now(), { cfg, families, project: this.deps.project, active })
      for (const note of plan.notes) this.journalWait(note)
      const next = plan.next[0]
      if (!next || !board.writable) return
      const probe = due.get(next.role)
      if (probe) due.delete(next.role)
      if (!await this.start(next.role, next.skill, probe, undefined, undefined, undefined, next.record.id)) {
        if (Object.hasOwn(board.runner.suspended, next.role)) continue
        return
      }
    }
  }

  /**
   * Start a role now, ignoring triggers. Guards, the human gate, the sandbox, an independent family,
   * the daily cap, a suspension and the owner role still apply.
   */
  forceStart(role: string, id?: string): Promise<StartResult> {
    return new Promise((resolve, reject) => {
      void this.enqueue(() => this.forceStartNow(role, id).then(resolve, reject))
    })
  }

  async forceStartNow(role: string, id?: string): Promise<StartResult> {
    if (role === "owner") return { ok: false, code: "owner_only", message: "The owner role is never started.", next: "Choose a work role." }
    if (this.deps.board.config.roles[role]?.mode === "interactive")
      return { ok: false, code: "interactive_role", message: `Role ${role} is interactive.`, next: "Choose a work role." }
    const cfg = this.config()
    const gate = this.gate(cfg)
    if (gate.runner !== "on") {
      const message = gate.refused ?? gate.why
      return { ok: false, code: "runner_refused", message, next: gate.stop === "stop_file" ? "Remove .board/runner.stop, then retry openboard start." : "Fix the runner gate, then retry openboard start." }
    }
    if (this.blockNewSessions())
      return { ok: false, code: "usage_stopped", message: "Today's usage reached a stop threshold.", next: "Resume with openboard runner resume usage." }
    const { board, now } = this.deps
    const suspended = board.runner.suspended[role]
    if (suspended) return { ok: false, code: "suspended", message: `Role ${role} is suspended until ${suspended.until}.`, next: `Resume with openboard runner resume ${role}.` }
    const spec = board.config.roles[role]
    if (!spec) return { ok: false, code: "unknown_role", message: `Unknown role ${role}.`, next: "Use a role from .board/config.yaml." }
    const day = now().toISOString().slice(0, 10)
    if ((board.runner.days[day] ?? 0) >= cfg.max_sessions_per_day)
      return { ok: false, code: "daily_limit", message: "The daily session cap is reached.", next: "Wait until the next UTC day." }
    const sessions = [...this.active.values()].filter((session) => session.role === role && !session.stopping)
    const cap = spec.class === "executor" && spec.isolation !== "worktree" ? Math.min(cfg.max_per_role, 1) : cfg.max_per_role
    if (sessions.length >= cap) return { ok: false, code: "role_busy", message: `Role ${role} is already at its session cap.`, next: "Wait for the current session to finish." }
    if (this.active.size >= cfg.max_concurrent) return { ok: false, code: "busy", message: "The runner is at max_concurrent.", next: "Wait for a session to finish." }
    let eligible = board.eligible(role)
    if (spec.independent_of) {
      const family = await schedulingFamily(this, role)
      if (family === undefined) return { ok: false, code: "family_unknown", message: `Role ${role} has no readable model family.`, next: "Set the agent model, then retry openboard start." }
      eligible = eligible.filter(({ run }) => run.last && run.last.family !== family)
    }
    if (id) {
      if (!board.records().some((record) => record.id === id))
        return { ok: false, code: "not_found", message: `No record ${id}.`, next: "Use openboard list." }
      if (!eligible.some((record) => record.id === id))
        return { ok: false, code: "not_eligible", message: `${id} is not eligible for ${role}.`, next: "A guard, a dependency or a human gate still blocks it." }
      if (spec.isolation === "worktree") {
        const wait = this.dependencyWait(eligible.find((record) => record.id === id)!, cfg)
        if (wait) return { ok: false, code: "waiting", message: `${id} waits: merge ${wait.branch} into ${wait.base} first.`, next: "Merge that branch with git, then retry." }
      }
    } else {
      if (spec.isolation === "worktree") eligible = eligible.filter((record) => !this.dependencyWait(record, cfg))
      if (!eligible.length) return { ok: false, code: "none", message: `No eligible record for ${role}.`, next: "File work, or clear the guard that blocks it." }
    }
    const session = await this.start(role, spec.skill, undefined, id)
    if (!session) return { ok: false, code: "start_failed", message: "The session did not start.", next: "Read the runner cause, then retry openboard start." }
    return { ok: true, session }
  }

  roleCap(role: string, cfg: RunnerConfig): number {
    const def = this.deps.board.config.roles[role]
    return def?.class === "executor" && def.isolation !== "worktree" ? Math.min(cfg.max_per_role, 1) : cfg.max_per_role
  }

  occupied(): { total: number; role: (role: string) => number } {
    const sessions = new Map<string, string>()
    for (const item of openRunnerSessions(this.deps.board.events)) sessions.set(item.session, item.role)
    for (const [id, session] of this.active) if (!session.stopping) sessions.set(id, session.role)
    for (const slot of slots) if (slot.dir === this.deps.boardDir) sessions.set(slot.key, slot.role)
    return { total: sessions.size, role: (role) => [...sessions.values()].filter((name) => name === role).length }
  }

  takeSlot(role: string): string | false {
    const cfg = this.config()
    const occ = this.occupied()
    if (occ.total >= cfg.max_concurrent || occ.role(role) >= this.roleCap(role, cfg)) return false
    const key = `slot:${++slotSeq}`
    slots.push({ dir: this.deps.boardDir, key, role })
    return key
  }

  dropSlot(key: string) {
    const at = slots.findIndex((slot) => slot.key === key)
    if (at >= 0) slots.splice(at, 1)
  }
}

for (const bag of [start, watch, halt]) {
  for (const [key, fn] of Object.entries(bag)) {
    if (typeof fn === "function") (Runner.prototype as unknown as Record<string, unknown>)[key] = fn
  }
}

function agentRoot(runner: Runner): string {
  return runner.deps.project ?? dirname(dirname(dirname(runner.deps.board.logPath)))
}

async function schedulingFamily(runner: Runner, role: string): Promise<string | undefined> {
  const { board, now } = runner.deps
  const row = board.runner.overrides?.[role]
  if (row?.model && !(row.until && Date.parse(row.until) <= now().getTime()))
    return familyOf(row.model, board.config.families)
  const disk = readAgentModels(agentRoot(runner), [role])[role]
  if (disk) return familyOf(disk, board.config.families)
  return runner.deps.familyOfAgent(role).catch(() => undefined)
}

export function attachRunner(runner: Runner) {
  const { board } = runner.deps
  const previous = board.onCommit
  board.onCommit = (event) => {
    try { previous?.(event) }
    finally {
      if (!event.type.startsWith("runner_") && event.type !== "config_reload_failed" && event.type !== "agents_changed")
        void runner.trigger()
    }
  }
}
