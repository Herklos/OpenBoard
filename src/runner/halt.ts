import { appendActivity } from "../activity.ts"
import { extractCause, lastAssistantText, makeCause, runnerDiagDetail, sanitizeProviderText, sessionFinished, unknownCause, type Cause, type RunnerDiag } from "../cause.ts"
import { limitsFor, type RunnerConfig } from "../config.ts"
import { loginRefreshedAt } from "../login.ts"
import { usageStopReport } from "../stats.ts"
import { BoardError } from "../store.ts"
import type { Runner } from "./class.ts"
import { denialCause, quietStartDetail, sameProvider, sessionUsage } from "./facts.ts"
import { cardFailureSignature, consecutiveCardFailures, isCardScopedFailure } from "./card-guard.ts"
import { escalateFailedQuestions } from "../routing/runner.ts"
import { plannerOpenQuestions } from "../routing/questions.ts"
import { isProviderFailure, SUSPEND_MS, type ActiveSession } from "./types.ts"

export async function stop(this: Runner, id: string, session: ActiveSession, reason: string, cause?: Cause, why?: string, probe?: boolean) {
  if (this.active.get(id) !== session) return
  session.stopping = true
  try { await this.deps.client.interrupt(id) } catch {}
  const facts = !cause && reason !== "permission_pending" ? await this.readSession(id) ?? session.waited?.value : session.waited?.value
  const found = cause ?? this.causeOf(facts, false)
  const providerFailure = session.fallback && reason === "idle" ? extractCause(facts, true) : undefined
  if (isProviderFailure(providerFailure)) {
    const retried = await this.retryStart(session, providerFailure, id, facts)
    if (retried !== false) return
  }
  await this.finish(id, session, reason, found, why, probe, facts)
}
export async function resumeDue(this: Runner, ): Promise<Map<string, string>> {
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
export async function providerReset(this: Runner, provider: string, ts: string, credentials?: string): Promise<string | undefined> {
  const refreshed = loginRefreshedAt(this.deps.boardDir, provider)
  if (refreshed && Date.parse(refreshed) > Date.parse(ts)) return "login_refreshed"
  if (credentials) {
    const current = await this.deps.credentialFingerprint?.(provider).catch(() => undefined)
    if (current && current !== credentials) return "credentials_changed"
  }
}
export async function providerPause(this: Runner, provider: string): Promise<Cause | undefined> {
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
export async function pauseProvider(this: Runner, role: string, cause: Cause, fallback = false) {
  const { board, providerOf } = this.deps
  const provider = cause.provider
  if (!provider) {
    if (fallback || cause.kind === "quota") return
    const held = board.runner.suspended[role]
    if (!(held?.cause?.kind === "auth")) await this.suspend(role, cause)
    return
  }
  if (fallback || cause.kind === "quota" || Object.keys(board.config.roles).some((other) => this.providersFor(other).length)) {
    const credentials = await this.deps.credentialFingerprint?.(provider).catch(() => undefined)
    const until = new Date(this.deps.now().getTime() + SUSPEND_MS.at(-1)!).toISOString()
    board.note("runner_provider_paused", { provider, cause, until, credentials })
  }
  if (cause.kind !== "auth") return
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
export async function suspend(this: Runner, role: string, cause: Cause | undefined, reason?: string) {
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
export async function finish(this: Runner, id: string | null, session: ActiveSession, reason: string, fromSession?: Cause, why?: string, probeAttempt = false, facts?: unknown, retrying = false) {
  if (id !== null && this.active.get(id) !== session) {
    if (!retrying && session.cause === "question_open" && session.questionRefs?.length) escalateFailedQuestions(this.deps.board, session.questionRefs, this.deps.boardDir)
    return
  }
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
    try { this.deps.onSessionEnd?.(id) } catch { /* transcript flush */ }
    this.keepChildren(id)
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
  const shutdown = reason === "disabled" || reason === "stop_file" || reason === "demoted" || reason === "plugin_reloaded"
  const stillOpen = !!session.questionRefs?.some(({ id: card, ref }) => plannerOpenQuestions(board.events, card).some((q) => q.ref === ref))
  if (session.cause === "question_open" && !retrying && session.questionRefs?.length && !shutdown && (fromSession !== undefined || outcome === "failed" || outcome === "idle" || outcome === "limit" || stillOpen)) escalateFailedQuestions(board, session.questionRefs, this.deps.boardDir)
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
  if (fromSession?.kind === "auth" || fromSession?.kind === "quota") {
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
  let parked = false
  if (outcome === "failed" && card && isCardScopedFailure(cause, reason)) {
    const signature = cardFailureSignature(cause, reason)
    const count = consecutiveCardFailures(board.events, card, signature)
    if (count >= 3) {
      board.parkCardFailure(card, { kind: cause?.kind ?? reason, count, message: cause?.message ?? reason })
      board.note("runner_card_parked", { role, record: card, signature })
      parked = true
    }
  }
  const cfg = this.config()
  this.armBreaker(cfg)
  if (cause?.kind === "auth") await this.pauseProvider(role, cause)
  if (cause?.kind !== "auth" && !parked && !Object.hasOwn(board.runner.suspended, role)) {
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
export function fileFailureSignal(this: Runner, role: string, cause: Cause, day: string, threshold: number) {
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
export function act(this: Runner, line: Parameters<typeof appendActivity>[1]) {
  appendActivity(this.deps.boardDir, line, this.deps.now())
}
