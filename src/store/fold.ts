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
import { ownerAnswerText } from "../routing/answer.ts"
import { foldQuestions } from "../routing/questions.ts"
import { processAlive, processStart, sameProcessStart } from "../lock.ts"
import { applyArchiveEvent } from "../archive/items.ts"
import { claimOrder, filingDomain, selectWorkflow } from "./workflow.ts"
import { applyBreaker, applyRunner, countFor, repairSnapshotCuts, replayDays, rollBreaker, setRunnerValue, validRunnerV2, validRunnerV3 } from "./runner-state.ts"
import { acceptanceItem, acceptanceWithStates, checkedCriteria, checkedFields, checkedRule, decisionNote, duplicateLink, evidenceField, invalidLink, linkType, normalizeTag, OWNER_VIAS, roleOfEntry } from "./fields.ts"
import { BOARD_FORMAT, BoardError, PREFIX, boundText, checkedNeedsReason, emptyBreaker, emptyRunner, emptyState, hasNew, historyActorOf, historyByOf, isCount, isObject, limits, sameLink, snapshotSum, stepLabel, type Actor, type BoardRecord, type Fields, type FileInput, type History, type Lease, type Link, type NeedsReason, type OwnerNote, type Phase, type ReviewNote, type Run, type RunnerState, type SnapshotState, type HistoryEntry, type Open, type PreparedFile, type State, type Submission, type SuspendedRole } from "./types.ts"
import type { Board } from "./board.ts"

import type { Ops } from "./ops.ts"
export function register(op: Ops) {
  op.worktreeList = function fn_worktreeList(self: Open): { id: string; path: string; branch: string; base: string; head: string }[]{
  return Object.entries(self.state.runner.worktrees).map(([id, tree]) => ({ id, ...tree })).sort((a, b) => a.id < b.id ? -1 : 1)
}
  op.runnerResume = function fn_runnerResume(self: Open, role: string, via = "owner"): void{
  if (role === "usage") {
    op.commit(self, "runner_usage_resumed", { via })
    return
  }
  if (!Object.hasOwn(self.runner.suspended, role))
    throw new BoardError("not_suspended", `Runner role ${role} is not suspended.`, "Use board_list with needs_you to see suspended roles.")
  op.commit(self, "runner_resumed", { role, via })
}
  op.suspendedRoles = function fn_suspendedRoles(self: Open): (SuspendedRole & { role: string })[]{
  return Object.keys(self.runner.suspended).sort().map((role) => ({ role, ...self.runner.suspended[role]! }))
}
  op.history = function fn_history(self: Open, id: string): History{
  op.rec(self, id)
  return self.state.history.get(id)!
}

/** The person's last notes for this record, read from its journal events. Not part of replayed state. */
  op.ownerNotes = function fn_ownerNotes(self: Open, id: string): OwnerNote[]{
  op.rec(self, id)
  const notes: (OwnerNote & { order: number })[] = []
  const threads = foldQuestions(self.log.events, id)
  let order = 0
  let lastClaim = -1
  let endedClaim = -1
  const leaseEnd = ["released", "lease_released", "lease_expired", "advanced", "held", "requeued"]
  for (const event of self.log.events) {
    const here = order++
    const data = event.data
    if (data.id === id && event.type === "claimed") lastClaim = here
    else if (data.id === id && lastClaim >= 0 && leaseEnd.includes(event.type)) endedClaim = lastClaim
    if (data.id !== id) continue
    let decision: OwnerNote["decision"] | undefined
    let raw: string | undefined
    const answered = ownerAnswerText(event, threads)
    if (answered) {
      decision = "answer"
      raw = answered
    } else if (event.type === "requeued" && typeof data.note === "string") {
      decision = "requeue"
      raw = data.note
    } else if (event.type === "held" && typeof data.reason === "string" && data.reason.startsWith("rejected:")) {
      decision = "reject"
      raw = data.reason.slice("rejected:".length).trim()
    } else if (event.type === "advanced" && data.rewind !== true && typeof data.note === "string") {
      decision = "approve"
      raw = data.note
    }
    if (!decision || raw === undefined) continue
    const note = decision === "answer" ? raw : sanitizeProviderText(raw, decision === "requeue" ? limits.NOTE_MAX : limits.DECISION_NOTE_MAX)
    if (!note) continue
    const via = typeof data.via === "string" && OWNER_VIAS.has(data.via) ? data.via as OwnerNote["via"] : undefined
    notes.push({ order: here, at: event.ts, ...(via ? { via } : {}), decision, note })
  }
  const afterClaim = (item: OwnerNote & { order: number }) => item.decision === "answer" && item.order > endedClaim
  const kept = notes.filter((item) => !afterClaim(item)).slice(-5)
  const answers = notes.filter(afterClaim)
  return [...kept, ...answers].sort((a, b) => a.order - b.order).map(({ order: _order, ...item }) => item)
}
  op.reviewNotes = function fn_reviewNotes(self: Open, id: string): ReviewNote[]{
  op.rec(self, id)
  const notes: ReviewNote[] = []
  let role: string | undefined
  for (const { type, data, ts } of self.log.events) {
    if (data.id !== id) continue
    if (type === "claimed") role = historyByOf(data.lease)?.role
    if (
      typeof data.loops === "number" && typeof data.reason === "string" &&
      (type === "advanced" || (type === "held" && data.reason.startsWith("loop_exhausted:")))
    ) {
      notes.push({
        at: ts, loop: data.loops, ...(role ? { role } : {}),
        reason: sanitizeProviderText(data.reason, limits.NOTE_MAX),
      })
    }
    if (["released", "lease_expired", "lease_released", "advanced", "held", "requeued"].includes(type)) role = undefined
  }
  return notes.slice(-5)
}
  op.snapshotState = function fn_snapshotState(self: Open): { seq: number; hash: string; state: SnapshotState }{
  const { records, history, logged, runner } = self.state
  return {
    seq: self.applied,
    hash: self.events[self.applied - 1]?.hash ?? "0".repeat(64),
    state: {
      records: [...records.values()].map((record) => {
        const { leaseExpired, ...run } = record.run
        return { ...record, run: { ...run, phase: leaseExpired ? "leased" : run.phase, lease: logged.get(record.id) } }
      }),
      history: Object.fromEntries(history),
      logged: Object.fromEntries(logged),
      runner,
    },
  }
}
  op.readSnapshot = function fn_readSnapshot(self: Open, path: string): { seq: number; state: State; saved: SnapshotState }{
  const { format, seq, hash, sum, state: saved } = JSON.parse(readFileSync(path, "utf8"))
  if ((format !== 2 && format !== 3 && format !== 4) || !Number.isInteger(seq) || seq < 0 || seq > self.events.length
    || (self.events[seq - 1]?.hash ?? "0".repeat(64)) !== hash || snapshotSum(saved) !== sum
    || !Array.isArray(saved.records) || !isObject(saved.history) || !isObject(saved.logged)
    || (format === 2 ? !validRunnerV2(saved.runner) : !validRunnerV3(saved.runner))) throw new Error("Invalid snapshot")
  const state = emptyState()
  for (const record of saved.records as BoardRecord[]) {
    const { id, run } = record
    const history = Object.hasOwn(saved.history, id) ? saved.history[id] : undefined
    const lease = Object.hasOwn(saved.logged, id) ? saved.logged[id] as Lease : undefined
    if (typeof id !== "string" || state.records.has(id) || !isObject(run) || !Array.isArray(record.flow)
      || !isObject(history) || typeof history.created !== "string" || typeof history.updated !== "string" || !Array.isArray(history.entries)
      || (lease !== undefined && (!isObject(lease) || typeof lease.session !== "string" || typeof lease.expiresAt !== "string"
        || typeof lease.role !== "string" || typeof lease.model !== "string" || typeof lease.family !== "string" || state.sessions.has(lease.session)))
      || (run.phase === "leased") !== !!lease) throw new Error("Invalid snapshot record")
    if (record.domain !== undefined) record.domain = canonicalDomain(record.domain)
    state.records.set(id, { ...record, run: { ...run, lease } })
    state.history.set(id, history as History)
    if (lease) {
      state.logged.set(id, lease)
      state.sessions.set(lease.session, id)
    }
  }
  if (format === 2) {
    state.runner = emptyRunner()
    for (const event of self.events.slice(0, seq)) applyRunner(state.runner, event)
    saved.runner = state.runner
  } else {
    state.runner = saved.runner
    repairSnapshotCuts(state.runner)
    if (!isObject(state.runner.quiet)) state.runner.quiet = {}
    if (!isObject(state.runner.overrides)) state.runner.overrides = {}
    if (!isObject(state.runner.resume)) state.runner.resume = {}
    if (!isObject(state.runner.breaker)) {
      state.runner.breaker = emptyBreaker()
      for (const event of self.events.slice(0, seq)) applyBreaker(state.runner, event)
    }
    if (!isObject(state.runner.worktrees) || format !== 4) {
      state.runner.worktrees = {}
      for (const event of self.events.slice(0, seq)) {
        if (event.type === "worktree_created" || event.type === "worktree_reused" || event.type === "worktree_removed")
          applyRunner(state.runner, event)
      }
    }
    replayDays(state.runner, self.events.slice(0, seq))
  }
  return { seq, state, saved }
}
  op.recordHistory = function fn_recordHistory(self: Open, e: BoardEvent): void{
  const d = e.data as any
  const { records, history, logged } = self.state
  if (e.type === "filed") history.set(d.id, { created: e.ts, updated: e.ts, entries: [] })
  const record = history.get(d.id)
  if (!record) return
  record.updated = e.ts
  const r = records.get(d.id)
  const entry: HistoryEntry = { seq: e.seq, ts: e.ts, event: e.type, step: r && stepLabel(op.entry(self, r)) }
  const lease = logged.get(d.id)
  switch (e.type) {
    case "filed":
    case "claimed":
    case "released":
    case "lease_expired":
    case "lease_released":
      break
    case "advanced":
      if (d.rewind === true) return
      if (d.last) {
        const { summary, commit, evidence, files_changed } = d.last
        Object.assign(entry, { event: "submitted", summary, commit, evidence })
        if (Array.isArray(files_changed)) {
          entry.files_changed = files_changed
          entry.milestone = [typeof summary === "string" ? summary : "", ...files_changed].filter(Boolean).join(" · ")
        }
      } else {
        entry.event = lease ? d.reason ? "rejected" : "accepted" : "approved"
        entry.reason = d.reason
        if (typeof d.rule === "string") entry.rule = d.rule
      }
      break
    case "held":
      entry.event = d.phase === "awaiting_approval" ? "approval_requested" : d.phase === "failed" ? "failed" : "held"
      entry.reason = d.reason
      entry.summary = d.pending?.summary
      if (typeof d.rule === "string") entry.rule = d.rule
      break
    case "requeued":
      entry.event = "requeued"
      entry.reason = typeof d.note === "string" ? d.note : undefined
      break
    case "cancelled": case "archived": case "unarchived":
      entry.event = e.type
      entry.reason = typeof d.note === "string" ? d.note : undefined
      break
    case "decision_logged":
      entry.milestone = `Decision logged by ${typeof d.role === "string" ? d.role : "unknown"}`
      entry.summary = typeof d.text === "string" ? d.text : undefined
      break
    case "block":
      entry.milestone = `Blocked: ${d.kind} · ${d.cause}`
      break
    case "unblock":
      entry.milestone = "Unblocked"
      entry.reason = typeof d.note === "string" ? d.note : undefined
      break
    default: return
  }
  const by = historyActorOf(e.type, d, historyByOf(lease))
  if (by) entry.by = by
  record.entries.push(entry)
}
  op.apply = function fn_apply(self: Open, e: BoardEvent): void{
  const d = e.data as any
  const s = self.state
  if (e.seq !== undefined && e.ts !== undefined) {
    op.recordHistory(self, e)
    self.applied = e.seq
    if (e.type === "claimed") s.logged.set(d.id, d.lease)
    else if (["released", "lease_expired", "lease_released", "advanced", "held", "cancelled", "requeued"].includes(e.type)) s.logged.delete(d.id)
  }
  switch (e.type) {
    case "runner_started":
    case "runner_stopped":
    case "runner_suspended":
    case "runner_resumed":
    case "runner_model_override":
    case "runner_card_parked":
    case "runner_breaker_tripped":
    case "runner_breaker_reset":
    case "worktree_created":
    case "worktree_reused":
    case "worktree_removed":
      applyRunner(s.runner, e)
      break
    case "filed":
      s.records.set(d.id, {
        id: d.id, kind: d.kind, title: d.title, body: d.body ?? "", status: "open", workflow: d.workflow, ...(d.domain === undefined ? {} : { domain: canonicalDomain(d.domain) }), flow: d.flow,
        cites: d.cites ?? [], ...(Array.isArray(d.refs) && d.refs.length ? { refs: d.refs as string[] } : {}),
        links: d.links ?? (d.dependsOn ?? []).map((target: string) => ({ type: "depends_on", target })),
        tags: [], fields: d.fields ?? {}, run: { pos: 0, phase: "queued", loops: 0 }, seq: e.seq,
        ...(isSchedule(d.repeat) ? { repeat: d.repeat } : {}),
      })
      break
    case "repeat_set": {
      const series = s.records.get(d.id)
      if (series) {
        if (isSchedule(d.repeat)) series.repeat = d.repeat
        else delete series.repeat
      }
      break
    }
    case "linked":
    case "unlinked":
      s.records.get(d.id)!.links = d.links
      break
    case "tagged":
      s.records.get(d.id)!.tags = d.tags
      break
    case "claimed": {
      const r = s.records.get(d.id)!
      r.run.phase = "leased"
      r.run.lease = d.lease
      s.sessions.set(d.lease.session, d.id)
      delete s.runner.resume[d.id]
      break
    }
    case "released":
    case "lease_expired":
    case "lease_released": {
      const r = s.records.get(d.id)!
      if (r.run.lease) s.sessions.delete(r.run.lease.session)
      r.run.lease = undefined
      r.run.phase = "queued"
      if (e.type === "lease_released") {
        const session = boundText(d.session, 200)
        if (session) setRunnerValue(s.runner.resume, d.id, { session, steps: 0, summary: "the previous server stopped" })
      }
      break
    }
    case "requeued": {
      const r = s.records.get(d.id)!
      if (r.run.lease) s.sessions.delete(r.run.lease.session)
      r.run.phase = "queued"
      r.run.pending = undefined
      r.run.lease = undefined
      r.run.reason = undefined
      if (typeof d.loops === "number") r.run.loops = d.loops
      if (typeof d.pos === "number") r.run.pos = d.pos
      if (isObject(d.resume) && typeof d.resume.session === "string" && isCount(d.resume.steps)) {
        const note: RunnerState["resume"][string] = { session: d.resume.session, steps: d.resume.steps }
        if (typeof d.resume.summary === "string") note.summary = sanitizeProviderText(d.resume.summary, 500)
        setRunnerValue(s.runner.resume, d.id, note)
      }
      break
    }
    case "advanced": // submit, verify and decide all end in a transition
    case "held": {
      const r = s.records.get(d.id)!
      if (r.run.lease) s.sessions.delete(r.run.lease.session)
      r.run.lease = undefined
      r.run.pos = d.pos ?? r.run.pos
      r.run.phase = d.phase
      r.run.loops = d.loops ?? r.run.loops
      r.run.reason = d.reason
      r.run.pending = d.pending
      if (d.last) r.run.last = d.last
      if (d.status) r.status = d.status
      if (d.fields) r.fields = d.fields
      break
    }
    case "cancelled": {
      const r = s.records.get(d.id)!
      if (r.run.lease) s.sessions.delete(r.run.lease.session)
      r.run.lease = undefined
      r.run.phase = "cancelled"
      r.run.pending = undefined
      r.status = "cancelled"
      r.run.reason = typeof d.note === "string" ? d.note : undefined
      break
    }
    case "archived": case "unarchived": case "deleted":
      applyArchiveEvent(s, e)
      break
    case "board_format":
      op.noteFormat(self, e)
      break
  }
}
  op.noteFormat = function fn_noteFormat(self: Open, e: BoardEvent): void{
  const version = e.data.version
  if (typeof version !== "number" || !Number.isFinite(version)) return
  self.state.format = version
  const product = e.data.product
  self.state.formatBy = typeof product === "string" && product.trim() ? product.trim() : undefined
}
}
