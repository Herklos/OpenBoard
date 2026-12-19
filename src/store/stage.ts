import { basename, dirname, join } from "node:path"
import { recordListedForOwner, routingListContext } from "../routing/views.ts"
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
  op.list = function fn_list(self: Open, filter: { needsYou?: boolean; status?: string; tag?: string } = {}): BoardRecord[]{
  const tag = filter.tag === undefined ? undefined : normalizeTag(filter.tag)
  op.sweep(self)
  const boardDir = dirname(dirname(self.log.path))
  const routing = filter.needsYou ? routingListContext(boardDir) : undefined
  return [...self.state.records.values()]
    .filter((r) => tag === undefined || r.tags.includes(tag))
    .filter((r) => (filter.status ? r.status === filter.status : true))
    .filter((r) => (filter.needsYou ? recordListedForOwner(boardDir, self.events, r, (id) => self.state.records.get(id), routing) : true))
    .sort((a, b) => a.seq - b.seq)
}
}
