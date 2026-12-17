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
import { acceptanceItem, acceptanceWithStates, checkedCriteria, checkedFields, checkedRule, decisionNote, duplicateLink, evidenceField, invalidLink, linkType, normalizeTag, OWNER_VIAS, roleOfEntry } from "./fields.ts"
import { BOARD_FORMAT, BoardError, PREFIX, boundText, checkedNeedsReason, emptyBreaker, emptyRunner, emptyState, hasNew, historyActorOf, historyByOf, isCount, isObject, limits, sameLink, snapshotSum, stepLabel, type Actor, type BoardRecord, type Fields, type FileInput, type History, type Lease, type Link, type NeedsReason, type OwnerNote, type Phase, type ReviewNote, type Run, type RunnerState, type SnapshotState, type HistoryEntry, type Open, type PreparedFile, type State, type Submission, type SuspendedRole } from "./types.ts"
import type { Board } from "./board.ts"

import type { Ops } from "./ops.ts"
export function register(op: Ops) {
  op.commit = function fn_commit(self: Open, type: string, data: Record<string, unknown>): BoardEvent{
  if (!self.log.writable) throw new BoardError("read_only", "This board was opened read-only.", "Run the command from the server, or use openboard list/show/verify/doctor.")
  const newer = self.formatRefusal()
  if (newer) throw newer
  const merged: Record<string, unknown> = { ...self.stamp, ...data }
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key]
  const ts = self.now().toISOString()
  const pending = merged.pending as BoardRecord["run"]["pending"]
  const reason = pending?.reason
  if (reason?.blockers?.some((blocker) => typeof blocker !== "string")) {
    merged.pending = { ...pending, reason: {
      ...reason, blockers: reason.blockers.map((blocker) => typeof blocker === "string" ? blocker : { ...blocker, since: ts }),
    } }
  }
  const e = self.log.append(type, merged, ts)
  op.apply(self, e)
  try { self.onCommit?.(e) } catch {}
  return e
}

// ---- helpers ----------------------------------------------------------------------------------------------
  op.rec = function fn_rec(self: Open, id: string): BoardRecord{
  const r = self.state.records.get(id)
  if (!r) throw new BoardError("not_found", `No record ${id}.`, "Use board_list to see record ids.")
  return r
}
  op.entry = function fn_entry(self: Open, r: BoardRecord): FlowEntry | undefined{
  return r.flow[r.run.pos]
}
  op.holdsKind = function fn_holdsKind(self: Open, role: string, kind: string): boolean{
  for (const record of self.state.records.values()) {
    if (record.kind === kind && record.run.lease?.role === role) return true
  }
  return false
}
  op.role = function fn_role(self: Open, name: string): Role{
  const role = self.config.roles[name]
  if (!role) throw new BoardError("unknown_role", `Role ${name} is not defined.`, `Defined roles: ${Object.keys(self.config.roles).join(", ")}.`)
  return role
}
/** A step whose role has independent_of and directly follows another step is the verification stage of that step (HBoard D4). */
  op.isVerifyStage = function fn_isVerifyStage(self: Open, r: BoardRecord): boolean{
  const e = op.entry(self, r)
  if (!e || !("step" in e) || r.run.pos === 0) return false
  const prev = r.flow[r.run.pos - 1]
  return !!prev && "step" in prev && !!self.config.roles[roleOfEntry(e)!]?.independent_of
}
  op.holder = function fn_holder(self: Open, r: BoardRecord, session: string): Lease{
  const l = r.run.lease
  if (r.run.phase !== "leased" || !l) throw new BoardError("not_leased", `${r.id} is not leased.`, "Call board_claim first.")
  if (l.session !== session) throw new BoardError("not_lease_holder", `${r.id} is leased by another session.`, "Take other work with board_claim.")
  return l
}
  op.policyCloses = function fn_policyCloses(self: Open, record: BoardRecord, roleName: string): boolean{
  const approvals = self.config.approvals
  if (!approvals?.delegate.includes(record.kind)) return false
  if (self.config.roles[roleName]?.class !== "validator") return false
  return !approvals.keep.some((rule) => rule.kind === record.kind && record.fields[rule.field] === rule.equals)
}
  op.land = function fn_land(self: Open, id: string, roleName: string, transition: ReturnType<Board["advanceFrom"]>, extra?: Record<string, unknown>): BoardRecord{
  const current = op.rec(self, id)
  op.checkPublication(self, current, transition.status)
  op.commit(self, "advanced", { id, ...transition, ...extra })
  let next = op.rec(self, id)
  const gate = next.flow[next.run.pos]
  if (next.run.phase === "awaiting_approval" && next.run.pending?.gate === true && gate && "gate" in gate && op.policyCloses(self, next, roleName)) {
    const closed = op.advanceFrom(self, next, next.run.pos)
    const status = gate.then?.status ?? closed.status
    try { op.checkPublication(self, next, status) }
    catch (error) {
      if (!(error instanceof BoardError)) throw error
      op.fireHandoffs(self, next)
      return next
    }
    op.commit(self, "advanced", { id, ...closed, status, by: "policy" })
    next = op.rec(self, id)
  }
  op.fireHandoffs(self, next)
  op.publishDecision(self, next)
  return next
}
  op.advanceFrom = function fn_advanceFrom(self: Open, r: BoardRecord, fromPos: number, last?: Submission, reason?: NeedsReason): { pos: number; phase: Phase; status?: string; last?: Submission; pending?: { gate: boolean; reason?: NeedsReason } }{
  const pos = fromPos + 1
  const next = r.flow[pos]
  if (!next) return { pos, phase: "done" as Phase, status: r.status === "approved" ? "approved" : "done", last }
  if ("gate" in next) return { pos, phase: "awaiting_approval" as Phase, pending: { gate: true, ...(reason ? { reason } : {}) }, last }
  return { pos, phase: "queued" as Phase, last }
}
  op.requiresOf = function fn_requiresOf(self: Open, e: FlowEntry): string[]{
  return "step" in e ? (e.requires ?? []) : []
}

// ---- sweep: leases that ran out go back to the queue ------------------------------------------------------
  op.sweep = function fn_sweep(self: Open): string[]{
  const t = self.now().getTime()
  const expired: string[] = []
  for (const r of self.state.records.values()) {
    const l = r.run.lease
    if (r.run.phase === "leased" && l && Date.parse(l.expiresAt) <= t) {
      if (self.log.writable && !self.formatRefusal()) op.commit(self, "lease_expired", { id: r.id, session: l.session })
      else {
        op.apply(self, { type: "lease_expired", data: { id: r.id, session: l.session } } as unknown as BoardEvent)
        r.run.leaseExpired = true
      }
      expired.push(r.id)
    }
  }
  op.retryHandoffs(self)
  op.spawnRepeats(self)
  return expired
}
  op.releaseOrphanLeases = function fn_releaseOrphanLeases(self: Open): string[]{
  if (!self.log.writable || self.formatRefusal()) return []
  let current: BoardEvent | undefined
  const link = new Map<string, BoardEvent | undefined>()
  const ended = new Set(["released", "lease_expired", "lease_released", "advanced", "held", "requeued"])
  for (const e of self.events) {
    if (e.type === "server_started") current = e
    const id = typeof e.data.id === "string" ? e.data.id : undefined
    if (!id) continue
    if (e.type === "claimed") link.set(id, current)
    else if (ended.has(e.type)) link.delete(id)
  }
  const mine = current
  const noted = new Set(self.events.filter((e) => e.type === "lease_release_skipped" && typeof e.data.id === "string").map((e) => String(e.data.id)))
  const released: string[] = []
  for (const r of [...self.state.records.values()].sort((a, b) => a.seq - b.seq)) {
    if (r.run.phase !== "leased" || !r.run.lease) continue
    const known = link.has(r.id)
    const start = link.get(r.id)
    if (!mine || !known || !start) {
      if (!noted.has(r.id)) {
        op.note(self, "lease_release_skipped", { id: boundText(r.id, 64) ?? r.id, reason: "ambiguous" })
        noted.add(r.id)
      }
      continue
    }
    if (start === mine) continue
    const pid = start.data.pid
    const rawStart = typeof start.data.lock_start === "string" ? start.data.lock_start : typeof start.data.start === "string" ? start.data.start : undefined
    if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && rawStart && processAlive(pid)) {
      const observed = processStart(pid)
      if (observed && sameProcessStart(rawStart, observed)) continue
    }
    const session = boundText(r.run.lease.session, 200)
    if (!session) continue
    const startText = rawStart ? boundText(rawStart, 80) : undefined
    const previous = typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && startText ? { pid, start: startText } : undefined
    op.commit(self, "lease_released", { id: r.id, reason: "server_restart", session, ...(previous ? { previous } : {}) })
    released.push(r.id)
  }
  return released
}
/** An audit line that changes no record. */
  op.note = function fn_note(self: Open, type: string, data: Record<string, unknown>): BoardEvent{
  return op.commit(self, type, data)
}

/** Extra fields merged into each commit while `fn` runs. Data keys win. */
  op.runStamped = function runStamped<T>(self: Open, stamp: Record<string, unknown>, fn: () => T): T{
  const prev = self.stamp
  self.stamp = { ...prev, ...stamp }
  let sync = true
  try {
    const value = fn()
    const promise = value as Promise<unknown> | undefined
    if (promise && typeof promise.then === "function") {
      sync = false
      return promise.finally(() => { self.stamp = prev }) as T
    }
    return value
  } finally {
    if (sync) self.stamp = prev
  }
}
  op.touch = function fn_touch(self: Open, session: string): void{
  const id = self.state.sessions.get(session)
  if (!id) return
  const r = self.state.records.get(id)!
  if (r.run.lease) r.run.lease = { ...r.run.lease, expiresAt: new Date(self.now().getTime() + self.config.leaseMinutes * 60_000).toISOString() }
}

// ---- operations -------------------------------------------------------------------------------------------
  op.prepareFile = function fn_prepareFile(self: Open, input: FileInput, actorRole?: string): PreparedFile{
  if (!Object.hasOwn(PREFIX, input.kind))
    throw new BoardError("unknown_kind", `Unknown kind ${input.kind}.`, `Use ${KINDS.join(", ")}.`)
  if (actorRole && actorRole !== "owner") {
    if (!op.role(self, actorRole).writes.includes(input.kind))
      throw new BoardError("role_cannot_write", `Role ${actorRole} may not file ${input.kind}.`, "Ask a role that writes this kind, or ask the owner (/file in the owner agent).")
  }
  const wf = selectWorkflow(self.config, input)
  const domain = filingDomain(self.config, input.domain)
  if (input.repeat !== undefined && actorRole && actorRole !== "owner")
    throw new BoardError("repeat_owner_only", "Only the owner can set a repeat.", "Ask the owner to file the series.")
  const repeat = input.repeat === undefined ? undefined : op.checkedRepeat(self, input.repeat, input.kind, wf.name)
  const fields = input.fields === undefined ? {} : checkedFields(input.fields, input.title, (recordId) => self.state.records.has(recordId))
  const cites = input.cites ?? []
  for (const id of cites) op.rec(self, id)
  const refs = input.refs === undefined ? undefined : (() => {
    if (!Array.isArray(input.refs) || !input.refs.every((id) => typeof id === "string" && id))
      throw new BoardError("invalid_refs", "refs must be a list of record ids.")
    for (const id of input.refs) {
      if (!self.state.records.has(id)) throw new BoardError("ref_missing", `No ref target ${id}.`, "File the source record first, or drop the ref.")
    }
    return [...input.refs]
  })()
  const body = (input.body === undefined || input.body.trim() === "") && wf.template ? wf.template : input.body
  const prepared = {
    kind: input.kind, title: input.title, body, workflow: wf.name,
    ...(domain ? { domain: domain.name } : {}), flow: wf.flow, cites,
    ...(refs && refs.length ? { refs } : {}), fields, links: [] as Link[],
    ...(repeat ? { repeat } : {}),
  }
  op.refuseCheckMismatch(self, prepared)
  return prepared
}

/** First tests_pass step only. A missing step or check does not fall forward. */
  op.roleCheckOf = function fn_roleCheckOf(self: Open, flow: FlowEntry[]): string | undefined{
  const step = flow.find((entry) => "step" in entry && entry.requires?.includes("tests_pass"))
  if (!step || !("step" in step)) return undefined
  return self.config.roles[step.step.split(".")[0]!]?.check || undefined
}

/** Same-domain task workflow: coding-task if present, otherwise the first by name. No second workflow. */
  op.specTaskFlow = function fn_specTaskFlow(self: Open, domain: string | undefined): FlowEntry[] | undefined{
  const name = domain ?? op.ownerOfKind(self, "spec_row")
  const listed = name ? self.config.domains[name]?.workflows : undefined
  if (!listed) return undefined
  const eligible = listed.flatMap((workflowName) => {
    const workflow = self.config.workflows[workflowName]
    return workflow && workflow.applies_to.split(",").some((kind) => kind.trim() === "task") ? [workflow] : []
  })
  if (!eligible.length) return undefined
  const selected = eligible.find((workflow) => workflow.name === "coding-task")
    ?? [...eligible].sort((a, b) => a.name < b.name ? -1 : 1)[0]!
  return selected.flow
}
  op.refuseCheckMismatch = function fn_refuseCheckMismatch(self: Open, record: { kind: string; body?: string; fields: Record<string, unknown>; flow: FlowEntry[]; domain?: string }){
  if (record.kind !== "task" && record.kind !== "spec_row") return
  const flow = record.kind === "task" ? record.flow : op.specTaskFlow(self, record.domain)
  const texts = [record.body ?? "", ...acceptanceText(record.fields.acceptance)]
  const error = acceptanceCheckRefusal(texts, flow ? op.roleCheckOf(self, flow) : undefined)
  if (error) throw new BoardError(error.code, error.message, error.next)
}
  op.ownerOfKind = function fn_ownerOfKind(self: Open, kind: string): string | undefined{
  for (const domain of Object.values(self.config.domains)) {
    if ((domain.owns ?? []).includes(kind)) return canonicalDomain(domain.name)
  }
  return undefined
}
  op.hasRef = function fn_hasRef(self: Open, kind: string, sourceId: string): boolean{
  for (const record of self.state.records.values()) {
    if (record.kind === kind && record.refs?.includes(sourceId)) return true
  }
  return false
}
  op.fireHandoffs = function fn_fireHandoffs(self: Open, source: BoardRecord): void{
  if (source.status !== "approved" && source.status !== "done") return
  for (const domain of Object.values(self.config.domains)) {
    for (const handoff of domain.handoffs ?? []) {
      if (handoff.kind !== source.kind) continue
      const triggerOk = handoff.on === "done" ? source.status === "done" : source.status === "approved" || source.status === "done"
      if (!triggerOk) continue
      const domainName = op.ownerOfKind(self, handoff.to)
      if (!domainName) continue
      if (op.hasRef(self, handoff.to, source.id)) continue
      self.handoffsBusy = true
      try {
        const fields: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(source.fields)) {
          if (key === "tags" || key === "evidence" || key === "usage" || key === "branch" || key === "owner_role" || key === "schema" || key === "blockers" || key === "cost" || key === "tokens") continue
          fields[key] = value
        }
        const sections = [`From ${source.id} (${source.kind}): ${source.title}`]
        if (source.body) sections.push(source.body)
        const acceptance = acceptanceText(fields.acceptance)
        if (acceptance.length) sections.push(`Acceptance criteria:\n${acceptance.join("\n")}`)
        self.file({ kind: handoff.to, title: source.title, body: sections.join("\n\n"), fields, refs: [source.id], domain: domainName }, undefined, { handoff: { from: source.id } })
      } catch { /* pending via pendingHandoffs(); retried on sweep/open */ }
      finally { self.handoffsBusy = false }
    }
  }
}

/** Approved/done sources whose downstream handoff target is missing. */
  op.pendingHandoffs = function fn_pendingHandoffs(self: Open): { id: string; to: string }[]{
  const out: { id: string; to: string }[] = []
  for (const source of self.state.records.values()) {
    if (source.status !== "approved" && source.status !== "done") continue
    for (const domain of Object.values(self.config.domains)) {
      for (const handoff of domain.handoffs ?? []) {
        if (handoff.kind !== source.kind) continue
        const triggerOk = handoff.on === "done" ? source.status === "done" : source.status === "approved" || source.status === "done"
        if (!triggerOk) continue
        if (!op.ownerOfKind(self, handoff.to)) continue
        if (op.hasRef(self, handoff.to, source.id)) continue
        out.push({ id: source.id, to: handoff.to })
      }
    }
  }
  return out
}
  op.retryHandoffs = function fn_retryHandoffs(self: Open): void{
  if (!self.log.writable || self.handoffsBusy || self.formatRefusal()) return
  for (const record of [...self.state.records.values()]) op.fireHandoffs(self, record)
}
  op.fileSignal = function fn_fileSignal(self: Open, input: { source: string; signature: string; title: string; body?: string; fields?: Fields }): { id: string; deduplicated?: true }{
  const domain = op.ownerOfKind(self, "incident")
  if (!domain) throw new BoardError("signal_no_incident_owner", "No installed domain owns incident.", "openboard domain install ops")
  const { source, title, body } = input
  const signature = `${source}/${input.signature}`
  const open = op.records(self).find((r) => r.kind === "incident" && r.run.phase !== "done" && r.run.phase !== "failed" && r.fields.signature === signature)
  if (open) return { id: open.id, deduplicated: true }
  const record = self.file({
    kind: "incident", domain, title, body, fields: { ...input.fields, signature, source },
  }, undefined, { signal: { source, signature: source === "runner" ? signature : input.signature } })
  return { id: record.id }
}
  op.runnerOpen = function fn_runnerOpen(self: Open, session: string): boolean{
  let open = false
  for (const event of self.events) {
    if (event.type === "runner_started" && event.data.session === session) open = true
    else if (event.type === "runner_stopped" && event.data.session === session) open = false
  }
  return open
}
}
