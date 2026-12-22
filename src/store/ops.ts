import type { BoardEvent } from "../events.ts"
import type { FlowEntry, Role } from "../config.ts"
import type { Refusal } from "../guards.ts"
import type { Repeat, RepeatRun } from "../repeat.ts"
import type { Actor, BoardRecord, Fields, FileInput, History, Lease, Link, NeedsReason, Open, OwnerNote, Phase, PreparedFile, ReviewNote, SnapshotState, State, Submission, SuspendedRole } from "./types.ts"

export interface Ops {
  worktreeList(self: Open): { id: string; path: string; branch: string; base: string; head: string }[]
  runnerResume(self: Open, role: string, via?: string): void
  suspendedRoles(self: Open): (SuspendedRole & { role: string })[]
  history(self: Open, id: string): History
  ownerNotes(self: Open, id: string): OwnerNote[]
  reviewNotes(self: Open, id: string): ReviewNote[]
  snapshotState(self: Open): { seq: number; hash: string; state: SnapshotState }
  readSnapshot(self: Open, path: string): { seq: number; state: State; saved: SnapshotState }
  recordHistory(self: Open, e: BoardEvent): void
  apply(self: Open, e: BoardEvent): void
  noteFormat(self: Open, e: BoardEvent): void
  commit(self: Open, type: string, data: Record<string, unknown>): BoardEvent
  rec(self: Open, id: string): BoardRecord
  entry(self: Open, r: BoardRecord): FlowEntry | undefined
  holdsKind(self: Open, role: string, kind: string): boolean
  role(self: Open, name: string): Role
  isVerifyStage(self: Open, r: BoardRecord): boolean
  holder(self: Open, r: BoardRecord, session: string): Lease
  policyCloses(self: Open, record: BoardRecord, roleName: string): boolean
  land(self: Open, id: string, roleName: string, transition: { pos: number; phase: Phase; status?: string; last?: Submission; pending?: { gate: boolean; reason?: NeedsReason } }, extra?: Record<string, unknown>): BoardRecord
  advanceFrom(self: Open, r: BoardRecord, fromPos: number, last?: Submission, reason?: NeedsReason): { pos: number; phase: Phase; status?: string; last?: Submission; pending?: { gate: boolean; reason?: NeedsReason } }
  requiresOf(self: Open, e: FlowEntry): string[]
  sweep(self: Open): string[]
  releaseOrphanLeases(self: Open): string[]
  note(self: Open, type: string, data: Record<string, unknown>): BoardEvent
  runStamped<T>(self: Open, stamp: Record<string, unknown>, fn: () => T): T
  touch(self: Open, session: string): void
  prepareFile(self: Open, input: FileInput, actorRole?: string): PreparedFile
  roleCheckOf(self: Open, flow: FlowEntry[]): string | undefined
  specTaskFlow(self: Open, domain: string | undefined): FlowEntry[] | undefined
  refuseCheckMismatch(self: Open, record: { kind: string; body?: string; fields: Record<string, unknown>; flow: FlowEntry[]; domain?: string }): void
  ownerOfKind(self: Open, kind: string): string | undefined
  hasRef(self: Open, kind: string, sourceId: string): boolean
  fireHandoffs(self: Open, source: BoardRecord): void
  pendingHandoffs(self: Open): { id: string; to: string }[]
  retryHandoffs(self: Open): void
  fileSignal(self: Open, input: { source: string; signature: string; title: string; body?: string; fields?: Fields }): { id: string; deduplicated?: true }
  runnerOpen(self: Open, session: string): boolean
  refuseForeignChild(self: Open, input: FileInput, session?: string): void
  file(self: Open, input: FileInput, actorRole?: string, metadata?: { handoff: { from: string } } | { signal: { source: string; signature: string } } | { repeat: { from: string } }, session?: string): BoardRecord
  stampDomainTag(self: Open, record: BoardRecord, actorRole: string | undefined, domain: string | undefined): void
  projectDir(self: Open): string
  publishDecision(self: Open, record: BoardRecord): void
  checkLinkTarget(self: Open, id: string, link: Link): BoardRecord
  changeLink(self: Open, id: string, input: { type: string; target: string }, actorRole: string | undefined, remove: boolean, replace?: boolean): BoardRecord
  link(self: Open, id: string, link: { type: string; target: string }, actorRole?: string, opts?: { replace?: boolean }): BoardRecord
  unlink(self: Open, id: string, link: { type: string; target: string }, actorRole?: string): BoardRecord
  assertHierarchy(self: Open, id: string, link: Link, links: Link[], kind: string, cites: string[], replace: boolean): void
  hasReverse(self: Open, id: string, link: Link): boolean
  checkPublication(self: Open, r: BoardRecord, status?: string): void
  linksOf(self: Open, id: string): { type: Link["type"] | "blocks" | "duplicated_by"; target: string; direction: "out" | "in"; title?: string; status?: string }[]
  blockedBy(self: Open, id: string): string[]
  tag(self: Open, id: string, change: { add?: string[]; remove?: string[] }, by?: string): BoardRecord
  guardRefusal(self: Open, record: BoardRecord, entry: FlowEntry, at: "claim" | "submit", check?: string, evidence?: unknown, role?: string): Refusal | null
  claimable(self: Open, roleName: string): IterableIterator<BoardRecord>
  eligible(self: Open, roleName: string, opts?: { readonly?: boolean }): BoardRecord[]
  claim(self: Open, roleName: string, who: Actor, prefer?: string): { record: BoardRecord; verifies: boolean; resumed_from?: { session: string; steps: number; summary?: string }; handoff?: { id: string; session: string; role: string; text: string; at: string } } | { none: true }
  latestHandoff(self: Open, id: string): { id: string; session: string; role: string; text: string; at: string } | undefined
  handoffText(self: Open, value: unknown): string | undefined
  recordHandoff(self: Open, session: string, id: string, text: string, role: string): void
  repoPaths(self: Open, value: unknown): string[] | undefined
  submit(self: Open, session: string, id: string, input: { commit?: string; evidence?: unknown; summary?: string; fields?: Fields; needs?: unknown; files_changed?: unknown; handoff?: unknown }): BoardRecord
  hold(self: Open, session: string, id: string, handoff?: unknown): BoardRecord
  logDecision(self: Open, session: string, id: string, text: unknown): BoardRecord
  block(self: Open, session: string, id: string, kind: unknown, cause: unknown, topic?: unknown): BoardRecord
  unblock(self: Open, session: string, id: string, note?: unknown): BoardRecord
  verify(self: Open, session: string, id: string, v: { verdict: "accept" | "reject" | "blocked"; reason?: string; needs?: unknown; minors?: number; criteria?: unknown; rule?: unknown }): BoardRecord
  requestApproval(self: Open, session: string, id: string, summary?: string, structured?: unknown): BoardRecord
  release(self: Open, session: string, id: string): void
  decide(self: Open, id: string, decision: "approve" | "reject", note?: string, choice?: boolean): BoardRecord
  requeue(self: Open, id: string, note?: string, pos?: number): BoardRecord
  parkCardFailure(self: Open, id: string, opts: { kind: string; count: number; message: string }): BoardRecord | undefined
  checkedRepeat(self: Open, value: unknown, kind: string, workflow: string): Repeat
  filedAtOf(self: Open, id: string): string
  seriesRuns(self: Open, id: string): RepeatRun[]
  resumedAt(self: Open, id: string): string | undefined
  spawnGuard(self: Open, series: BoardRecord): string | null
  maybePause(self: Open, series: BoardRecord): void
  considerSeries(self: Open, id: string, manual: boolean): BoardRecord | undefined
  spawnRepeats(self: Open): void
  setRepeat(self: Open, id: string, value: unknown): BoardRecord
  pauseRepeat(self: Open, id: string): BoardRecord
  resumeRepeat(self: Open, id: string): BoardRecord
  runRepeat(self: Open, id: string): BoardRecord
  cancel(self: Open, id: string, note?: string): BoardRecord
  archive(self: Open, id: string, note?: string): BoardRecord
  unarchive(self: Open, id: string, note?: string): BoardRecord
  deleteRecord(self: Open, id: string, note?: string): void
  get(self: Open, id: string): BoardRecord
  records(self: Open): BoardRecord[]
  list(self: Open, filter: { needsYou?: boolean; status?: string; tag?: string }): BoardRecord[]
}
