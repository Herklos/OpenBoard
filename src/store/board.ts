import { dirname, join } from "node:path"
import { canonical, EventLog, type BoardEvent } from "../events.ts"
import { holderAdvice, lockedMessage, LockHeld, processCommand } from "../lock.ts"
import type { Config, FlowEntry, Role } from "../config.ts"
import type { Refusal } from "../guards.ts"
import type { Repeat, RepeatRun } from "../repeat.ts"
import { BOARD_FORMAT, BoardError, emptyState, formatNewerHint, limits, type Actor, type BoardRecord, type Fields, type FileInput, type History, type Lease, type Link, type NeedsReason, type Open, type OwnerNote, type ReviewNote, type RunnerState, type SnapshotState, type Submission } from "./types.ts"
import { answerQuestion, escalateQuestion, overruleQuestion, type AnswerOpts } from "../routing/answer.ts"
import type { EscalationRule } from "../routing/rules.ts"
import type { Ops } from "./ops.ts"
import { register as register_fold } from "./fold.ts"
import { register as register_commit } from "./commit.ts"
import { register as register_filing } from "./filing.ts"
import { register as register_links } from "./links.ts"
import { register as register_stage } from "./stage.ts"

const op = {} as Ops
register_fold(op)
register_commit(op)
register_filing(op)
register_links(op)
register_stage(op)

export class Board {
  private state = emptyState()
  private applied = 0
  private restored = 0
  onCommit?: (e: BoardEvent) => void
  private log: EventLog
  private settings: Config
  private now: () => Date
  static readonly NOTE_MAX = 500
  static readonly DECISION_NOTE_MAX = 2000
  static readonly HANDOFF_MAX = 4000
  static readonly SUMMARY_MAX = 500
  private stamp?: Record<string, unknown>
  /** Any board call by the lease holder renews its lease (HBoard: "touch the board"). */
  private handoffsBusy = false
  private repeatsBusy = false

  private constructor(log: EventLog, config: Config, now: () => Date, snapshot = true, end = log.events.length) {
    this.log = log
    this.settings = config
    this.now = now
    if (snapshot) {
      try {
        const { seq, state } = op.readSnapshot(this as unknown as Open, join(dirname(dirname(log.path)), "state", "snapshot.json"))
        if (seq > 0) {
          this.state = state
          this.applied = seq
          for (const e of log.events.slice(0, seq)) if (e.type === "board_format") op.noteFormat(this as unknown as Open, e)
          for (const e of log.events.slice(seq)) op.apply(this as unknown as Open, e)
          this.restored = seq
          return
        }
      } catch {
        this.state = emptyState()
        this.applied = 0
      }
    }
    for (const e of log.events.slice(0, end)) op.apply(this as unknown as Open, e)
  }
  

  get config(): Config { return this.settings }

  reconfigure(config: Config): void { this.settings = config }

  static open(logPath: string, config: Config, now: () => Date = () => new Date()): Board {
    let log: EventLog
    try { log = EventLog.open(logPath) }
    catch (e) {
      if (!(e instanceof LockHeld)) throw e
      const owner = e.owner
      const command = owner ? processCommand(owner.pid) : undefined
      throw new BoardError("board_locked", lockedMessage(owner, command, config.lockRetrySeconds), `${holderAdvice(command)} Reads (openboard list, show, stats, verify, status, tail) do not need the lock.`)
    }
    try { return new Board(log, config, now) }
    catch (e) { log.close(); throw e }
  }

  static openReadOnly(logPath: string, config: Config, now: () => Date = () => new Date(), snapshot = true): Board {
    return new Board(EventLog.openReadOnly(logPath), config, now, snapshot)
  }

  get events(): readonly BoardEvent[] { return this.log.events }

  get writable(): boolean { return this.log.writable }
  /** Folded `board_format` version. Absent events stay at {@link BOARD_FORMAT}. */

  get format(): number { return this.state.format }

  formatRefusal(): BoardError | undefined {
    if (this.format <= BOARD_FORMAT) return
    const hint = formatNewerHint(this.state.formatBy)
    return new BoardError("board_format_newer", hint, hint)
  }

  get logPath(): string { return this.log.path }

  get lockOwner(): { pid: number; start: string; id: string } | undefined { return this.log.owner }

  get runner(): Readonly<RunnerState> { return this.state.runner }

  utcDay(): string { return this.now().toISOString().slice(0, 10) }

  nowMs(): number { return this.now().getTime() }

  worktree(id: string): RunnerState["worktrees"][string] | undefined { return this.state.runner.worktrees[id] }

  heldBy(session: string): string | undefined { return this.state.sessions.get(session) }

  get fromSnapshot(): number { return this.restored }

  close() {
    this.log.close()
  }

  // ---- projection -------------------------------------------------------------------------------------------

  matchesSnapshot(path: string): boolean {
    try {
      const { seq, saved } = op.readSnapshot(this as unknown as Open, path)
      if (seq === 0 && this.events.length > 0) return false
      const full = this.restored === 0 && seq === this.applied ? this : new Board(this.log, this.config, this.now, false, seq)
      return canonical(saved) === canonical(full.snapshotState().state)
    } catch { return false }
  }
  

  worktreeList(): { id: string; path: string; branch: string; base: string; head: string }[]{ return op.worktreeList(this as unknown as Open) }
  runnerResume(role: string, via = "owner"): void{ return op.runnerResume(this as unknown as Open, role, via) }
  suspendedRoles(){ return op.suspendedRoles(this as unknown as Open) }
  history(id: string): History{ return op.history(this as unknown as Open, id) }
  ownerNotes(id: string): OwnerNote[]{ return op.ownerNotes(this as unknown as Open, id) }
  reviewNotes(id: string): ReviewNote[]{ return op.reviewNotes(this as unknown as Open, id) }
  snapshotState(): { seq: number; hash: string; state: SnapshotState }{ return op.snapshotState(this as unknown as Open) }
  private readSnapshot(path: string){ return op.readSnapshot(this as unknown as Open, path) }
  private recordHistory(e: BoardEvent){ return op.recordHistory(this as unknown as Open, e) }
  private apply(e: BoardEvent){ return op.apply(this as unknown as Open, e) }
  private noteFormat(e: BoardEvent){ return op.noteFormat(this as unknown as Open, e) }
  private commit(type: string, data: Record<string, unknown>): BoardEvent{ return op.commit(this as unknown as Open, type, data) }
  private rec(id: string): BoardRecord{ return op.rec(this as unknown as Open, id) }
  private entry(r: BoardRecord): FlowEntry | undefined{ return op.entry(this as unknown as Open, r) }
  private holdsKind(role: string, kind: string): boolean{ return op.holdsKind(this as unknown as Open, role, kind) }
  private role(name: string): Role{ return op.role(this as unknown as Open, name) }
  private isVerifyStage(r: BoardRecord): boolean{ return op.isVerifyStage(this as unknown as Open, r) }
  private holder(r: BoardRecord, session: string): Lease{ return op.holder(this as unknown as Open, r, session) }
  private policyCloses(record: BoardRecord, roleName: string): boolean{ return op.policyCloses(this as unknown as Open, record, roleName) }
  private land(id: string, roleName: string, transition: ReturnType<Board["advanceFrom"]>, extra?: Record<string, unknown>): BoardRecord{ return op.land(this as unknown as Open, id, roleName, transition, extra) }
  private advanceFrom(r: BoardRecord, fromPos: number, last?: Submission, reason?: NeedsReason){ return op.advanceFrom(this as unknown as Open, r, fromPos, last, reason) }
  private requiresOf(e: FlowEntry): string[]{ return op.requiresOf(this as unknown as Open, e) }
  sweep(): string[]{ return op.sweep(this as unknown as Open) }
  releaseOrphanLeases(): string[]{ return op.releaseOrphanLeases(this as unknown as Open) }
  note(type: string, data: Record<string, unknown>){ return op.note(this as unknown as Open, type, data) }
  runStamped<T>(stamp: Record<string, unknown>, fn: () => T): T{ return op.runStamped(this as unknown as Open, stamp, fn) }
  private touch(session: string){ return op.touch(this as unknown as Open, session) }
  private prepareFile(input: FileInput, actorRole?: string){ return op.prepareFile(this as unknown as Open, input, actorRole) }
  private roleCheckOf(flow: FlowEntry[]): string | undefined{ return op.roleCheckOf(this as unknown as Open, flow) }
  private specTaskFlow(domain: string | undefined): FlowEntry[] | undefined{ return op.specTaskFlow(this as unknown as Open, domain) }
  private refuseCheckMismatch(record: { kind: string; body?: string; fields: Record<string, unknown>; flow: FlowEntry[]; domain?: string }){ return op.refuseCheckMismatch(this as unknown as Open, record) }
  ownerOfKind(kind: string): string | undefined{ return op.ownerOfKind(this as unknown as Open, kind) }
  private hasRef(kind: string, sourceId: string): boolean{ return op.hasRef(this as unknown as Open, kind, sourceId) }
  private fireHandoffs(source: BoardRecord){ return op.fireHandoffs(this as unknown as Open, source) }
  pendingHandoffs(): { id: string; to: string }[]{ return op.pendingHandoffs(this as unknown as Open) }
  private retryHandoffs(){ return op.retryHandoffs(this as unknown as Open) }
  fileSignal(input: { source: string; signature: string; title: string; body?: string; fields?: Fields }): { id: string; deduplicated?: true }{ return op.fileSignal(this as unknown as Open, input) }
  private runnerOpen(session: string): boolean{ return op.runnerOpen(this as unknown as Open, session) }
  private refuseForeignChild(input: FileInput, session?: string){ return op.refuseForeignChild(this as unknown as Open, input, session) }
  file(input: FileInput, actorRole?: string, metadata?: { handoff: { from: string } } | { signal: { source: string; signature: string } } | { repeat: { from: string } }, session?: string): BoardRecord{ return op.file(this as unknown as Open, input, actorRole, metadata, session) }
  private stampDomainTag(record: BoardRecord, actorRole: string | undefined, domain: string | undefined){ return op.stampDomainTag(this as unknown as Open, record, actorRole, domain) }
  private projectDir(): string{ return op.projectDir(this as unknown as Open) }
  private publishDecision(record: BoardRecord){ return op.publishDecision(this as unknown as Open, record) }
  private checkLinkTarget(id: string, link: Link): BoardRecord{ return op.checkLinkTarget(this as unknown as Open, id, link) }
  private changeLink(id: string, input: { type: string; target: string }, actorRole: string | undefined, remove: boolean, replace = false): BoardRecord{ return op.changeLink(this as unknown as Open, id, input, actorRole, remove, replace) }
  link(id: string, link: { type: string; target: string }, actorRole?: string, opts?: { replace?: boolean }): BoardRecord{ return op.link(this as unknown as Open, id, link, actorRole, opts) }
  unlink(id: string, link: { type: string; target: string }, actorRole?: string): BoardRecord{ return op.unlink(this as unknown as Open, id, link, actorRole) }
  private assertHierarchy(id: string, link: Link, links: Link[], kind: string, cites: string[], replace: boolean){ return op.assertHierarchy(this as unknown as Open, id, link, links, kind, cites, replace) }
  private hasReverse(id: string, link: Link): boolean{ return op.hasReverse(this as unknown as Open, id, link) }
  private checkPublication(r: BoardRecord, status?: string){ return op.checkPublication(this as unknown as Open, r, status) }
  linksOf(id: string){ return op.linksOf(this as unknown as Open, id) }
  blockedBy(id: string): string[]{ return op.blockedBy(this as unknown as Open, id) }
  tag(id: string, change: { add?: string[]; remove?: string[] }, by?: string): BoardRecord{ return op.tag(this as unknown as Open, id, change, by) }
  private guardRefusal(record: BoardRecord, entry: FlowEntry, at: "claim" | "submit", check?: string, evidence?: unknown, role?: string): Refusal | null{ return op.guardRefusal(this as unknown as Open, record, entry, at, check, evidence, role) }
  private *claimable(roleName: string): IterableIterator<BoardRecord>{ return yield* op.claimable(this as unknown as Open, roleName) }
  eligible(roleName: string, opts?: { readonly?: boolean }): BoardRecord[]{ return op.eligible(this as unknown as Open, roleName, opts) }
  claim(roleName: string, who: Actor, prefer?: string): { record: BoardRecord; verifies: boolean; resumed_from?: { session: string; steps: number; summary?: string }; handoff?: { id: string; session: string; role: string; text: string; at: string } } | { none: true }{ return op.claim(this as unknown as Open, roleName, who, prefer) }
  latestHandoff(id: string): { id: string; session: string; role: string; text: string; at: string } | undefined{ return op.latestHandoff(this as unknown as Open, id) }
  private handoffText(value: unknown): string | undefined{ return op.handoffText(this as unknown as Open, value) }
  recordHandoff(session: string, id: string, text: string, role: string){ return op.recordHandoff(this as unknown as Open, session, id, text, role) }
  private repoPaths(value: unknown): string[] | undefined{ return op.repoPaths(this as unknown as Open, value) }
  submit(session: string, id: string, input: { commit?: string; evidence?: unknown; summary?: string; fields?: Fields; needs?: unknown; files_changed?: unknown; handoff?: unknown }): BoardRecord{ return op.submit(this as unknown as Open, session, id, input) }
  hold(session: string, id: string, handoff?: unknown): BoardRecord{ return op.hold(this as unknown as Open, session, id, handoff) }
  logDecision(session: string, id: string, text: unknown){ return op.logDecision(this as unknown as Open, session, id, text) }
  block(session: string, id: string, kind: unknown, cause: unknown, topic?: unknown){ return op.block(this as unknown as Open, session, id, kind, cause, topic) }
  answer(id: string, text: string, opts?: AnswerOpts): BoardRecord {
    const record = this.get(id)
    answerQuestion((type, data) => op.commit(this as unknown as Open, type, data), this.events, record, text, opts, { logPath: this.logPath, config: this.config, get: (asked) => this.get(asked) })
    return this.get(id)
  }
  escalate(id: string, ref: number, why: string, rule: EscalationRule, opts?: { role?: string; session?: string }): BoardRecord {
    const record = this.get(id)
    escalateQuestion((type, data) => op.commit(this as unknown as Open, type, data), this.events, record, ref, why, rule, opts)
    return this.get(id)
  }
  overrule(args: { seq?: number; id?: string; ref?: number; text: unknown; sendBack?: boolean }): { sentBack: boolean } {
    return overruleQuestion(this, args)
  }
  unblock(session: string, id: string, note?: unknown){ return op.unblock(this as unknown as Open, session, id, note) }
  verify(session: string, id: string, v: { verdict: "accept" | "reject" | "blocked"; reason?: string; needs?: unknown; minors?: number; criteria?: unknown; rule?: unknown }): BoardRecord{ return op.verify(this as unknown as Open, session, id, v) }
  requestApproval(session: string, id: string, summary?: string, structured?: unknown): BoardRecord{ return op.requestApproval(this as unknown as Open, session, id, summary, structured) }
  release(session: string, id: string){ return op.release(this as unknown as Open, session, id) }
  decide(id: string, decision: "approve" | "reject", note?: string, choice = false): BoardRecord{ return op.decide(this as unknown as Open, id, decision, note, choice) }
  requeue(id: string, note?: string, pos?: number): BoardRecord{ return op.requeue(this as unknown as Open, id, note, pos) }
  parkCardFailure(id: string, opts: { kind: string; count: number; message: string }): BoardRecord | undefined { return op.parkCardFailure(this as unknown as Open, id, opts) }
  private checkedRepeat(value: unknown, kind: string, workflow: string): Repeat{ return op.checkedRepeat(this as unknown as Open, value, kind, workflow) }
  private filedAtOf(id: string): string{ return op.filedAtOf(this as unknown as Open, id) }
  private seriesRuns(id: string): RepeatRun[]{ return op.seriesRuns(this as unknown as Open, id) }
  private resumedAt(id: string): string | undefined{ return op.resumedAt(this as unknown as Open, id) }
  private spawnGuard(series: BoardRecord): string | null{ return op.spawnGuard(this as unknown as Open, series) }
  private maybePause(series: BoardRecord){ return op.maybePause(this as unknown as Open, series) }
  private considerSeries(id: string, manual: boolean): BoardRecord | undefined{ return op.considerSeries(this as unknown as Open, id, manual) }
  private spawnRepeats(){ return op.spawnRepeats(this as unknown as Open) }
  setRepeat(id: string, value: unknown): BoardRecord{ return op.setRepeat(this as unknown as Open, id, value) }
  pauseRepeat(id: string): BoardRecord{ return op.pauseRepeat(this as unknown as Open, id) }
  resumeRepeat(id: string): BoardRecord{ return op.resumeRepeat(this as unknown as Open, id) }
  runRepeat(id: string): BoardRecord{ return op.runRepeat(this as unknown as Open, id) }
  cancel(id: string, note?: string): BoardRecord{ return op.cancel(this as unknown as Open, id, note) }
  archive(id: string, note?: string): BoardRecord{ return op.archive(this as unknown as Open, id, note) }
  unarchive(id: string, note?: string): BoardRecord{ return op.unarchive(this as unknown as Open, id, note) }
  deleteRecord(id: string, note?: string): void{ return op.deleteRecord(this as unknown as Open, id, note) }
  get(id: string): BoardRecord{ return op.get(this as unknown as Open, id) }
  records(): BoardRecord[]{ return op.records(this as unknown as Open) }
  list(filter: { needsYou?: boolean; status?: string; tag?: string } = {}): BoardRecord[]{ return op.list(this as unknown as Open, filter) }
}
