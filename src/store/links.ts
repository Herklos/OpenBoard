import { basename, dirname, join } from "node:path"
import { readFileSync } from "node:fs"
import { canonical, type BoardEvent } from "../events.ts"
import { familyOf, KINDS, triggerMatches, type Config, type FlowEntry, type Role } from "../config.ts"
import { canonicalDomain } from "../domain-alias.ts"
import { domainTag, publishDecision } from "../decisions.ts"
import { acceptanceCheckRefusal, acceptanceText, checkFieldTypes, dependencies, guardAt, guardBlockedSentence, published, reaches, type Refusal } from "../guards.ts"
import { failureStreak, isSchedule, parseRepeat, RepeatError, runsBySeries, seriesBlock, type Repeat, type RepeatRun } from "../repeat.ts"
import { recordUsage } from "../stats.ts"
import { sharesHierarchy } from "../relations.ts"
import { sanitizeProviderText } from "../cause.ts"
import { processAlive, processStart, sameProcessStart } from "../lock.ts"
import { claimOrder, filingDomain, selectWorkflow } from "./workflow.ts"
import { applyBreaker, applyRunner, countFor, repairSnapshotCuts, replayDays, rollBreaker, setRunnerValue, validRunnerV2, validRunnerV3 } from "./runner-state.ts"
import { checkedTopic } from "../routing/answer.ts"
import { loadRoutingConfig } from "../routing/config.ts"
import { openQuestions } from "../routing/questions.ts"
import { acceptanceItem, acceptanceWithStates, checkedCriteria, checkedFields, checkedRule, decisionNote, duplicateLink, evidenceField, invalidLink, linkType, normalizeTag, OWNER_VIAS, roleOfEntry } from "./fields.ts"
import { BOARD_FORMAT, BoardError, PREFIX, boundText, checkedNeedsReason, emptyBreaker, emptyRunner, emptyState, hasNew, historyActorOf, historyByOf, isCount, isObject, limits, sameLink, snapshotSum, stepLabel, type Actor, type BoardRecord, type Fields, type FileInput, type History, type Lease, type Link, type NeedsReason, type OwnerNote, type Phase, type ReviewNote, type Run, type RunnerState, type SnapshotState, type HistoryEntry, type Open, type PreparedFile, type State, type Submission, type SuspendedRole } from "./types.ts"
import type { Board } from "./board.ts"

import type { Ops } from "./ops.ts"
export function register(op: Ops) {
  op.submit = function fn_submit(self: Open, session: string, id: string, input: { commit?: string; evidence?: unknown; summary?: string; fields?: Fields; needs?: unknown; files_changed?: unknown; handoff?: unknown }): BoardRecord{
  op.sweep(self)
  op.touch(self, session)
  const handoff = op.handoffText(self, input.handoff)
  const files = op.repoPaths(self, input.files_changed)
  const r = op.rec(self, id)
  const l = op.holder(self, r, session)
  if (op.isVerifyStage(self, r)) throw new BoardError("wrong_tool", `${id} is at a verification stage.`, "Use board_verify with accept, reject or blocked.")
  const e = op.entry(self, r)!
  const parsed = input.fields === undefined ? undefined : checkedFields(input.fields, id, (recordId) => self.state.records.has(recordId))
  const roleClass = self.config.roles[l.role]?.class
  const sentAcceptance = input.fields !== undefined && Object.hasOwn(input.fields, "acceptance")
  if (sentAcceptance && (roleClass === "executor" || roleClass === "validator"))
    throw new BoardError("acceptance_frozen", "Acceptance criteria are frozen once a task is claimed.", "Hold the card and note the needed change; the planner or the owner changes acceptance and the card goes back to the queue.")
  if (parsed && r.kind === "task" && sentAcceptance && JSON.stringify(r.fields.acceptance) !== JSON.stringify(parsed.acceptance))
    throw new BoardError("acceptance_frozen", `${id} acceptance is frozen at claim.`, "Leave acceptance out of submit. Set it when the task is filed, before anyone claims it.")
  const fields = parsed === undefined ? undefined : { ...r.fields, ...parsed }
  const submitted = fields ? { ...r, fields } : r
  op.refuseCheckMismatch(self, submitted)
  const error = op.guardRefusal(self, submitted, e, "submit", self.config.roles[l.role]?.check, input.evidence, l.role)
  if (error) throw new BoardError(error.code, error.message, error.next)
  const last: Submission = { commit: input.commit, evidence: input.evidence, summary: input.summary, ...(files ? { files_changed: files } : {}), session, role: l.role, model: l.model, family: l.family }
  const transition = op.advanceFrom(self, r, r.run.pos, last, checkedNeedsReason(input.needs, (recordId) => self.state.records.has(recordId)))
  const landed = op.land(self, id, l.role, transition, fields && { fields })
  if (handoff) op.recordHandoff(self, session, id, handoff, l.role)
  return landed
}

/** Stop without finishing. The card can be claimed again. An optional handoff is what the next session reads first. */
  op.hold = function fn_hold(self: Open, session: string, id: string, handoff?: unknown): BoardRecord{
  op.sweep(self)
  const text = op.handoffText(self, handoff)
  const r = op.rec(self, id)
  const lease = op.holder(self, r, session)
  if (text) op.recordHandoff(self, session, id, text, lease.role)
  op.commit(self, "released", { id, session })
  return op.rec(self, id)
}
  op.logDecision = function fn_logDecision(self: Open, session: string, id: string, text: unknown): BoardRecord{
  const lease = op.holder(self, op.rec(self, id), session)
  if (typeof text !== "string" || !text.trim() || text.length > limits.DECISION_NOTE_MAX)
    throw new BoardError("too_large", `A decision is at most ${limits.DECISION_NOTE_MAX} characters.`, `Shorten the text to ${limits.DECISION_NOTE_MAX} characters or fewer.`)
  op.commit(self, "decision_logged", { id, text, role: lease.role, session })
  return op.rec(self, id)
}
  op.block = function fn_block(self: Open, session: string, id: string, kind: unknown, cause: unknown, topic?: unknown): BoardRecord{
  const lease = op.holder(self, op.rec(self, id), session)
  const kinds = ["conflict", "dependency", "question", "environment", "other"]
  if (typeof kind !== "string" || !kinds.includes(kind))
    throw new BoardError("schema_invalid", `kind must be ${kinds.join(", ").replace(/, ([^,]*)$/, " or $1")}.`, "Pass conflict, dependency, question, environment or other.")
  if (typeof cause !== "string" || !cause.trim() || cause.length > limits.SUMMARY_MAX)
    throw new BoardError("too_large", `A block cause is at most ${limits.SUMMARY_MAX} characters.`, `Shorten the cause to ${limits.SUMMARY_MAX} characters or fewer.`)
  const keptTopic = checkedTopic(kind, topic)
  const audience = kind === "question" ? (loadRoutingConfig(dirname(dirname(self.log.path))).questions === "owner" ? "owner" : "planner") : undefined
  op.commit(self, "block", { id, kind, cause, ...(keptTopic ? { topic: keptTopic } : {}), ...(audience ? { audience } : {}), role: lease.role, session })
  return op.rec(self, id)
}
  op.unblock = function fn_unblock(self: Open, session: string, id: string, note?: unknown): BoardRecord{
  const lease = op.holder(self, op.rec(self, id), session)
  if (note !== undefined && (typeof note !== "string" || note.length > limits.SUMMARY_MAX))
    throw new BoardError("too_large", `An unblock note is at most ${limits.SUMMARY_MAX} characters.`, `Shorten the note to ${limits.SUMMARY_MAX} characters or fewer.`)
  if (openQuestions(self.log.events, id).some((item) => item.topic === "product" || item.state === "escalated"))
    throw new BoardError("owner_answer_required", "An escalated or product question requires an owner answer.", "Wait for the owner to answer with openboard answer.")
  op.commit(self, "unblock", { id, ...(typeof note === "string" && note ? { note } : {}), role: lease.role, session })
  return op.rec(self, id)
}
  op.verify = function fn_verify(self: Open, session: string, id: string, v: { verdict: "accept" | "reject" | "blocked"; reason?: string; needs?: unknown; minors?: number; criteria?: unknown; rule?: unknown }): BoardRecord{
  op.sweep(self)
  op.touch(self, session)
  const r = op.rec(self, id)
  const l = op.holder(self, r, session)
  if (!op.isVerifyStage(self, r)) throw new BoardError("wrong_tool", `${id} is not at a verification stage.`, "Use board_submit.")
  if (v.rule !== undefined && v.verdict !== "reject")
    throw new BoardError("schema_invalid", "A rule id is only for reject.", "Omit rule, or reject with the failing clause.")
  const rule = v.verdict === "reject" ? checkedRule(v.rule, self.config.rules) : undefined
  const criteria = checkedCriteria(v.criteria)
  if (v.verdict === "accept" && criteria?.some((item) => item.state === "fail"))
    throw new BoardError("criteria_failed", "An accept cannot record a failed acceptance item.", "Use reject, and set that item to fail.")
  const e = op.entry(self, r) as Extract<FlowEntry, { step: string }>
  const needs = checkedNeedsReason(v.needs, (recordId) => self.state.records.has(recordId))
  const pending = needs ? { gate: false, reason: needs } : undefined
  if (v.minors !== undefined && !isCount(v.minors))
    throw new BoardError("schema_invalid", "minors must be a non-negative integer.")
  const verdict = {
    by: l.role, result: { accept: "approved", reject: "changes", blocked: "blocked" }[v.verdict],
    ...(v.minors === undefined ? {} : { minors: v.minors }),
  }
  const acceptance = criteria === undefined ? undefined : acceptanceWithStates(r.fields.acceptance, criteria)
  const fields = {
    ...r.fields,
    ...(acceptance === undefined ? {} : { acceptance }),
    evidence: { ...(isObject(r.fields.evidence) ? r.fields.evidence : {}), verdict },
  }
  if (v.verdict === "blocked") {
    op.commit(self, "held", { id, phase: "held", reason: `blocked: ${v.reason ?? ""}`, pending, fields })
    return op.rec(self, id)
  }
  if (v.verdict === "accept") {
    if (r.run.last && r.run.last.family === l.family)
      throw new BoardError("same_family", `The work was produced by the ${l.family} family; its verifier must be a different family.`, "Reject or release; another family must accept.")
    if (r.run.last && r.run.last.session === session) throw new BoardError("self_verify", "A session cannot verify its own work.", "Release the record.")
    const transition = op.advanceFrom(self, r, r.run.pos, undefined, needs)
    return op.land(self, id, l.role, transition, { fields })
  }
  // reject
  if (!v.reason) throw new BoardError("reason_required", "A reject needs a reason quoting the failing clause.", "Add reason.")
  const loops = r.run.loops + 1
  const max = e.max_loops ?? 3
  if (loops >= max) {
    if ((e.on_exhausted ?? "human") === "fail") op.commit(self, "held", { id, phase: "failed", status: "failed", loops, reason: `loop_exhausted: ${v.reason}`, ...(rule ? { rule } : {}), fields })
    else op.commit(self, "held", { id, phase: "held", loops, reason: `loop_exhausted: ${v.reason}`, pending, ...(rule ? { rule } : {}), fields })
    return op.rec(self, id)
  }
  const target = e.on_reject ? r.flow.findIndex((x) => "step" in x && x.step === e.on_reject) : r.run.pos - 1
  if (target < 0) throw new BoardError("bad_workflow", `on_reject target ${e.on_reject} not found.`)
  op.commit(self, "advanced", { id, pos: target, phase: "queued", loops, reason: v.reason, ...(rule ? { rule } : {}), fields })
  return op.rec(self, id)
}

/** The holder asks for a person's decision and stops. The lease is dropped; the person decides with decide(). */
  op.requestApproval = function fn_requestApproval(self: Open, session: string, id: string, summary?: string, structured?: unknown): BoardRecord{
  op.sweep(self)
  op.touch(self, session)
  const r = op.rec(self, id)
  op.holder(self, r, session)
  const reason = checkedNeedsReason(structured, (recordId) => self.state.records.has(recordId))
  if (typeof summary !== "string" && !reason) throw new BoardError("invalid_reason", "Pass a summary or a structured reason.")
  op.commit(self, "held", { id, phase: "awaiting_approval", pending: {
    gate: false, summary: summary ?? reason?.summary, ...(reason ? { reason } : {}),
  } })
  return op.rec(self, id)
}
  op.release = function fn_release(self: Open, session: string, id: string): void{
  op.sweep(self)
  const r = op.rec(self, id)
  op.holder(self, r, session)
  op.commit(self, "released", { id, session })
}

/** Owner only. The plugin exposes this to the owner agent and the UI, never to the work agents (see .opencode/agents). */
  op.decide = function fn_decide(self: Open, id: string, decision: "approve" | "reject", note?: string, choice = false): BoardRecord{
  op.sweep(self)
  const r = op.rec(self, id)
  if (r.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before deciding.")
  if (!r.run.pending || (r.run.phase !== "awaiting_approval" && !(choice && r.run.phase === "held" && r.run.pending.reason)))
    throw new BoardError("not_awaiting_approval", `${id} is not waiting for a decision.`)
  if (decision === "reject") {
    const kept = decisionNote(note)
    op.commit(self, "held", { id, phase: "held", reason: `rejected: ${kept ?? ""}` })
    return op.rec(self, id)
  }
  const kept = decisionNote(note)
  if (!r.run.pending.gate) {
    op.commit(self, "advanced", { id, phase: "queued", ...(r.run.reason?.startsWith("loop_exhausted") ? { loops: 0 } : {}), ...(kept ? { note: kept } : {}) }) // approved mid-step: a worker may claim it again
    return op.rec(self, id)
  }
  const g = op.entry(self, r) as Extract<FlowEntry, { gate: string }>
  const t = op.advanceFrom(self, r, r.run.pos)
  const status = g.then?.status ?? t.status
  op.checkPublication(self, r, status)
  op.commit(self, "advanced", { id, ...t, status, ...(kept ? { note: kept } : {}) })
  const next = op.rec(self, id)
  op.fireHandoffs(self, next)
  op.publishDecision(self, next)
  return next
}

/** Owner only. Send a held record, or a mid-step approval, back to the same step. */
  op.requeue = function fn_requeue(self: Open, id: string, note?: string, pos?: number): BoardRecord{
  op.sweep(self)
  const r = op.rec(self, id)
  if (r.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before requeuing.")
  const back = typeof pos === "number" && pos >= 0 && pos < r.flow.length && r.status !== "done" && r.status !== "cancelled" && r.run.phase !== "done" && r.run.phase !== "cancelled" && r.run.pos > pos
  const gate = r.run.phase === "awaiting_approval" && r.run.pending?.gate === true
  const ok = r.run.phase === "held" || (r.run.phase === "awaiting_approval" && !gate)
  if (!back && !ok)
    throw new BoardError("not_requeueable", `${id} cannot be requeued.`, gate ? "Decide it with /approve." : "Only a held record, or one waiting without a gate, can be sent back.")
  if (typeof note === "string" && note.length > limits.NOTE_MAX)
    throw new BoardError("too_large", `A requeue note is at most ${limits.NOTE_MAX} characters.`, "Shorten the note.")
  const text = typeof note === "string" && note.length > 0 ? note : undefined
  const resume = text ? { session: "owner", steps: 0, summary: `the owner sent this back: ${text}` } : undefined
  op.commit(self, "requeued", {
    id, ...(back ? { pos } : {}), ...(r.run.reason?.startsWith("loop_exhausted") ? { loops: 0 } : {}),
    ...(text ? { note: text } : {}), ...(resume ? { resume } : {}),
  })
  return op.rec(self, id)
}
  op.parkCardFailure = function fn_parkCardFailure(self: Open, id: string, opts: { kind: string; count: number; message: string }): BoardRecord | undefined {
  let record: BoardRecord
  try { record = op.rec(self, id) } catch { return }
  if (record.run.phase !== "queued" && record.run.phase !== "leased") return record
  const reason = `repeated_failure: ${opts.kind} (${opts.count}x) — ${opts.message}`
  op.commit(self, "held", { id, phase: "held", reason, pending: { gate: false, summary: opts.message } })
  return op.rec(self, id)
}
  op.checkedRepeat = function fn_checkedRepeat(self: Open, value: unknown, kind: string, workflow: string): Repeat{
  let repeat: Repeat
  try { repeat = parseRepeat(value) } catch (error) {
    if (error instanceof RepeatError) throw new BoardError(error.code, error.message, error.next)
    throw error
  }
  const runWorkflow = repeat.run_workflow ?? (kind === "task" ? workflow : undefined)
  if (!runWorkflow)
    throw new BoardError("run_workflow_required", "A series that is not a task needs a run workflow.", "Pass a workflow that applies to task, for example chore.")
  if (repeat.run_workflow) selectWorkflow(self.config, { kind: "task", workflow: repeat.run_workflow })
  return repeat
}
  op.filedAtOf = function fn_filedAtOf(self: Open, id: string): string{
  return self.events.find((event) => event.type === "filed" && event.data.id === id)?.ts ?? self.now().toISOString()
}
  op.seriesRuns = function fn_seriesRuns(self: Open, id: string): RepeatRun[]{
  const usage = recordUsage(self.events)
  return runsBySeries(self.events, (runId) => {
    const record = self.state.records.get(runId)
    if (!record) return
    const spent = usage.get(runId)
    return { status: record.status, phase: record.run.phase, column: "", sessions: spent?.sessions ?? 0, ...(spent?.cost_usd === undefined ? {} : { cost_usd: spent.cost_usd }) }
  }).get(id) ?? []
}
  op.resumedAt = function fn_resumedAt(self: Open, id: string): string | undefined{
  let paused = false
  let at: string | undefined
  for (const event of self.events) {
    if (event.type === "filed" && event.data.id === id && isSchedule(event.data.repeat)) paused = !!event.data.repeat.paused
    if (event.type !== "repeat_set" || event.data.id !== id || !isSchedule(event.data.repeat)) continue
    const next = !!event.data.repeat.paused
    if (paused && !next) at = event.ts
    paused = next
  }
  return at
}
  op.spawnGuard = function fn_spawnGuard(self: Open, series: BoardRecord): string | null{
  const workflowName = series.repeat?.run_workflow ?? (series.kind === "task" ? series.workflow : undefined)
  if (!workflowName) return null
  let flow: BoardRecord["flow"]
  try { flow = selectWorkflow(self.config, { kind: "task", workflow: workflowName }).flow } catch { return null }
  const cites = series.kind === "spec_row" && series.status === "approved" ? [series.id] : [...series.cites]
  const shadow: BoardRecord = {
    ...series, id: `${series.id}#run`, kind: "task", workflow: workflowName, flow, cites, links: [],
    run: { pos: 0, phase: "queued", loops: 0 }, status: "open",
  }
  const entry = flow[0]
  if (!entry) return null
  const refusal = op.guardRefusal(self, shadow, entry, "claim")
  return refusal ? guardBlockedSentence(series.id, refusal) : null
}
  op.maybePause = function fn_maybePause(self: Open, series: BoardRecord): void{
  const repeat = series.repeat
  if (!repeat || repeat.paused || series.archivedAt || series.status === "cancelled" || series.run.phase === "cancelled") return
  const limit = repeat.pause_after_failures ?? 3
  if (!failureStreak(op.seriesRuns(self, series.id), limit, op.resumedAt(self, series.id))) return
  op.commit(self, "repeat_set", { id: series.id, repeat: { ...repeat, paused: { reason: `paused after ${limit} failed runs`, ts: self.now().toISOString(), auto: true } } })
}
  op.considerSeries = function fn_considerSeries(self: Open, id: string, manual: boolean): BoardRecord | undefined{
  const current = self.state.records.get(id)
  if (!current?.repeat) {
    if (manual) throw new BoardError("not_a_series", `${id} is not an ongoing record.`, "Set a repeat with openboard repeat set.")
    return
  }
  if (current.archivedAt) {
    if (manual) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before running.")
    return
  }
  if (current.status === "cancelled" || current.run.phase === "cancelled") {
    if (manual) throw new BoardError("repeat_blocked", `${id} is cancelled.`, "File a new series.")
    return
  }
  op.maybePause(self, current)
  const series = op.rec(self, id)
  const repeat = series.repeat
  if (!repeat) return
  const block = seriesBlock(self.now(), op.filedAtOf(self, id), repeat, op.seriesRuns(self, id), op.spawnGuard(self, series))
  const waiting = !manual && (!block.next_due || Date.parse(block.next_due) > self.now().getTime())
  if (block.reason || waiting) {
    if (manual) throw new BoardError("repeat_blocked", block.reason ?? `${id} is not due.`, "Change the series, or wait until the next run is due.")
    return
  }
  const workflow = repeat.run_workflow ?? series.workflow
  const cites = series.kind === "spec_row" && series.status === "approved" ? [series.id] : [...series.cites]
  return self.file({
    kind: "task", title: `${series.title} · ${self.now().toISOString().slice(0, 10)}`, body: series.body, cites, workflow,
    ...(series.domain ? { domain: series.domain } : {}),
    links: [{ type: "part_of", target: series.id }],
  }, undefined, { repeat: { from: series.id } })
}
  op.spawnRepeats = function fn_spawnRepeats(self: Open): void{
  if (!self.log.writable || self.repeatsBusy) return
  self.repeatsBusy = true
  try {
    for (const record of [...self.state.records.values()].sort((a, b) => a.seq - b.seq)) {
      if (!record.repeat) continue
      op.considerSeries(self, record.id, false)
    }
  } finally { self.repeatsBusy = false }
}

/** Owner only. Replace the schedule. An existing pause stays until resume. */
  op.setRepeat = function fn_setRepeat(self: Open, id: string, value: unknown): BoardRecord{
  const record = op.rec(self, id)
  if (record.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before editing repeat.")
  const next = op.checkedRepeat(self, value, record.kind, record.workflow)
  if (record.repeat?.paused) next.paused = record.repeat.paused
  op.commit(self, "repeat_set", { id, repeat: next })
  return op.rec(self, id)
}
  op.pauseRepeat = function fn_pauseRepeat(self: Open, id: string): BoardRecord{
  const record = op.rec(self, id)
  if (record.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before pausing repeat.")
  if (!record.repeat) throw new BoardError("not_a_series", `${id} is not an ongoing record.`, "Set a repeat with openboard repeat set.")
  op.commit(self, "repeat_set", { id, repeat: { ...record.repeat, paused: { reason: "paused by the owner.", ts: self.now().toISOString() } } })
  return op.rec(self, id)
}
  op.resumeRepeat = function fn_resumeRepeat(self: Open, id: string): BoardRecord{
  const record = op.rec(self, id)
  if (record.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before resuming repeat.")
  if (!record.repeat) throw new BoardError("not_a_series", `${id} is not an ongoing record.`, "Set a repeat with openboard repeat set.")
  const { paused: _paused, ...rest } = record.repeat
  op.commit(self, "repeat_set", { id, repeat: rest })
  return op.rec(self, id)
}

/** Owner only. File a run now. Due time is ignored; every other rule still applies. */
  op.runRepeat = function fn_runRepeat(self: Open, id: string): BoardRecord{
  self.repeatsBusy = true
  try {
    const filed = op.considerSeries(self, id, true)
    if (!filed) throw new BoardError("repeat_blocked", `${id} did not file a run.`, "Check the series.")
    return filed
  } finally { self.repeatsBusy = false }
}

  op.archive = function fn_archive(self: Open, id: string, note?: string): BoardRecord{
  op.sweep(self)
  const r = op.rec(self, id)
  if (r.archivedAt) throw new BoardError("already_archived", `${id} is already archived.`)
  if (r.run.phase === "leased" && r.run.lease && Date.parse(r.run.lease.expiresAt) > self.now().getTime())
    throw new BoardError("card_leased", `${id} is currently leased by ${r.run.lease.role}.`, "Wait for the lease to end before archiving.")
  const kept = decisionNote(note)
  op.commit(self, "archived", { id, ...(kept ? { note: kept } : {}) })
  return op.rec(self, id)
}
  op.unarchive = function fn_unarchive(self: Open, id: string, note?: string): BoardRecord{
  const r = op.rec(self, id)
  if (!r.archivedAt) throw new BoardError("not_archived", `${id} is not archived.`)
  const kept = decisionNote(note)
  op.commit(self, "unarchived", { id, ...(kept ? { note: kept } : {}) })
  return op.rec(self, id)
}
  op.deleteRecord = function fn_deleteRecord(self: Open, id: string, note?: string): void{
  op.sweep(self)
  const r = op.rec(self, id)
  if (r.run.phase === "leased" && r.run.lease && Date.parse(r.run.lease.expiresAt) > self.now().getTime())
    throw new BoardError("card_leased", `${id} is currently leased by ${r.run.lease.role}.`, "Wait for the lease to end before deleting.")
  const kept = decisionNote(note)
  op.commit(self, "deleted", { id, ...(kept ? { note: kept } : {}) })
}
/** Owner only. A record that is not done becomes cancelled and is never claimed. */
  op.cancel = function fn_cancel(self: Open, id: string, note?: string): BoardRecord{
  op.sweep(self)
  const r = op.rec(self, id)
  if (r.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before cancelling.")
  if (r.status === "done" || r.run.phase === "done" || r.status === "cancelled" || r.run.phase === "cancelled")
    throw new BoardError("not_cancellable", r.run.phase === "cancelled" || r.status === "cancelled" ? `${id} is already cancelled.` : `${id} is done.`, "A done record stays done.")
  const kept = decisionNote(note)
  op.commit(self, "cancelled", { id, ...(kept ? { note: kept } : {}) })
  return op.rec(self, id)
}

// ---- views ------------------------------------------------------------------------------------------------
  op.get = function fn_get(self: Open, id: string): BoardRecord{
  return op.rec(self, id)
}
/** A snapshot of records that does not sweep leases or write. */
  op.records = function fn_records(self: Open): BoardRecord[]{
  return [...self.state.records.values()].sort((a, b) => a.seq - b.seq)
}
}
