import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loginRefreshedAt } from "./login.ts"
import { appendActivity, shortenTarget } from "./activity.ts"
import { extractCause, lastAssistantText, makeCause, runnerDiagDetail, sanitizeProviderText, sessionFinished, unknownCause, type Cause, type RunnerDiag, type TokenUse } from "./cause.ts"
import { familyOf, limitsFor, loadRunnerConfig, triggerMatches, type RunnerConfig } from "./config.ts"
import { dependencies } from "./guards.ts"
import { usageStopReport } from "./stats.ts"
import { mergeWaits, openRunnerSessions } from "./status.ts"
import { currentBranch, ensureWorktree, unmergedDependency, type Unmerged } from "./worktree.ts"
import { sessionContext } from "./context.ts"
import { BoardError, claimOrder, type Board, type BoardRecord } from "./store.ts"

export type RunnerNext = { role: string; skill?: string; seq: number; record: BoardRecord }

export type WorktreeNote =
  | { type: "worktree_waiting"; id: string; target: string; branch: string; base: string }
  | { type: "worktree_unblocked"; id: string }

/** Cards the runner would start, oldest first, plus wait notes the runner loop may journal. Suspended and retrying roles are out. Worktree dependency waits and a verifier's own family are out. */
export function runnerNextSessions(board: Board, now: Date, opts: {
  cfg?: RunnerConfig
  families?: Readonly<Record<string, string | undefined>>
  project?: string
  active?: ReadonlyArray<{ role: string; session: string; held?: boolean }>
} = {}): { next: RunnerNext[]; notes: WorktreeNote[] } {
  const cfg = opts.cfg ?? board.config.runner
  const active = opts.active ?? []
  const rows: RunnerNext[] = []
  const notes: WorktreeNote[] = []
  for (const [role, def] of Object.entries(board.config.roles)) {
    if (role === "owner" || def.mode === "interactive" || Object.hasOwn(board.runner.suspended, role)) continue
    const retryAt = board.runner.retryUntil[role]
    if (retryAt && Date.parse(retryAt) > now.getTime()) continue
    const sessions = active.filter((session) => session.role === role)
    const cap = def.class === "executor" && def.isolation !== "worktree" ? Math.min(cfg.max_per_role, 1) : cfg.max_per_role
    if (sessions.length >= cap) continue
    let eligible = claimOrder(board, role, cfg.triggers, { readonly: true })
    if (def.isolation === "worktree") {
      eligible = eligible.filter((record) => {
        if (!opts.project) return !mergeWaits(board).has(record.id)
        const found = cardDependencyWait(board, record, opts.project, cfg)
        if (found.note) notes.push(found.note)
        return !found.wait
      })
    }
    const unheld = sessions.filter((session) => !session.held).length
    if (eligible.length <= unheld) continue
    if (def.independent_of) {
      const family = opts.families?.[role]
      if (family === undefined) continue
      eligible = eligible.filter(({ run }) => run.last && run.last.family !== family)
    }
    if (eligible.length <= unheld) continue
    for (const record of eligible.slice(unheld)) rows.push({ role, skill: def.skill, seq: record.seq, record })
  }
  const seen = new Set<string>()
  const next = rows.filter((row) => {
    if (seen.has(row.record.id)) return false
    seen.add(row.record.id)
    return true
  }).sort((a, b) => a.seq - b.seq || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0))
  return { next, notes }
}

/** Unmerged dependency work. `note` is set when a wait appears, changes, or clears. Callers journal it. */
export function cardDependencyWait(board: Board, record: BoardRecord, project: string | undefined, cfg: { base_branch?: string }): { wait?: Unmerged; note?: WorktreeNote } {
  const ids = dependencies(record)
  if (!project || !ids.length) return {}
  const existing = board.worktree(record.id)
  const base = cfg.base_branch || existing?.base || currentBranch(project)
  const wait = unmergedDependency(project, base, ids.map((id) => ({ id, tree: board.worktree(id), commit: board.get(id).run.last?.commit })))
  const current = mergeWaits(board).get(record.id)
  if (wait) {
    const note = !current || current.target !== wait.target || current.branch !== wait.branch || current.base !== wait.base
      ? { type: "worktree_waiting" as const, id: record.id, target: wait.target, branch: wait.branch, base: wait.base }
      : undefined
    return note ? { wait, note } : { wait }
  }
  if (current) return { note: { type: "worktree_unblocked", id: record.id } }
  return {}
}

export type ModelOverride = { providerID: string; id: string }

export type SessionClient = {
  create(agent: string, title: string, directory?: string, model?: ModelOverride): Promise<string>
  prompt(session: string, text: string): Promise<unknown>
  wait(session: string): Promise<unknown>
  interrupt(session: string): Promise<void>
  /** Session state after a stop, when wait has not returned. opencode 2.5 puts the provider error on context. */
  read?(session: string): Promise<unknown>
}

export type RunnerDeps = {
  board: Board
  boardDir: string
  now: () => Date
  client: SessionClient
  sandbox: "on" | "off" | "unavailable"
  env: Record<string, string | undefined>
  familyOfAgent: (agent: string) => Promise<string | undefined>
  config?: () => RunnerConfig
  fingerprint?: (role: string) => Promise<{ config: string; model: string }>
  /** Truncated fingerprint of provider P's stored connection ids, or undefined when the catalog cannot be read. */
  credentialFingerprint?: (provider: string) => Promise<string | undefined>
  providerOf?: (role: string) => Promise<string | undefined>
  /** Why the role's model cannot run, or undefined when it can or nothing is known. */
  modelProblem?: (role: string) => Promise<string | undefined>
  modelOf?: (role: string) => Promise<string | undefined>
  activityText?: boolean | (() => boolean)
  /** Main checkout. Required for isolation: worktree. */
  project?: string
}

const SUSPEND_MS = [600_000, 1_800_000, 3_600_000, 10_800_000, 21_600_000]

type Slot = { dir: string; key: string; role: string }
const slots: Slot[] = []
let slotSeq = 0

export type RunnerGate = { runner: "on" | "off"; why: string; stop?: "disabled" | "stop_file"; refused?: string }

export function runnerAvailability(cfg: RunnerConfig, env: Record<string, string | undefined>, sandbox: "on" | "off" | "unavailable", stopFile: boolean): RunnerGate {
  if (cfg.error) return { runner: "off", why: `config error: ${cfg.error}`, refused: cfg.error }
  if (stopFile) return { runner: "off", why: "stop file", stop: "stop_file" }
  if (env.OPENBOARD_RUNNER === "0") return { runner: "off", why: "disabled by OPENBOARD_RUNNER=0", stop: "disabled" }
  if (!cfg.enabled) return { runner: "off", why: "disabled in config", stop: "disabled" }
  if (sandbox !== "on") return { runner: "off", why: "sandbox unavailable", refused: sandbox === "off" ? "sandbox not enforced" : "sandbox unavailable" }
  return { runner: "on", why: "on" }
}

type Fallback = {
  models: (string | undefined)[]
  tried: string[]
  counted: boolean
  card?: string
  preferId?: string
  skill?: string
  probe?: string
}

const isProviderFailure = (cause?: Cause): cause is Cause =>
  cause !== undefined && ["auth", "quota", "provider_error", "model_unavailable"].includes(cause.kind)

function modelOverride(model: string): ModelOverride {
  const slash = model.indexOf("/")
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) }
}

type ActiveSession = {
  fallback?: Fallback
  override?: ModelOverride
  role: string
  lastActivity: number
  startedAt: number
  steps: number
  noneInARow: number
  progress: boolean
  claimedAny?: boolean
  lastClaimed?: string
  stopping?: boolean
  modelChecked?: boolean
  claimMs?: number
  lastTool?: string
  stepLimit: number
  idleMs?: number
  denials: Map<string, number>
  lastDenial?: { action: string; resource: string }
  provider?: string
  model?: string
  card?: string
  intended?: string
  promptError?: string
  waited?: { value: unknown; at: number }
  lastTextAt?: number
}

type StartResult = { ok: true; session: string } | { ok: false; code: string; message: string; next: string }

export class Runner {
  readonly deps: RunnerDeps
  private active = new Map<string, ActiveSession>()
  private reserved = new Map<string, string>()
  private refused = new Set<string>()
  private chain = Promise.resolve()
  constructor(deps: RunnerDeps) {
    this.deps = deps
  }

  private config(): RunnerConfig {
    return this.deps.config?.() ?? loadRunnerConfig(this.deps.boardDir)
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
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
    for (const [, session] of live) session.stopping = true
    if (write) for (const [id, session] of live) void this.finish(id, session, reason)
    else this.active.clear()
    return this.enqueue(async () => {
      for (const [id] of live) {
        try { await this.deps.client.interrupt(id) } catch {}
      }
    })
  }

  private refuse(reason: string) {
    if (this.refused.has(reason)) return
    const kind = /sandbox/.test(reason) ? "sandbox" : /read-only|read_only/.test(reason) ? "read_only" : "unknown"
    this.deps.board.note("runner_refused", { reason, cause: makeCause(kind, reason) })
    this.refused.add(reason)
  }

  gate(cfg: RunnerConfig = this.config()): RunnerGate {
    return runnerAvailability(cfg, this.deps.env, this.deps.sandbox, existsSync(join(this.deps.boardDir, "runner.stop")))
  }

  private breakerStopPath(): string {
    return join(this.deps.boardDir, "runner.stop")
  }

  private clearStaleBreakerStop() {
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

  private armBreaker(cfg: RunnerConfig) {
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

  private async allowed(cfg: RunnerConfig): Promise<boolean> {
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
  private blockNewSessions(): boolean {
    const limits = this.deps.board.config.usage?.stop
    if (!limits) return false
    const now = this.deps.now()
    let report = usageStopReport(this.deps.board.events, limits, now)
    for (const item of report.journal) this.deps.board.note("runner_usage_stopped", item)
    if (report.journal.length) report = usageStopReport(this.deps.board.events, limits, now)
    return report.stopped
  }

  private async run(cfg: RunnerConfig) {
    if (!await this.allowed(cfg)) return
    if (this.blockNewSessions()) return
    const due = await this.resumeDue()
    const { board, now } = this.deps
    const families: Record<string, string | undefined> = {}
    for (const [role, def] of Object.entries(board.config.roles)) {
      if (!def.independent_of) continue
      families[role] = await this.deps.familyOfAgent(role).catch(() => undefined)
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

  private async forceStartNow(role: string, id?: string): Promise<StartResult> {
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
      const family = await this.deps.familyOfAgent(role).catch(() => undefined)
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

  private roleCap(role: string, cfg: RunnerConfig): number {
    const def = this.deps.board.config.roles[role]
    return def?.class === "executor" && def.isolation !== "worktree" ? Math.min(cfg.max_per_role, 1) : cfg.max_per_role
  }

  private occupied(): { total: number; role: (role: string) => number } {
    const sessions = new Map<string, string>()
    for (const item of openRunnerSessions(this.deps.board.events)) sessions.set(item.session, item.role)
    for (const [id, session] of this.active) if (!session.stopping) sessions.set(id, session.role)
    for (const slot of slots) if (slot.dir === this.deps.boardDir) sessions.set(slot.key, slot.role)
    return { total: sessions.size, role: (role) => [...sessions.values()].filter((name) => name === role).length }
  }

  private takeSlot(role: string): string | false {
    const cfg = this.config()
    const occ = this.occupied()
    if (occ.total >= cfg.max_concurrent || occ.role(role) >= this.roleCap(role, cfg)) return false
    const key = `slot:${++slotSeq}`
    slots.push({ dir: this.deps.boardDir, key, role })
    return key
  }

  private dropSlot(key: string) {
    const at = slots.findIndex((slot) => slot.key === key)
    if (at >= 0) slots.splice(at, 1)
  }

  private async start(role: string, skill?: string, probe?: string, preferId?: string, fallback?: Fallback, previous?: Cause, intend?: string): Promise<string | false> {
    const slot = this.takeSlot(role)
    if (!slot) return false
    try {
      return await this.startBody(role, skill, probe, preferId, fallback, previous, intend)
    } finally {
      this.dropSlot(slot)
    }
  }

  private async startBody(role: string, skill?: string, probe?: string, preferId?: string, fallback?: Fallback, previous?: Cause, intend?: string): Promise<string | false> {
    const { board, client, now } = this.deps
    const roleDef = board.config.roles[role]
    const providers = this.providersFor(role)
    const primary = fallback ? undefined : await this.deps.modelOf?.(role).catch(() => undefined)
    if (!fallback && providers.length)
      fallback = { models: [...new Set([primary, ...providers])], tried: [], counted: false, preferId, skill, probe }
    const verifierTarget = fallback && roleDef?.independent_of
      ? board.eligible(role).find((record) => record.run.last && (fallback.card || preferId
        ? record.id === (fallback.card ?? preferId)
        : ![...this.reserved.values()].includes(record.id) && triggerMatches(record, this.config().triggers)))
      : undefined
    const startedAt = now().getTime()
    const bounds = limitsFor(this.config(), roleDef)
    let model = primary
    let provider = fallback && previous ? undefined : await this.deps.providerOf?.(role).catch(() => undefined)
    let override: ModelOverride | undefined
    while (fallback) {
      if (!fallback.models.length) {
        const tried = fallback.tried.join(", ") || "none (providers paused or unavailable)"
        await this.suspend(role, previous, `Needs you: ${role} tried ${tried}.`)
        return false
      }
      model = fallback.models.shift()
      const candidate = model ? modelOverride(model) : undefined
      provider = candidate?.providerID ?? provider
      const paused = provider ? await this.providerPause(provider) : undefined
      if (paused) {
        previous ??= paused
        continue
      }
      if (previous && roleDef?.independent_of && (!model || !verifierTarget?.run.last
        || verifierTarget.run.last.family === familyOf(model, board.config.families))) continue
      if (previous) override = candidate
      if (previous && override) {
        const from = fallback.tried.at(-1) ?? primary ?? "the configured model"
        board.note("runner_fallback", { role, message: `${role}: ${from} failed (${previous.kind}), using ${model}` })
      }
      fallback.tried.push(model ?? provider ?? "the configured model")
      break
    }
    const session: ActiveSession = {
      role, lastActivity: startedAt, startedAt, steps: 0, noneInARow: 0, progress: false, stepLimit: bounds.max_steps_per_session,
      denials: new Map(), provider, model, fallback, override, card: override ? verifierTarget?.id : undefined,
    }
    const problem = override ? undefined : await this.deps.modelProblem?.(role).catch(() => undefined)
    if (problem) {
      const cause = makeCause("model_unavailable", problem)
      if (fallback) return this.retryStart(session, cause)
      await this.suspend(role, cause)
      return false
    }
    let id: string | undefined
    let directory: string | undefined
    if (roleDef?.isolation === "worktree") {
      const cfg = this.config()
      const taken = new Set(this.reserved.values())
      const pool = board.eligible(role).filter((record) => !taken.has(record.id) && !this.dependencyWait(record, cfg))
      const target = fallback?.card ?? preferId ?? intend
      const card = target
        ? pool.find((record) => record.id === target)
        : pool.find((record) => triggerMatches(record, cfg.triggers))
      if (!card) return false
      const project = this.deps.project
      if (!project) {
        await this.finish(null, session, "start_failed", makeCause("worktree_failed", "the runner has no project root"), "Start the server inside the checkout.")
        return false
      }
      const ensured = ensureWorktree({
        id: card.id, title: card.title, project, configuredDir: cfg.worktrees_dir, baseBranch: cfg.base_branch, existing: board.worktree(card.id),
      })
      if (!ensured.ok) {
        await this.finish(null, session, "start_failed", makeCause("worktree_failed", ensured.message), ensured.remedy)
        return false
      }
      directory = ensured.tree.path
      board.note(ensured.created ? "worktree_created" : "worktree_reused", { id: card.id, path: ensured.tree.path, branch: ensured.tree.branch, base: ensured.tree.base, head: ensured.tree.head })
      session.card = card.id
      session.intended = card.id
      if (fallback) fallback.card = card.id
    }
    if (!session.intended) {
      const taken = new Set(this.reserved.values())
      const pool = claimOrder(board, role, this.config().triggers, { readonly: false, skip: taken })
      session.intended = (fallback?.card ?? preferId ?? intend) || pool[0]?.id
    }
    try {
      id = await client.create(role, `OpenBoard runner: ${role}`, directory, override)
      if (session.card) this.reserved.set(id, session.card)
      this.active.set(id, session)
      this.noteStart(session, id, probe)
      this.act({ session: id, role, type: "start", ...(model ? { model } : {}) })
      if (preferId) {
        const claimed = board.claim(role, { session: id, model: (fallback && model) || "cli", agent: role, ...(session.card ? { card: session.card } : {}) }, preferId)
        if ("none" in claimed) throw new Error(`${preferId} is not eligible for ${role}.`)
        this.noteClaim(id)
      }
      const instruction = skill ? ` Follow the ${skill} skill.` : ""
      const take = preferId
        ? ` You already hold ${preferId}. Work that record, finish it with board_submit or board_verify (or board_request_approval when a person must decide), then call board_claim again.`
        : " Call board_claim, work the record it returns, finish it with board_submit or board_verify (or board_request_approval when a person must decide), then call board_claim again."
      const standing = sessionContext(this.deps.boardDir)
      const prompted = await client.prompt(id, `OpenBoard runner. You are the ${role} role.${instruction}${take} Stop when board_claim returns none twice in a row. Work may already be in the folder: read git status and git diff before starting over.${standing ? `\n\n${standing}` : ""}`)
      session.promptError = promptErrorText(prompted)
      const sessionID = id
      void Promise.resolve().then(() => client.wait(sessionID)).then(
        (value) => this.ended(sessionID, session, value, false),
        (error) => this.ended(sessionID, session, error, true),
      )
      return id
    } catch (error) {
      const unavailable = extractCause(error)
      const providerFailure = fallback ? extractCause(error, true) : undefined
      if (isProviderFailure(providerFailure)) return this.retryStart(session, providerFailure, id)
      if (unavailable?.kind === "model_unavailable") {
        if (id === undefined) await this.suspend(role, unavailable)
        else await this.stop(id, session, "ended", unavailable)
        return false
      }
      const cause = makeCause("start_failed", error instanceof Error ? error.message : "the session did not start")
      if (id === undefined) await this.finish(null, session, "start_failed", cause, undefined, probe !== undefined)
      else await this.stop(id, session, "start_failed", cause, undefined, probe !== undefined)
      return false
    }
  }

  private providersFor(role: string): string[] {
    const { config } = this.deps.board
    return config.roles[role]?.providers ?? config.providers ?? []
  }

  private noteStart(session: ActiveSession, id: string | null, probe?: string) {
    const { role, fallback } = session
    this.deps.board.note("runner_started", { role, session: id, agent: role, ...(probe ? { probe } : {}), ...(fallback?.counted ? { retry: true } : {}) })
    if (fallback) fallback.counted = true
  }

  private async retryStart(session: ActiveSession, cause: Cause, id?: string, facts?: unknown): Promise<string | false> {
    const { role, fallback } = session
    if (!fallback) return false
    if (id !== undefined && !session.stopping) {
      session.stopping = true
      try { await this.deps.client.interrupt(id) } catch {}
    }
    if (id !== undefined && this.deps.board.config.roles[role]?.independent_of)
      fallback.card ??= this.deps.board.heldBy(id)
    if (!fallback.counted) this.noteStart(session, null, fallback.probe)
    await this.finish(id ?? null, session, "ended", cause, undefined, false, facts, true)
    if (cause.kind === "auth") await this.pauseProvider(role, cause, true)
    if (this.gate().runner === "on" && this.deps.board.writable)
      return this.startBody(role, fallback.skill, fallback.probe, fallback.preferId, fallback, cause)
    return false
  }

  private journalWait(note: WorktreeNote) {
    const { board } = this.deps
    if (!board.writable) return
    const current = mergeWaits(board).get(note.id)
    if (note.type === "worktree_waiting") {
      if (current && current.target === note.target && current.branch === note.branch && current.base === note.base) return
      board.note("worktree_waiting", { id: note.id, target: note.target, branch: note.branch, base: note.base })
    } else if (current) board.note("worktree_unblocked", { id: note.id })
  }

  private dependencyWait(record: BoardRecord, cfg: RunnerConfig): Unmerged | undefined {
    const found = cardDependencyWait(this.deps.board, record, this.deps.project, cfg)
    if (found.note) this.journalWait(found.note)
    return found.wait
  }

  private ended(id: string, session: ActiveSession, value: unknown, rejected: boolean) {
    if (this.active.get(id) === session && !session.stopping) {
      void this.enqueue(async () => {
        if (this.active.get(id) === session && !session.stopping) {
          if (!this.causeOf(value, rejected) && !sessionFinished(value) && !session.progress && session.lastActivity > session.startedAt) {
            session.waited = { value, at: this.deps.now().getTime() }
            await this.checkWaited(id, session)
          } else await this.finishEnded(id, session, value, rejected)
        }
      })
    }
  }

  private async checkWaited(id: string, session: ActiveSession, graceMs?: number) {
    const waited = session.waited
    if (!waited) return
    const facts = await this.readSession(id)
    if (session.stopping) return
    const quiet = graceMs !== undefined
      && this.deps.now().getTime() - Math.max(waited.at, session.lastActivity) >= graceMs
    if (this.causeOf(facts, false) || sessionFinished(facts) || quiet) {
      await this.finishEnded(id, session, facts ?? waited.value, false)
    } else if (lastAssistantText(facts)) waited.value = facts
  }

  private async readSession(id: string): Promise<unknown> {
    try { return await this.deps.client.read?.(id) } catch {}
  }

  private async finishEnded(id: string, session: ActiveSession, value: unknown, rejected: boolean) {
    let cause = this.causeOf(value, rejected)
    if (!session.progress && session.lastDenial && (!cause || cause.kind === "unknown"))
      cause = denialCause(session.lastDenial)
    const providerFailure = session.fallback ? extractCause(value, true) : undefined
    if (isProviderFailure(providerFailure)) {
      await this.retryStart(session, providerFailure, id, value)
      void this.trigger()
      return
    }
    await this.finish(id, session, cause?.kind === "permission_denied" ? "permission_denied" : "ended", cause, undefined, false, value)
  }

  private causeOf(value: unknown, rejected: boolean): Cause | undefined {
    const found = extractCause(value)
    if (found) return found
    const failed = !!value && typeof value === "object" && "failed" in value && (value as { failed?: unknown }).failed
    return rejected || failed ? unknownCause() : undefined
  }

  /** True while the first board tool of a runner session still has to compare models. */
  needsModelCheck(id: string): boolean {
    const session = this.active.get(id)
    return !!session && !session.stopping && !session.modelChecked && this.config().require_configured_model !== false
  }

  owns(id: string): boolean {
    const session = this.active.get(id)
    return !!session && !session.stopping
  }

  cardOf(id: string): string | undefined {
    const session = this.active.get(id)
    if (!session || session.stopping) return
    return session.card
  }

  directoryOf(id: string): string | undefined {
    const card = this.cardOf(id)
    if (!card) return
    return this.deps.board.worktree(card)?.path
  }

  /** Milliseconds from runner_started to the first claim. Later claims do not move it. */
  noteClaim(id: string): void {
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

  /**
   * First board tool of a runner session only. Interactive sessions are not in `active`.
   * A missing live model is recorded and does not stop the session.
   */
  checkModel(id: string, actual: string | undefined, configured: string | undefined): "skip" | "off" | "ok" | "unknown" | "mismatch" {
    const session = this.active.get(id)
    if (!session || session.stopping) return "skip"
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
    session.stopping = true
    const cause = makeCause("model_mismatch", `configured ${configured}, in use ${actual}`, undefined, undefined, { configured, actual })
    void this.enqueue(() => this.stop(id, session, "model_mismatch", cause))
    return "mismatch"
  }

  noteText(id: string, text: string, final = false): void {
    const recordText = typeof this.deps.activityText === "function" ? this.deps.activityText() : this.deps.activityText
    if (!recordText) return
    const session = this.active.get(id)
    if (!session || session.stopping) return
    const body = text.trim()
    if (!body) return
    const now = this.deps.now().getTime()
    if (!final && session.lastTextAt !== undefined && now - session.lastTextAt < 5_000) return
    session.lastTextAt = now
    this.act({ session: id, role: session.role, type: "text", text: body })
  }

  /** Model text with no tool call still counts as activity. */
  noteActivity(id: string): void {
    const session = this.active.get(id)
    if (!session || session.stopping) return
    session.lastActivity = this.deps.now().getTime()
  }

  /**
   * A runner session waiting on a person for permission stops at once.
   * An interactive session is not in `active`, so this does nothing.
   */
  /**
   * A denial in a runner session. Three of the same action and resource stop the session.
   * One denial is remembered so a later end is `permission_denied`, not `unknown` or `no_progress`.
   */
  noteDenial(id: string, pending: { action: string; resource: string }, via: "plugin" | "client" = "plugin"): void {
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

  permissionPending(id: string, pending: { tool: string; action: string; resource: string }): void {
    const session = this.active.get(id)
    if (!session || session.stopping) return
    session.stopping = true
    const cause = makeCause("permission_pending", pending.resource || pending.action || pending.tool)
    cause.tool = sanitizeProviderText(pending.tool)
    cause.action = sanitizeProviderText(pending.action)
    cause.resource = sanitizeProviderText(pending.resource)
    void this.enqueue(() => this.stop(id, session, "permission_pending", cause))
  }

  toolCalled(id: string, tool: string, ok: boolean, none?: boolean, extra?: { target?: string; ms?: number }): void {
    try {
      const session = this.active.get(id)
      if (!session || session.stopping) return
      session.lastActivity = this.deps.now().getTime()
      session.lastTool = tool
      this.deps.board.note("runner_tool", { session: id, tool: sanitizeProviderText(tool, 80) })
      session.steps++
      session.stepLimit = limitsFor(this.config(), this.deps.board.config.roles[session.role]).max_steps_per_session
      if (ok && ["board_submit", "board_verify", "board_request_approval"].includes(tool)) session.progress = true
      if (ok && tool === "board_claim") {
        session.noneInARow = none ? session.noneInARow + 1 : 0
        if (!none) this.noteClaim(id)
      }
      const target = extra?.target ? shortenTarget(extra.target, [this.deps.project, this.directoryOf(id)]) : undefined
      this.act({
        session: id, role: session.role, type: "tool", tool, ok,
        ...(target ? { target } : {}),
        ...(typeof extra?.ms === "number" ? { ms: extra.ms } : {}),
      })
      const reason = session.noneInARow >= 2 ? "claim_none"
        : session.steps >= session.stepLimit ? "step_limit" : undefined
      if (reason) {
        session.stopping = true
        void this.enqueue(() => this.stop(id, session, reason))
      }
    } catch {}
  }

  sweep(): Promise<void> {
    return this.enqueue(async () => {
      const cfg = this.config()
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

  private leaseDropped(id: string, session: ActiveSession): boolean {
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

  private async stop(id: string, session: ActiveSession, reason: string, cause?: Cause, why?: string, probe?: boolean) {
    if (this.active.get(id) !== session) return
    session.stopping = true
    try { await this.deps.client.interrupt(id) } catch {}
    const facts = !cause && reason !== "permission_pending" ? await this.readSession(id) ?? session.waited?.value : session.waited?.value
    const found = cause ?? this.causeOf(facts, false)
    const providerFailure = session.fallback && reason === "idle" ? extractCause(facts, true) : undefined
    if (isProviderFailure(providerFailure)) {
      await this.retryStart(session, providerFailure, id, facts)
      return
    }
    await this.finish(id, session, reason, found, why, probe, facts)
  }

  private async resumeDue(): Promise<Map<string, string>> {
    const { board, now, fingerprint } = this.deps
    const due = new Map<string, string>()
    for (const [role, suspended] of Object.entries(board.runner.suspended)) {
      let via: string | undefined
      if (fingerprint && suspended.fingerprint) {
        try {
          const next = await fingerprint(role)
          if (next.config !== suspended.fingerprint.config) via = "config_changed"
          else if (next.model !== suspended.fingerprint.model) via = "model_changed"
        } catch { /* keep the suspension; the next sweep tries again */ }
      }
      if (!via && suspended.cause?.kind === "auth" && suspended.cause.provider)
        via = await this.providerReset(suspended.cause.provider, suspended.ts, suspended.fingerprint?.credentials)
      if (!via && Date.parse(suspended.until) <= now().getTime()) via = "backoff"
      if (via) {
        board.note("runner_resumed", { role, via })
        due.set(role, via)
      }
    }
    return due
  }

  private async providerReset(provider: string, ts: string, credentials?: string): Promise<string | undefined> {
    const refreshed = loginRefreshedAt(this.deps.boardDir, provider)
    if (refreshed && Date.parse(refreshed) > Date.parse(ts)) return "login_refreshed"
    if (credentials) {
      const current = await this.deps.credentialFingerprint?.(provider).catch(() => undefined)
      if (current && current !== credentials) return "credentials_changed"
    }
  }

  private async providerPause(provider: string): Promise<Cause | undefined> {
    const { board, now } = this.deps
    const event = board.events.findLast(({ type, data }) => (type === "runner_provider_paused" || type === "runner_provider_resumed")
      && typeof data.provider === "string" && sameProvider(data.provider, provider))
    if (event?.type === "runner_provider_resumed") return
    if (event) {
      const via = await this.providerReset(String(event.data.provider), event.ts, event.data.credentials as string | undefined)
        ?? (Date.parse(String(event.data.until)) <= now().getTime() ? "backoff" : undefined)
      if (!via) return event.data.cause as Cause
      board.note("runner_provider_resumed", { provider, via })
      return
    }
    const held = Object.values(board.runner.suspended).find(({ cause }) => cause?.kind === "auth" && sameProvider(cause.provider, provider))
    if (held && Date.parse(held.until) > now().getTime() && !await this.providerReset(held.cause!.provider!, held.ts, held.fingerprint?.credentials))
      return held.cause
  }

  /** A login problem pauses every role on that provider, with no retries until the login is refreshed. */
  private async pauseProvider(role: string, cause: Cause, fallback = false) {
    const { board, providerOf } = this.deps
    const provider = cause.provider
    if (!provider) {
      if (fallback) return
      const held = board.runner.suspended[role]
      if (!(held?.cause?.kind === "auth")) await this.suspend(role, cause)
      return
    }
    if (fallback || Object.keys(board.config.roles).some((other) => this.providersFor(other).length)) {
      const credentials = await this.deps.credentialFingerprint?.(provider).catch(() => undefined)
      const until = new Date(this.deps.now().getTime() + SUSPEND_MS.at(-1)!).toISOString()
      board.note("runner_provider_paused", { provider, cause, until, credentials })
    }
    const peers: string[] = []
    for (const other of Object.keys(board.config.roles)) {
      if (other === "owner" || board.config.roles[other]?.mode === "interactive" || this.providersFor(other).length) continue
      const current = providerOf ? await providerOf(other).catch(() => undefined) : other === role ? provider : undefined
      if (sameProvider(current, provider)) peers.push(other)
    }
    for (const peer of peers) {
      const held = board.runner.suspended[peer]
      if (held?.cause?.kind === "auth" && sameProvider(held.cause.provider, provider)) continue
      await this.suspend(peer, cause)
    }
  }

  private async suspend(role: string, cause: Cause | undefined, reason?: string) {
    const { board, now, fingerprint } = this.deps
    const auth = cause?.kind === "auth" || cause?.kind === "model_unavailable"
    const level = auth ? Math.max(board.runner.level[role] ?? 0, 0) : Math.min((board.runner.level[role] ?? -1) + 1, SUSPEND_MS.length - 1)
    const until = new Date(now().getTime() + SUSPEND_MS[auth ? SUSPEND_MS.length - 1 : level]!).toISOString()
    let fp: { config: string; model: string; credentials?: string } = { config: "", model: "" }
    try { if (fingerprint) fp = await fingerprint(role) } catch { fp = { config: "unreadable", model: "unread" } }
    if (cause?.kind === "auth" && cause.provider && this.deps.credentialFingerprint) {
      try {
        const credentials = await this.deps.credentialFingerprint(cause.provider)
        if (credentials) fp = { ...fp, credentials }
      } catch { /* leave the login marker as the way back */ }
    }
    const failures = board.runner.failures[role] ?? 0
    board.note("runner_suspended", {
      role, failures, until, level, cause: cause ?? unknownCause(), fingerprint: fp, ...(reason ? { reason } : {}),
    })
  }

  private async finish(id: string | null, session: ActiveSession, reason: string, fromSession?: Cause, why?: string, probeAttempt = false, facts?: unknown, retrying = false) {
    if (id !== null && this.active.get(id) !== session) return
    const { board } = this.deps
    const { role, steps, progress, claimedAny } = session
    const probe = probeAttempt || typeof board.runner.probe[role] === "string"
    const record = id !== null ? board.heldBy(id) : undefined
    let summary: string | undefined
    if (record && (reason === "idle" || reason === "step_limit")) {
      try {
        const held = board.get(record)
        const text = held.run.last?.summary ?? held.run.pending?.summary
        if (typeof text === "string" && text) summary = sanitizeProviderText(text, 500)
      } catch { /* the note simply has no summary */ }
    }
    if (id !== null) {
      const raw = facts && typeof facts === "object" ? (facts as { handoff?: unknown }).handoff : undefined
      const target = record ?? session.lastClaimed
      if (typeof raw === "string" && target) {
        try { board.recordHandoff(id, target, raw, role) }
        catch (error) {
          if (!(error instanceof BoardError)) throw error
          why = why ? `${why} ${error.message}` : error.message
        }
      }
      this.active.delete(id)
      this.reserved.delete(id)
      if (record) {
        try { board.release(id, record) } catch {}
      }
    }
    // Nothing to claim from the start is a race with another session, not a failed one.
    const quietStop = (reason === "idle" || reason === "step_limit") && !progress
    const outcome = reason === "disabled" || reason === "stop_file" || reason === "demoted" || reason === "plugin_reloaded" || (reason === "claim_none" && !claimedAny && !progress) ? "neutral"
      : reason === "permission_pending" || reason === "permission_denied" ? "failed"
      : retrying || fromSession?.kind === "auth" ? "failed"
      : progress ? "advanced"
      : reason === "idle" ? "idle"
      : reason === "step_limit" ? "limit"
      : "failed"
    const card = record ?? session.lastClaimed
    const reply = outcome === "neutral" ? undefined : lastAssistantText(facts) ?? lastAssistantText(session.waited?.value)
    const usage = sessionUsage(facts)
    const model = usage.model || session.model
    const duration_ms = Math.max(0, this.deps.now().getTime() - session.startedAt)
    const diag: RunnerDiag = {
      claimed: !!(card || claimedAny), steps, duration_ms,
      ...(card ? { card } : {}),
      ...(session.lastTool ? { last_tool: sanitizeProviderText(session.lastTool) } : {}),
      ...(reply ? { reply } : {}),
      ...(usage.model ? { model: usage.model } : {}),
      ...(usage.tokens ? { tokens: usage.tokens } : {}),
      ...(usage.cost !== undefined ? { cost: usage.cost } : {}),
    }
    if (id !== null) this.act({
      session: id, role, type: "end", outcome, steps, duration_ms,
      ...(usage.model ? { model: usage.model } : {}),
      ...(usage.tokens ? { tokens: usage.tokens } : {}),
      ...(usage.cost !== undefined ? { cost: usage.cost } : {}),
    })
    if (fromSession?.kind === "auth") {
      const named = fromSession.provider
      const started = session.provider
      if (named && started && named.toLowerCase() === started.toLowerCase()) fromSession.provider = started
      else if (!named && started) fromSession.provider = started
    }
    const modelStop = fromSession?.kind === "model_unavailable" ? fromSession : undefined
    const cause = modelStop ? modelStop
      : outcome === "failed"
      ? reason === "start_failed" ? (fromSession ?? makeCause("start_failed", "the session did not start"))
        : reason === "permission_pending" ? (fromSession ?? makeCause("permission_pending", "a permission is waiting"))
        : reason === "permission_denied" ? (fromSession ?? denialCause(session.lastDenial ?? { action: "", resource: "" }))
        : (fromSession ?? makeCause("no_progress", runnerDiagDetail(diag) + (diag.claimed ? ", ended without board_submit" : "") + (reply ? ` · reply «${reply}»` : "") + quietStartDetail(session, diag, model)))
      : outcome === "idle" || outcome === "limit"
        ? makeCause(outcome, fromSession?.message || (outcome === "idle" ? "the session produced nothing until the idle stop" : `the session reached ${steps} steps`), fromSession?.status, fromSession?.code)
      : undefined
    const claimMs = session.claimMs
    const resume = record && (reason === "idle" || reason === "step_limit")
      ? { session: id, steps, ...(summary ? { summary } : {}) } : undefined
    const stopped = board.note("runner_stopped", {
      role, session: id, reason, steps, outcome,
      ...(model ? { model } : {}),
      ...(outcome === "neutral" ? {} : { diag }),
      ...(reason === "step_limit" ? { limit: session.stepLimit } : {}),
      ...(reason === "idle" ? { idle_seconds: Math.round((session.idleMs ?? 0) / 1000), last_tool: session.lastTool ?? null } : {}),
      ...(claimMs === undefined ? {} : { claimMs }),
      ...(session.fallback?.counted ? { counted: true } : {}), ...(retrying ? { retrying: true } : {}),
      ...(why ? { why } : {}), ...(cause ? { cause } : {}), ...(card ? { record: card } : {}),
      ...(resume && record ? { resume_for: record, resume } : {}),
    })
    if (retrying) return
    const cfg = this.config()
    this.armBreaker(cfg)
    if (cause?.kind === "auth") await this.pauseProvider(role, cause)
    else if (!Object.hasOwn(board.runner.suspended, role)) {
      if (outcome === "failed" || modelStop) {
        const failures = board.runner.failures[role] ?? 0
        if (cause?.kind === "model_unavailable" || (outcome === "failed" && (probe || failures >= 3))) await this.suspend(role, cause)
      } else if (quietStop) {
        const n = board.runner.quiet[role] ?? 0
        if (n >= 3) await this.suspend(role, cause ?? makeCause(reason === "idle" ? "idle" : "limit", "three stops without progress"))
      }
    }
    const threshold = cfg.signals?.incident_after
    if (outcome === "failed" && cause && !cfg.error && threshold) {
      this.fileFailureSignal(role, cause, stopped.ts.slice(0, 10), threshold)
    }
    if (reason !== "demoted" && reason !== "plugin_reloaded" && reason !== "disabled" && reason !== "stop_file") void this.trigger()
  }

  private fileFailureSignal(role: string, cause: Cause, day: string, threshold: number) {
    const { board } = this.deps
    try {
      if (board.ownerOfKind("incident") !== "ops") return
      const { kind } = cause
      const count = board.events.filter(({ ts, type, data }) =>
        type === "runner_stopped" && data.retrying !== true && ts.startsWith(day) && data.outcome === "failed"
        && data.role === role && (data.cause as Cause | undefined)?.kind === kind).length
      if (count < threshold) return
      const command = Object.hasOwn(board.runner.suspended, role) ? `openboard runner resume ${role}` : "openboard status"
      board.fileSignal({
        source: "runner",
        signature: `${role}/${kind}`,
        title: `Runner failure: ${kind} (${role})`,
        body: `${count} failures on ${day} (UTC).\n\nLatest cause: ${sanitizeProviderText(cause.message)}\n\nNext command: ${command}`,
        fields: { role, cause: kind },
      })
    } catch {}
  }

  private act(line: Parameters<typeof appendActivity>[1]) {
    appendActivity(this.deps.boardDir, line, this.deps.now())
  }
}

const TOKEN_KEYS = ["input", "output", "reasoning"] as const

function promptErrorText(value: unknown): string | undefined {
  const cause = extractCause(value)
  if (cause?.message && cause.kind !== "unknown") return cause.message
  if (value instanceof Error && value.message) return value.message
  if (!value || typeof value !== "object" || !("error" in value)) return
  const error = (value as { error?: unknown }).error
  if (!error || typeof error !== "object" || !("message" in error)) return
  return typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : undefined
}

function quietStartDetail(session: ActiveSession, diag: RunnerDiag, model?: string): string {
  if (diag.claimed || diag.steps !== 0 || diag.duration_ms > 1000) return ""
  const card = session.intended ?? session.card
  const bits = [
    card ? `card ${card}` : "",
    `agent ${session.role}`,
    `model ${model || session.model || "unknown"}`,
    session.promptError ? `prompt error «${sanitizeProviderText(session.promptError, 200)}»` : "",
  ].filter(Boolean)
  return bits.length ? ` · ${bits.join(" · ")}` : ""
}

function sessionUsage(facts: unknown): { model?: string; tokens?: TokenUse; cost?: number } {
  const info = sessionInfo(facts)
  if (!info) return {}
  const out: { model?: string; tokens?: TokenUse; cost?: number } = {}
  const model = info.model
  if (typeof model === "string" && model) out.model = model
  else if (model && typeof model === "object") {
    const named = model as { providerID?: unknown; id?: unknown }
    if (typeof named.providerID === "string" && typeof named.id === "string") out.model = `${named.providerID}/${named.id}`
  }
  if (typeof info.cost === "number") out.cost = info.cost
  const raw = info.tokens
  if (raw && typeof raw === "object") {
    const source = raw as Record<string, unknown>
    const tokens: TokenUse = {}
    for (const key of TOKEN_KEYS) if (typeof source[key] === "number") tokens[key] = source[key]
    const cache = source.cache
    if (cache && typeof cache === "object") {
      const pair = cache as { read?: unknown; write?: unknown }
      if (typeof pair.read === "number") tokens.cache_read = pair.read
      if (typeof pair.write === "number") tokens.cache_write = pair.write
    }
    if (Object.keys(tokens).length) out.tokens = tokens
  }
  return out
}

function sessionInfo(facts: unknown): Record<string, unknown> | undefined {
  if (!facts || typeof facts !== "object") return
  const bag = facts as Record<string, unknown>
  const get = bag.get
  if (get && typeof get === "object") {
    const row = get as Record<string, unknown>
    const data = row.data
    if (data && typeof data === "object" && ("tokens" in data || "cost" in data || "model" in data)) return data as Record<string, unknown>
    return row
  }
  if ("tokens" in bag || "cost" in bag || "model" in bag) return bag
}

const sameProvider = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

function denialCause(pending: { action: string; resource: string }): Cause {
  const cause = makeCause("permission_denied", pending.resource || pending.action || "permission denied")
  if (pending.action) cause.action = pending.action
  if (pending.resource) cause.resource = pending.resource
  return cause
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
