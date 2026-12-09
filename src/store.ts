// The board: validated operations on top of the event log. Single writer by construction:
// every public method is synchronous, so in one process operations cannot interleave.
// Events carry the resulting transition, so replaying the log never depends on today's config files.
import { EventLog, type BoardEvent } from "./events.ts"
import { LockHeld } from "./lock.ts"
import { familyOf, type Config, type FlowEntry, type Role } from "./config.ts"

export class BoardError extends Error {
  readonly code: string
  readonly next?: string
  constructor(code: string, message: string, next?: string) {
    super(message)
    this.name = "BoardError"
    this.code = code
    this.next = next
  }
}

export type Phase = "queued" | "leased" | "awaiting_approval" | "done" | "held" | "failed"
export type Actor = { session: string; model: string; agent?: string }
export type Lease = { session: string; role: string; agent?: string; model: string; family: string; expiresAt: string }
export type Submission = { commit?: string; evidence?: unknown; summary?: string; session: string; role: string; model: string; family: string }
export type Run = {
  pos: number
  phase: Phase
  loops: number
  lease?: Lease
  last?: Submission // the latest submission: who produced it and with which model family
  pending?: { gate: boolean; summary?: string }
  reason?: string
  leaseExpired?: boolean // only set on a read-only board, which cannot record the expiry
}
export type BoardRecord = {
  id: string
  kind: string
  title: string
  body: string
  status: string // open | approved | done | held | failed
  workflow: string
  domain?: string
  flow: FlowEntry[] // snapshot pinned at filing (HBoard C4)
  cites: string[]
  dependsOn: string[]
  run: Run
  seq: number
}

type State = { records: Map<string, BoardRecord>; sessions: Map<string, string> } // sessions: session -> record id holding its lease
const PREFIX: Record<string, string> = { task: "T", spec_row: "S", decision: "D" }

const roleOfEntry = (e: FlowEntry): string | undefined => ("step" in e ? e.step.split(".")[0] : undefined)

export class Board {
  private state: State = { records: new Map(), sessions: new Map() }
  private log: EventLog
  readonly config: Config
  private now: () => Date
  private constructor(log: EventLog, config: Config, now: () => Date) {
    this.log = log
    this.config = config
    this.now = now
    for (const e of log.events) this.apply(e)
  }

  static open(logPath: string, config: Config, now: () => Date = () => new Date()): Board {
    let log: EventLog
    try { log = EventLog.open(logPath) }
    catch (e) {
      if (!(e instanceof LockHeld)) throw e
      throw new BoardError("board_locked", `${e.message} (another opencode server on this project).`, "Stop the other server, or use openboard list/show/verify (read-only).")
    }
    try { return new Board(log, config, now) }
    catch (e) { log.close(); throw e }
  }
  static openReadOnly(logPath: string, config: Config, now: () => Date = () => new Date()): Board {
    return new Board(EventLog.openReadOnly(logPath), config, now)
  }
  get events(): readonly BoardEvent[] { return this.log.events }

  close() {
    this.log.close()
  }

  // ---- projection -------------------------------------------------------------------------------------------
  private apply(e: BoardEvent) {
    const d = e.data as any
    const s = this.state
    switch (e.type) {
      case "filed":
        s.records.set(d.id, {
          id: d.id, kind: d.kind, title: d.title, body: d.body ?? "", status: "open", workflow: d.workflow, ...(d.domain === undefined ? {} : { domain: d.domain }), flow: d.flow,
          cites: d.cites ?? [], dependsOn: d.dependsOn ?? [], run: { pos: 0, phase: "queued", loops: 0 }, seq: e.seq,
        })
        break
      case "claimed": {
        const r = s.records.get(d.id)!
        r.run.phase = "leased"
        r.run.lease = d.lease
        s.sessions.set(d.lease.session, d.id)
        break
      }
      case "released":
      case "lease_expired": {
        const r = s.records.get(d.id)!
        if (r.run.lease) s.sessions.delete(r.run.lease.session)
        r.run.lease = undefined
        r.run.phase = "queued"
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
        break
      }
    }
  }

  private commit(type: string, data: Record<string, unknown>): BoardEvent {
    if (!this.log.writable) throw new BoardError("read_only", "This board was opened read-only.", "Run the command from the server, or use openboard list/show/verify/doctor.")
    const e = this.log.append(type, data, this.now().toISOString())
    this.apply(e)
    return e
  }

  // ---- helpers ----------------------------------------------------------------------------------------------
  private rec(id: string): BoardRecord {
    const r = this.state.records.get(id)
    if (!r) throw new BoardError("not_found", `No record ${id}.`, "Use board_list to see record ids.")
    return r
  }
  private entry(r: BoardRecord): FlowEntry | undefined {
    return r.flow[r.run.pos]
  }
  private role(name: string): Role {
    const role = this.config.roles[name]
    if (!role) throw new BoardError("unknown_role", `Role ${name} is not defined.`, `Defined roles: ${Object.keys(this.config.roles).join(", ")}.`)
    return role
  }
  /** A step whose role has independent_of and directly follows another step is the verification stage of that step (HBoard D4). */
  private isVerifyStage(r: BoardRecord): boolean {
    const e = this.entry(r)
    if (!e || !("step" in e) || r.run.pos === 0) return false
    const prev = r.flow[r.run.pos - 1]
    return !!prev && "step" in prev && !!this.config.roles[roleOfEntry(e)!]?.independent_of
  }
  private holder(r: BoardRecord, session: string): Lease {
    const l = r.run.lease
    if (r.run.phase !== "leased" || !l) throw new BoardError("not_leased", `${r.id} is not leased.`, "Call board_claim first.")
    if (l.session !== session) throw new BoardError("not_lease_holder", `${r.id} is leased by another session.`, "Take other work with board_claim.")
    return l
  }
  private advanceFrom(r: BoardRecord, fromPos: number, last?: Submission) {
    const pos = fromPos + 1
    const next = r.flow[pos]
    if (!next) return { pos, phase: "done" as Phase, status: "done", last }
    if ("gate" in next) return { pos, phase: "awaiting_approval" as Phase, pending: { gate: true }, last }
    return { pos, phase: "queued" as Phase, last }
  }
  private requiresOf(e: FlowEntry): string[] {
    return "step" in e ? (e.requires ?? []) : []
  }

  // ---- sweep: leases that ran out go back to the queue ------------------------------------------------------
  sweep(): string[] {
    const t = this.now().getTime()
    const expired: string[] = []
    for (const r of this.state.records.values()) {
      const l = r.run.lease
      if (r.run.phase === "leased" && l && Date.parse(l.expiresAt) <= t) {
        if (this.log.writable) this.commit("lease_expired", { id: r.id, session: l.session })
        else {
          this.apply({ type: "lease_expired", data: { id: r.id, session: l.session } } as BoardEvent)
          r.run.leaseExpired = true
        }
        expired.push(r.id)
      }
    }
    return expired
  }
  /** An audit line that changes no record (sandbox mode at startup, who decided). Replay ignores it. */
  note(type: string, data: Record<string, unknown>) {
    this.commit(type, data)
  }
  /** Any board call by the lease holder renews its lease (HBoard: "touch the board"). */
  private touch(session: string) {
    const id = this.state.sessions.get(session)
    if (!id) return
    const r = this.state.records.get(id)!
    if (r.run.lease) r.run.lease = { ...r.run.lease, expiresAt: new Date(this.now().getTime() + this.config.leaseMinutes * 60_000).toISOString() }
  }

  // ---- operations -------------------------------------------------------------------------------------------
  file(input: { kind: string; title: string; body?: string; cites?: string[]; dependsOn?: string[]; workflow?: string; domain?: string }, actorRole?: string): BoardRecord {
    this.sweep()
    if (actorRole && !this.role(actorRole).writes.includes(input.kind))
      throw new BoardError("role_cannot_write", `Role ${actorRole} may not file ${input.kind}.`, "Ask a role that writes this kind, or ask the owner.")
    const domain = input.domain === undefined ? undefined : this.config.domains[input.domain]
    if (input.domain !== undefined && !domain)
      throw new BoardError("unknown_domain", `Domain ${input.domain} is not installed.`)
    const matchesKind = (kind: string) => kind === input.kind
    const workflows = this.config.workflows
    const wf = input.workflow
      ? (!domain || domain.workflows.includes(input.workflow) ? workflows[input.workflow] : undefined)
      : domain
        ? domain.workflows.map((name) => workflows[name]).find((w) => w && matchesKind(w.applies_to))
        : Object.values(workflows).find((w) => matchesKind(w.applies_to))
    if (!wf) throw new BoardError("no_workflow", `No workflow for kind ${input.kind}.`, "Add one under .board/workflows/.")
    if (!matchesKind(wf.applies_to)) throw new BoardError("workflow_kind_mismatch", `Workflow ${wf.name} applies to ${wf.applies_to}, not ${input.kind}.`)
    for (const id of [...(input.cites ?? []), ...(input.dependsOn ?? [])]) this.rec(id)
    const prefix = PREFIX[input.kind] ?? input.kind.slice(0, 1).toUpperCase()
    const n = [...this.state.records.values()].filter((r) => r.kind === input.kind).length + 1
    const id = `${prefix}-${n}`
    this.commit("filed", { id, kind: input.kind, title: input.title, body: input.body, domain: input.domain, workflow: wf.name, flow: wf.flow, cites: input.cites ?? [], dependsOn: input.dependsOn ?? [] })
    return this.rec(id)
  }

  /** The next eligible record for a role, in filing order. */
  claim(roleName: string, who: Actor): { record: BoardRecord; verifies: boolean } | { none: true } {
    this.sweep()
    this.touch(who.session)
    this.role(roleName)
    if (this.state.sessions.has(who.session))
      throw new BoardError("already_leased", `Session already holds ${this.state.sessions.get(who.session)}.`, "Submit, verify or release it first.")
    for (const r of [...this.state.records.values()].sort((a, b) => a.seq - b.seq)) {
      const e = this.entry(r)
      if (r.run.phase !== "queued" || !e || roleOfEntry(e) !== roleName) continue
      if (r.dependsOn.some((id) => !["done", "approved"].includes(this.rec(id).status))) continue
      if (this.requiresOf(e).includes("spec_rows_approved") && !(r.cites.length > 0 && r.cites.every((id) => this.rec(id).status === "approved"))) continue
      const lease: Lease = {
        session: who.session, role: roleName, agent: who.agent, model: who.model, family: familyOf(who.model, this.config.families),
        expiresAt: new Date(this.now().getTime() + this.config.leaseMinutes * 60_000).toISOString(),
      }
      this.commit("claimed", { id: r.id, lease })
      return { record: this.rec(r.id), verifies: this.isVerifyStage(r) }
    }
    return { none: true }
  }

  submit(session: string, id: string, input: { commit?: string; evidence?: unknown; summary?: string }): BoardRecord {
    this.sweep()
    this.touch(session)
    const r = this.rec(id)
    const l = this.holder(r, session)
    if (this.isVerifyStage(r)) throw new BoardError("wrong_tool", `${id} is at a verification stage.`, "Use board_verify with accept, reject or blocked.")
    const e = this.entry(r)!
    if (this.requiresOf(e).includes("tests_pass")) {
      const ev = input.evidence as { exit_code?: unknown; check?: unknown } | undefined
      const want = this.config.roles[l.role]?.check
      if (!ev || typeof ev !== "object" || ev.exit_code !== 0)
        throw new BoardError("tests_not_passing", "This step requires evidence {check, exit_code: 0}.", "Run the check, then submit its real exit code.")
      if (want && ev.check !== want) throw new BoardError("wrong_check", `Evidence must name the role's check: ${want}.`, "Run that exact command.")
    }
    const last: Submission = { commit: input.commit, evidence: input.evidence, summary: input.summary, session, role: l.role, model: l.model, family: l.family }
    this.commit("advanced", { id, ...this.advanceFrom(r, r.run.pos, last) })
    return this.rec(id)
  }

  verify(session: string, id: string, v: { verdict: "accept" | "reject" | "blocked"; reason?: string }): BoardRecord {
    this.sweep()
    this.touch(session)
    const r = this.rec(id)
    const l = this.holder(r, session)
    if (!this.isVerifyStage(r)) throw new BoardError("wrong_tool", `${id} is not at a verification stage.`, "Use board_submit.")
    const e = this.entry(r) as Extract<FlowEntry, { step: string }>
    if (v.verdict === "blocked") {
      this.commit("held", { id, phase: "held", reason: `blocked: ${v.reason ?? ""}` })
      return this.rec(id)
    }
    if (v.verdict === "accept") {
      if (r.run.last && r.run.last.family === l.family)
        throw new BoardError("same_family", `The work was produced by the ${l.family} family; its verifier must be a different family.`, "Reject or release; another family must accept.")
      if (r.run.last && r.run.last.session === session) throw new BoardError("self_verify", "A session cannot verify its own work.", "Release the record.")
      this.commit("advanced", { id, ...this.advanceFrom(r, r.run.pos) })
      return this.rec(id)
    }
    // reject
    if (!v.reason) throw new BoardError("reason_required", "A reject needs a reason quoting the failing clause.", "Add reason.")
    const loops = r.run.loops + 1
    const max = e.max_loops ?? 3
    if (loops >= max) {
      if ((e.on_exhausted ?? "human") === "fail") this.commit("held", { id, phase: "failed", status: "failed", loops, reason: `loop_exhausted: ${v.reason}` })
      else this.commit("held", { id, phase: "held", loops, reason: `loop_exhausted: ${v.reason}` })
      return this.rec(id)
    }
    const target = e.on_reject ? r.flow.findIndex((x) => "step" in x && x.step === e.on_reject) : r.run.pos - 1
    if (target < 0) throw new BoardError("bad_workflow", `on_reject target ${e.on_reject} not found.`)
    this.commit("advanced", { id, pos: target, phase: "queued", loops, reason: v.reason })
    return this.rec(id)
  }

  /** The holder asks for a person's decision and stops. The lease is dropped; the person decides with decide(). */
  requestApproval(session: string, id: string, summary: string): BoardRecord {
    this.sweep()
    this.touch(session)
    const r = this.rec(id)
    this.holder(r, session)
    this.commit("held", { id, phase: "awaiting_approval", pending: { gate: false, summary } })
    return this.rec(id)
  }

  release(session: string, id: string) {
    this.sweep()
    const r = this.rec(id)
    this.holder(r, session)
    this.commit("released", { id, session })
  }

  /** Owner only. The plugin exposes this to the owner agent and the UI, never to the work agents (see .opencode/agents). */
  decide(id: string, decision: "approve" | "reject", note?: string): BoardRecord {
    this.sweep()
    const r = this.rec(id)
    if (r.run.phase !== "awaiting_approval" || !r.run.pending)
      throw new BoardError("not_awaiting_approval", `${id} is not waiting for a decision.`)
    if (decision === "reject") {
      this.commit("held", { id, phase: "held", reason: `rejected: ${note ?? ""}` })
      return this.rec(id)
    }
    if (!r.run.pending.gate) {
      this.commit("advanced", { id, phase: "queued" }) // approved mid-step: a worker may claim it again
      return this.rec(id)
    }
    const g = this.entry(r) as Extract<FlowEntry, { gate: string }>
    const t = this.advanceFrom(r, r.run.pos)
    this.commit("advanced", { id, ...t, status: g.then?.status ?? t.status })
    return this.rec(id)
  }

  // ---- views ------------------------------------------------------------------------------------------------
  get(id: string): BoardRecord {
    return this.rec(id)
  }
  list(filter: { needsYou?: boolean; status?: string } = {}): BoardRecord[] {
    this.sweep()
    return [...this.state.records.values()]
      .filter((r) => (filter.status ? r.status === filter.status : true))
      .filter((r) => (filter.needsYou ? ["awaiting_approval", "held"].includes(r.run.phase) : true))
      .sort((a, b) => a.seq - b.seq)
  }
}
