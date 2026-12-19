import { dirname } from "node:path"
import { readAgentModels } from "../agent-models.ts"
import { extractCause, lastAssistantText, makeCause, sessionFinished, unknownCause, type Cause } from "../cause.ts"
import { familyOf, limitsFor, triggerMatches, type RunnerConfig } from "../config.ts"
import { ensureWorktree } from "../worktree.ts"
import { sessionContext } from "../context.ts"
import { claimOrder } from "../store.ts"
import { mergeWaits } from "../status.ts"
import { cardDependencyWait } from "./next.ts"
import type { Runner } from "./class.ts"
import { denialCause, promptErrorText } from "./facts.ts"
import { buildQuestionPrompt, escalateFailedQuestions, syncRoutingQuestions } from "../routing/runner.ts"
import { plannerOpenQuestions } from "../routing/questions.ts"
import { isProviderFailure, modelOverride, type ActiveSession, type Fallback, type ModelOverride } from "./types.ts"
import type { BoardRecord } from "../store.ts"
import type { Unmerged } from "../worktree.ts"
import type { WorktreeNote } from "./next.ts"

export async function start(this: Runner, role: string, skill?: string, probe?: string, preferId?: string, fallback?: Fallback, previous?: Cause, intend?: string): Promise<string | false> {
  const slot = this.takeSlot(role)
  if (!slot) return false
  try {
    return await this.startBody(role, skill, probe, preferId, fallback, previous, intend)
  } finally {
    this.dropSlot(slot)
  }
}
export async function startBody(this: Runner, role: string, skill?: string, probe?: string, preferId?: string, fallback?: Fallback, previous?: Cause, intend?: string): Promise<string | false> {
  const { board, client, now } = this.deps
  const roleDef = board.config.roles[role]
  const providers = this.providersFor(role)
  const pinned = activeOverride(board.runner.overrides?.[role], now().getTime())
  const live = fallback ? undefined : await this.deps.modelOf?.(role).catch(() => undefined)
  const root = this.deps.project ?? dirname(dirname(dirname(board.logPath)))
  const disk = fallback ? undefined : readAgentModels(root, [role])[role]
  const configured = disk ?? live
  const primary = pinned?.model ?? configured
  if (!fallback && (providers.length || pinned)) {
    const lead = [pinned?.model, configured].filter((item): item is string => !!item)
    const rest = [...new Set(providers)].filter((item) => !lead.includes(item))
    const intendCard = preferId ?? intend
    fallback = { models: lead.length ? [...lead, ...rest] : [undefined, ...rest], tried: [], counted: false, preferId, skill, probe, ...(intendCard ? { intend: intendCard } : {}) }
  }
  const targetId = fallback?.card ?? fallback?.intend ?? preferId ?? intend
  const verifierTarget = fallback && roleDef?.independent_of
    ? board.eligible(role).find((record) => record.run.last && (targetId
      ? record.id === targetId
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
      || verifierTarget.run.last.family === familyOf(!pinned && disk && model === disk ? disk : model ?? "", board.config.families))) continue
    if (previous) override = candidate
    else if (pinned && model === pinned.model && candidate) override = candidate
    if (previous && override) {
      const from = fallback.tried.at(-1) ?? primary ?? "the configured model"
      board.note("runner_fallback", { role, model, message: `${role}: ${from} failed (${previous.kind}), using ${model}`, cause: { kind: previous.kind, message: previous.message } })
    }
    fallback.tried.push(model ?? provider ?? "the configured model")
    break
  }
  if (!override && live && disk && disk !== live && model === disk) override = modelOverride(disk)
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
    const target = fallback?.card ?? fallback?.intend ?? preferId ?? intend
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
    session.intended = (fallback?.card ?? fallback?.intend ?? preferId ?? intend) || pool[0]?.id
  }
  try {
    id = await client.create(role, `OpenBoard runner: ${role}`, directory, override)
    const hold = session.card || verifierTarget?.id || fallback?.intend || intend
    if (hold) this.reserved.set(id, hold)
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
function activeOverride(row: { model: string; until: string } | undefined, nowMs: number): { model: string; until: string } | undefined {
  if (!row?.model) return
  if (row.until && Date.parse(row.until) <= nowMs) return
  return row
}
export function providersFor(this: Runner, role: string): string[] {
  const { config } = this.deps.board
  return config.roles[role]?.providers ?? config.providers ?? []
}
export function noteStart(this: Runner, session: ActiveSession, id: string | null, probe?: string, cause?: string) {
  const { role, fallback } = session
  this.deps.board.note("runner_started", { role, session: id, agent: role, ...(probe ? { probe } : {}), ...(fallback?.counted ? { retry: true } : {}), ...(cause ? { cause } : {}) })
  if (fallback) fallback.counted = true
}
type PendingQ = { id: string; ref: number; title?: string; question?: string; askedBy?: string; topic?: string }

export async function startQuestionSession(this: Runner, pending: PendingQ[]): Promise<boolean | "busy"> {
  const slot = this.takeSlot("planner")
  if (!slot) return "busy"
  try {
    return (await this.startQuestionBody(pending)) !== false
  } finally {
    this.dropSlot(slot)
  }
}
export async function startQuestionBody(this: Runner, pending: PendingQ[], existing?: Fallback, previous?: Cause): Promise<string | false> {
  const role = "planner"
  const { board, client, now } = this.deps
  const startedAt = now().getTime()
  const bounds = limitsFor(this.config(), board.config.roles[role])
  const providers = this.providersFor(role)
  let model = await this.deps.modelOf?.(role).catch(() => undefined)
  let provider = await this.deps.providerOf?.(role).catch(() => undefined)
  let fallback = existing
  let override: ModelOverride | undefined
  if (!fallback && providers.length) fallback = { models: [...new Set([model, ...providers])], tried: [], counted: false, pending }
  if (fallback) fallback.pending = pending
  while (fallback) {
      if (!fallback.models.length) {
        await this.suspend(role, previous, `Needs you: ${role} tried ${fallback.tried.join(", ") || "none"}.`)
        return false
      }
      model = fallback.models.shift()
      const candidate = model ? modelOverride(model) : undefined
      provider = candidate?.providerID ?? provider
      const paused = provider ? await this.providerPause(provider) : undefined
      if (paused) { previous ??= paused; continue }
      if (previous) override = candidate
      fallback.tried.push(model ?? provider ?? "the configured model")
      break
    }
    const session: ActiveSession = {
      role, lastActivity: startedAt, startedAt, steps: 0, noneInARow: 0, progress: false, stepLimit: bounds.max_steps_per_session,
      denials: new Map(), provider, model, fallback, override, cause: "question_open",
      questionRefs: pending.map(({ id, ref }) => ({ id, ref })),
    }
    const problem = override ? undefined : await this.deps.modelProblem?.(role).catch(() => undefined)
    if (problem) {
      const cause = makeCause("model_unavailable", problem)
      if (fallback) return this.retryStart(session, cause)
      await this.suspend(role, cause)
      return false
    }
    let id: string | undefined
    try {
      id = await client.create(role, "OpenBoard runner: planner", undefined, override)
      this.active.set(id, session)
      this.noteStart(session, id, undefined, "question_open")
      this.act({ session: id, role, type: "start", ...(model ? { model } : {}) })
      const prompted = await client.prompt(id, buildQuestionPrompt(this.deps.boardDir, pending as Parameters<typeof buildQuestionPrompt>[1]))
      session.promptError = promptErrorText(prompted)
      const sessionID = id
      void Promise.resolve().then(() => client.wait(sessionID)).then(
        (value) => this.ended(sessionID, session, value, false),
        (error) => this.ended(sessionID, session, error, true),
      )
      return id
    } catch (error) {
      const providerFailure = fallback ? extractCause(error, true) : undefined
      if (isProviderFailure(providerFailure)) {
        const retried = await this.retryStart(session, providerFailure, id)
        if (!retried && session.questionRefs?.length) escalateFailedQuestions(this.deps.board, session.questionRefs, this.deps.boardDir)
        return retried
      }
      const unavailable = extractCause(error)
      if (unavailable?.kind === "model_unavailable") {
        if (id === undefined) await this.suspend(role, unavailable)
        else await this.stop(id, session, "ended", unavailable)
        return false
      }
      const cause = makeCause("start_failed", error instanceof Error ? error.message : "the session did not start")
      if (id === undefined) await this.finish(null, session, "start_failed", cause)
      else await this.stop(id, session, "start_failed", cause)
      return false
    }
}
export async function retryStart(this: Runner, session: ActiveSession, cause: Cause, id?: string, facts?: unknown): Promise<string | false> {
  const { role, fallback } = session
  if (!fallback) return false
  if (id !== undefined && !session.stopping) {
    session.stopping = true
    try { await this.deps.client.interrupt(id) } catch {}
  }
  if (id !== undefined && this.deps.board.config.roles[role]?.independent_of)
    fallback.card ??= this.deps.board.heldBy(id)
  if (!fallback.counted) this.noteStart(session, null, fallback.probe, session.cause)
  await this.finish(id ?? null, session, "ended", cause, undefined, false, facts, true)
  if ((cause.kind === "auth" || cause.kind === "quota") && !cause.provider && session.provider) cause.provider = session.provider
  if (cause.kind === "auth") await this.pauseProvider(role, cause, true)
  if (this.gate().runner === "on" && this.deps.board.writable) {
    if (fallback.pending) {
      const synced = syncRoutingQuestions(this.deps.board, this.deps.boardDir, this.deps.now())
      if (!synced.enabled) return id ?? "owner"
      const open = new Set(synced.pending.map((item) => `${item.id}:${item.ref}`))
      const remaining = fallback.pending.filter((item) => open.has(`${item.id}:${item.ref}`))
      if (!remaining.length) return false
      return this.startQuestionBody(remaining, fallback, cause)
    }
    return this.startBody(role, fallback.skill, fallback.probe, fallback.preferId, fallback, cause)
  }
  return false
}
export function journalWait(this: Runner, note: WorktreeNote) {
  const { board } = this.deps
  if (!board.writable) return
  const current = mergeWaits(board).get(note.id)
  if (note.type === "worktree_waiting") {
    if (current && current.target === note.target && current.branch === note.branch && current.base === note.base) return
    board.note("worktree_waiting", { id: note.id, target: note.target, branch: note.branch, base: note.base })
  } else if (current) board.note("worktree_unblocked", { id: note.id })
}
export function dependencyWait(this: Runner, record: BoardRecord, cfg: RunnerConfig): Unmerged | undefined {
  const found = cardDependencyWait(this.deps.board, record, this.deps.project, cfg)
  if (found.note) this.journalWait(found.note)
  return found.wait
}
export function ended(this: Runner, id: string, session: ActiveSession, value: unknown, rejected: boolean) {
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
export async function checkWaited(this: Runner, id: string, session: ActiveSession, graceMs?: number) {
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
export async function readSession(this: Runner, id: string): Promise<unknown> {
  try { return await this.deps.client.read?.(id) } catch {}
}
export async function finishEnded(this: Runner, id: string, session: ActiveSession, value: unknown, rejected: boolean) {
  let cause = this.causeOf(value, rejected)
  if (!session.progress && session.lastDenial && (!cause || cause.kind === "unknown"))
    cause = denialCause(session.lastDenial)
  const providerFailure = session.fallback ? extractCause(value, true) : undefined
  if (isProviderFailure(providerFailure)) {
    const retried = await this.retryStart(session, providerFailure, id, value)
    if (!retried && session.cause === "question_open" && session.questionRefs?.length) escalateFailedQuestions(this.deps.board, session.questionRefs, this.deps.boardDir)
    void this.trigger()
    return
  }
  await this.finish(id, session, cause?.kind === "permission_denied" ? "permission_denied" : "ended", cause, undefined, false, value)
}
export function causeOf(this: Runner, value: unknown, rejected: boolean): Cause | undefined {
  const found = extractCause(value)
  if (found) return found
  const failed = !!value && typeof value === "object" && "failed" in value && (value as { failed?: unknown }).failed
  return rejected || failed ? unknownCause() : undefined
}
