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
import { hasOpenQuestion, isQuestionSession } from "../routing/questions.ts"
import { claimOrder, filingDomain, selectWorkflow } from "./workflow.ts"
import { applyBreaker, applyRunner, countFor, repairSnapshotCuts, replayDays, rollBreaker, setRunnerValue, validRunnerV2, validRunnerV3 } from "./runner-state.ts"
import { acceptanceItem, acceptanceWithStates, checkedCriteria, checkedFields, checkedRule, decisionNote, duplicateLink, evidenceField, invalidLink, linkType, normalizeTag, OWNER_VIAS, roleOfEntry } from "./fields.ts"
import { BOARD_FORMAT, BoardError, PREFIX, boundText, checkedNeedsReason, emptyBreaker, emptyRunner, emptyState, hasNew, historyActorOf, historyByOf, isCount, isObject, limits, sameLink, snapshotSum, stepLabel, type Actor, type BoardRecord, type Fields, type FileInput, type History, type Lease, type Link, type NeedsReason, type OwnerNote, type Phase, type ReviewNote, type Run, type RunnerState, type SnapshotState, type HistoryEntry, type Open, type PreparedFile, type State, type Submission, type SuspendedRole } from "./types.ts"
import type { Board } from "./board.ts"

import type { Ops } from "./ops.ts"
export function register(op: Ops) {
  op.refuseForeignChild = function fn_refuseForeignChild(self: Open, input: FileInput, session?: string): void{
  if (!session) return
  const targets = new Set<string>()
  for (const id of [...(input.refs ?? []), ...(input.cites ?? []), ...(input.dependsOn ?? [])]) if (id) targets.add(id)
  for (const item of input.links ?? []) if (isObject(item) && "target" in item && typeof item.target === "string" && item.target) targets.add(item.target)
  for (const id of targets) {
    const record = self.state.records.get(id)
    const lease = record?.run.lease
    if (!record || record.run.phase !== "leased" || !lease || lease.session === session) continue
    const linked = (input.refs ?? []).includes(id) || (input.dependsOn ?? []).includes(id)
      || (input.links ?? []).some((item) => isObject(item) && "target" in item && item.target === id)
    const entry = record.flow[record.run.pos]
    const step = entry && "step" in entry ? entry.step : undefined
    const split = input.kind === "task" && step === "planner.split_tasks" && (input.cites ?? []).includes(id)
    if (!linked && !split) continue
    throw new BoardError("lease_required", `${id} is leased by ${lease.role}. File its children from that session.`, `Use the ${lease.role} session that holds ${id}.`)
  }
}
  op.file = function fn_file(self: Open, input: FileInput, actorRole?: string, metadata?: { handoff: { from: string } } | { signal: { source: string; signature: string } } | { repeat: { from: string } }, session?: string): BoardRecord{
  op.refuseForeignChild(self, input, session)
  const parent = op.prepareFile(self, input, actorRole)
  if (input.links !== undefined && !Array.isArray(input.links)) throw invalidLink()
  const inputs = [...(input.links ?? []), ...(input.dependsOn ?? []).map((target) => ({ type: "depends_on", target }))]
  if (inputs.length > 30 || inputs.filter((item) => isObject(item) && hasNew(item)).length > 10)
    throw new BoardError("too_large", "A record can be filed with up to 30 links and 10 new linked records.", parent.kind === "task" ? "Call board_file again with the remaining tasks, each citing the spec; do not redraft the spec." : "File linked records separately.")
  const allowed = actorRole ? self.config.roles[actorRole]?.max_children : undefined
  const created = inputs.filter((item) => isObject(item) && hasNew(item)).length
  if (allowed !== undefined && created > allowed)
    throw new BoardError("too_many_children", `${actorRole} may create ${allowed} new linked record(s) per call; this call creates ${created}.`, `File only the record that was asked for. The owner raises roles.${actorRole}.max_children to allow more.`)
  const caps = actorRole ? self.config.roles[actorRole]?.children : undefined
  if (caps && actorRole) {
    const tally = new Map<string, number>()
    for (const item of inputs) {
      if (!isObject(item) || !hasNew(item)) continue
      const child = item.new
      const kind = isObject(child) && typeof child.kind === "string" ? child.kind : parent.kind
      tally.set(kind, (tally.get(kind) ?? 0) + 1)
    }
    for (const [kind, count] of tally) {
      const cap = caps[kind]
      if (cap !== undefined && count > cap)
        throw new BoardError("too_many_children", `${actorRole} may create ${cap} new linked ${kind} record(s) per call; this call creates ${count}.`, kind === "spec_row" ? "Keep tests inside the same spec." : `File only the record that was asked for. The owner raises roles.${actorRole}.children.${kind} to allow more.`)
    }
    if (caps[parent.kind] === 0 && op.holdsKind(self, actorRole, parent.kind))
      throw new BoardError("too_many_children", `${actorRole} may not file another ${parent.kind} while one is open.`, parent.kind === "spec_row" ? "Keep tests inside the same spec." : `File only the record that was asked for. The owner raises roles.${actorRole}.children.${parent.kind} to allow more.`)
  }
  const counts = new Map<string, number>()
  for (const r of self.state.records.values()) counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1)
  const nextId = (kind: string) => {
    const n = (counts.get(kind) ?? 0) + 1
    counts.set(kind, n)
    return `${PREFIX[kind as typeof KINDS[number]]}-${n}`
  }
  const children: (ReturnType<Board["prepareFile"]> & { id: string })[] = []
  const indexed = <T>(index: number, validate: () => T): T => {
    try {
      return validate()
    } catch (e) {
      if (e instanceof BoardError) throw new BoardError(e.code, `links[${index}]: ${e.message}`, e.next)
      throw e
    }
  }
  const preparedLinks = inputs.map((item, index) => indexed(index, () => {
    if (!isObject(item) || !Object.hasOwn(item, "type") || Object.hasOwn(item, "target") === Object.hasOwn(item, "new")) throw invalidLink()
    const type = linkType(item.type)
    if (!("new" in item)) {
      if (item.target == null) throw invalidLink()
      return { link: { type, target: String(item.target).trim() }, created: false }
    }
    const child = item.new
    if ((type !== "depends_on" && type !== "related_to") || !isObject(child) || typeof child.title !== "string" || !child.title.trim()
      || (child.kind !== undefined && typeof child.kind !== "string")
      || (child.criterion != null && typeof child.criterion !== "string")) throw invalidLink()
    const prepared = op.prepareFile(self, { kind: child.kind ?? parent.kind, title: child.title, body: child.criterion ?? child.title }, actorRole)
    const target = nextId(prepared.kind)
    children.push({ ...prepared, id: target })
    return { link: { type, target }, created: true }
  }))
  const id = nextId(parent.kind)
  for (const [index, { link, created }] of preparedLinks.entries()) {
    if (created) continue
    indexed(index, () => {
      op.checkLinkTarget(self, id, link)
      if (parent.links.some((other) => sameLink(other, link))) throw duplicateLink(id, link)
      op.assertHierarchy(self, id, link, parent.links, parent.kind, parent.cites, false)
      parent.links.push(link)
    })
  }
  const links = preparedLinks.map(({ link }) => link)
  op.sweep(self)
  const by: { role: string } | undefined = actorRole ? { role: actorRole } : undefined
  for (const child of children) {
    op.commit(self, "filed", { ...child, ...(by ? { by } : {}) })
    op.stampDomainTag(self, op.rec(self, child.id), actorRole, input.domain)
  }
  op.commit(self, "filed", { ...parent, id, links, ...(by || (metadata && "signal" in metadata) ? { by } : {}), ...metadata })
  op.stampDomainTag(self, op.rec(self, id), actorRole, input.domain)
  return op.rec(self, id)
}
  op.stampDomainTag = function fn_stampDomainTag(self: Open, record: BoardRecord, actorRole: string | undefined, domain: string | undefined): void{
  if (record.kind !== "decision") return
  const label = actorRole && actorRole !== "owner"
    ? Object.values(self.config.domains).filter((item) => item.roles && Object.hasOwn(item.roles, actorRole)).map((item) => canonicalDomain(item.name)).sort()[0]
    : domain ? canonicalDomain(domain) : undefined
  if (!label || record.tags.includes(label)) return
  try { op.tag(self, record.id, { add: [label] }, "owner") } catch { /* an unusable domain id leaves the decision untagged */ }
}
  op.projectDir = function fn_projectDir(self: Open): string{
  const board = dirname(dirname(self.log.path))
  return basename(board) === ".board" ? dirname(board) : dirname(dirname(self.log.path))
}
  op.publishDecision = function fn_publishDecision(self: Open, record: BoardRecord): void{
  if (record.kind !== "decision" || (record.status !== "approved" && record.status !== "done")) return
  try {
    const names = Object.values(self.config.domains).map((item) => canonicalDomain(item.name))
    const result = publishDecision(op.projectDir(self), record, domainTag(record.tags, names), self.now(), self.config.decisions.commit)
    if (result.ok) op.note(self, "decision_recorded", { id: record.id, path: result.path, ...(result.commit ? { commit: result.commit } : {}) })
    else op.note(self, "decision_file_failed", { id: record.id, reason: result.reason, ...(result.path ? { path: result.path } : {}) })
  } catch (error) {
    try { op.note(self, "decision_file_failed", { id: record.id, reason: error instanceof Error ? error.message : String(error) }) } catch { /* the approval already stands */ }
  }
}
  op.checkLinkTarget = function fn_checkLinkTarget(self: Open, id: string, link: Link): BoardRecord{
  if (link.target === id) throw new BoardError("link_self", `${id} cannot link to itself.`, "Choose a different target.")
  const target = self.state.records.get(link.target)
  if (!target) throw new BoardError("link_target_missing", `No link target ${link.target}.`, "Use board_list to find an existing target.")
  return target
}
  op.changeLink = function fn_changeLink(self: Open, id: string, input: { type: string; target: string }, actorRole: string | undefined, remove: boolean, replace = false): BoardRecord{
  const r = op.rec(self, id)
  if (r.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before changing links.")
  if (!isObject(input) || !Object.hasOwn(input, "type") || input.target == null || Object.hasOwn(input, "new")) throw invalidLink()
  const link = { type: linkType(input.type), target: String(input.target).trim() }
  if (!remove) op.checkLinkTarget(self, id, link)
  if (actorRole !== undefined && actorRole !== "owner" && !self.config.roles[actorRole]?.writes.includes(r.kind)) {
    const writers = Object.entries(self.config.roles).filter(([, role]) => role.writes.includes(r.kind)).map(([name]) => name)
    const next = writers.length ? `Ask the owner or a role that writes ${r.kind}: ${writers.join(", ")}.` : `Only the owner can change links from ${r.kind} records.`
    throw new BoardError("link_not_permitted", `Role ${actorRole} may not change links from ${id} (${r.kind}).`, next)
  }
  const present = r.links.some((other) => sameLink(other, link))
  if (remove) {
    if (!present) throw new BoardError("link_not_found", `${id} has no ${link.type} link to ${link.target}.`, "Use board_get to find the stored outgoing link.")
    op.commit(self, "unlinked", { id, link, links: r.links.filter((other) => !sameLink(other, link)) })
  } else {
    if (present || (link.type === "related_to" && published(r) && op.hasReverse(self, id, link)))
      throw duplicateLink(id, link)
    op.assertHierarchy(self, id, link, r.links, r.kind, r.cites, replace)
    if (replace && link.type === "part_of") {
      for (const old of [...r.links]) {
        if (old.type !== "part_of") continue
        op.commit(self, "unlinked", { id, link: old, links: r.links.filter((other) => !sameLink(other, old)) })
      }
    }
    op.commit(self, "linked", { id, link, links: [...r.links, link] })
  }
  return r
}
  op.link = function fn_link(self: Open, id: string, link: { type: string; target: string }, actorRole?: string, opts?: { replace?: boolean }): BoardRecord{
  return op.changeLink(self, id, link, actorRole, false, opts?.replace === true)
}
  op.unlink = function fn_unlink(self: Open, id: string, link: { type: string; target: string }, actorRole?: string): BoardRecord{
  return op.changeLink(self, id, link, actorRole, true)
}
  op.assertHierarchy = function fn_assertHierarchy(self: Open, id: string, link: Link, links: Link[], kind: string, cites: string[], replace: boolean): void{
  if (link.type === "part_of") {
    const parents = links.filter((other) => other.type === "part_of" && other.target !== link.target)
    if (parents.length && !replace)
      throw new BoardError("parent_exists", `${id} already has a parent ${parents[0]!.target}.`, "Unlink that parent first, or pass replace to change it.")
    if (reaches([link.target], id, (targetId) => self.state.records.get(targetId), "part_of"))
      throw new BoardError("hierarchy_cycle", `Linking ${id} under ${link.target} would make a cycle.`, "Choose a different parent, or remove a part_of link in the cycle.")
  }
  if (link.type === "depends_on" && reaches([link.target], id, (targetId) => self.state.records.get(targetId), "depends_on"))
    throw new BoardError("dependency_cycle", `${link.target} already depends on ${id}.`, "Choose a different dependency or remove a link in the cycle.")
  const base = replace && link.type === "part_of" ? links.filter((other) => other.type !== "part_of") : links
  const next = link.type === "part_of" ? [...base, link] : base
  const get = (targetId: string) => targetId === id ? { id, kind, links: next, cites } : self.state.records.get(targetId)
  const conflict = (left: string, right: string) => left !== right && sharesHierarchy(left, right, get)
  if (link.type === "depends_on" && conflict(id, link.target))
    throw new BoardError("hierarchy_block_conflict", `${id} cannot depend on ${link.target} because one is under the other.`, "Remove the parent link, or choose a record outside that hierarchy.")
  if (link.type !== "part_of") return
  if (next.some((other) => other.type === "depends_on" && conflict(id, other.target)))
    throw new BoardError("hierarchy_block_conflict", `${id} cannot sit under ${link.target} while a dependency stays inside that hierarchy.`, "Remove the dependency, or choose a parent outside it.")
  for (const other of self.state.records.values()) {
    if (other.id === id) continue
    if (other.links.some((item) => item.type === "depends_on" && item.target === id) && conflict(other.id, id))
      throw new BoardError("hierarchy_block_conflict", `${other.id} depends on ${id}, and that link would sit inside the hierarchy.`, "Remove the dependency, or choose a parent outside it.")
  }
}
  op.hasReverse = function fn_hasReverse(self: Open, id: string, link: Link): boolean{
  return self.state.records.get(link.target)?.links.some((other) => other.type === "related_to" && other.target === id) ?? false
}
  op.checkPublication = function fn_checkPublication(self: Open, r: BoardRecord, status?: string): void{
  if (status !== "approved" && status !== "done") return
  for (const link of r.links) {
    if (link.type === "related_to" && published(self.state.records.get(link.target)) && op.hasReverse(self, r.id, link))
      op.commit(self, "unlinked", { id: r.id, link, links: op.rec(self, r.id).links.filter((other) => !sameLink(other, link)) })
  }
}
  op.linksOf = function fn_linksOf(self: Open, id: string): { type: Link["type"] | "blocks" | "duplicated_by"; target: string; direction: "out" | "in"; title?: string; status?: string }[]{
  const result = op.rec(self, id).links.map(({ type, target }) => {
    const other = self.state.records.get(target)
    return { type: type as Link["type"] | "blocks" | "duplicated_by", target, direction: "out" as "out" | "in", title: other?.title, status: other?.status }
  })
  for (const other of self.state.records.values()) {
    for (const link of other.links) {
      if (link.target === id) {
        const type = link.type === "depends_on" ? "blocks" : link.type === "duplicates" ? "duplicated_by" : link.type
        result.push({ type, target: other.id, direction: "in", title: other.title, status: other.status })
      }
    }
  }
  return result
}
  op.blockedBy = function fn_blockedBy(self: Open, id: string): string[]{
  return dependencies(op.rec(self, id)).filter((target) => !published(self.state.records.get(target)))
}
  op.tag = function fn_tag(self: Open, id: string, change: { add?: string[]; remove?: string[] }, by?: string): BoardRecord{
  if (by !== "owner") throw new BoardError("owner_only", "Only the owner can change tags.", "Use board_request_approval or ask the owner.")
  const r = op.rec(self, id)
  if (r.archivedAt) throw new BoardError("card_archived", `${id} is archived.`, "Restore it before changing tags.")
  const tags = new Set(r.tags)
  for (const label of change.remove ?? []) tags.delete(normalizeTag(label))
  for (const label of change.add ?? []) tags.add(normalizeTag(label))
  if (tags.size > 12) throw new BoardError("too_many_tags", `${id} can have at most 12 tags.`, "Remove tags or add fewer labels.")
  op.commit(self, "tagged", { id, tags: [...tags].sort() })
  return r
}
  op.guardRefusal = function fn_guardRefusal(self: Open, record: BoardRecord, entry: FlowEntry, at: "claim" | "submit", check?: string, evidence?: unknown, role?: string): Refusal | null{
  return guardAt(at, record, entry, {
    get: (id) => self.state.records.get(id), all: () => self.state.records.values(), check, evidence, now: self.now(), role,
    filedBy: (id) => op.history(self, id).entries.find((entry) => entry.event === "filed")?.by?.role,
  })
}
  op.claimable = function *fn_claimable(self: Open, roleName: string): IterableIterator<BoardRecord>{
  for (const r of [...self.state.records.values()].sort((a, b) => a.seq - b.seq)) {
    const e = op.entry(self, r)
    if (r.run.phase !== "queued" || !e || roleOfEntry(e) !== roleName) continue
    if (r.archivedAt || r.repeat) continue
    if (r.links.some((link) => link.type === "duplicates")) continue
    if (hasOpenQuestion(self.log.events, r.id)) continue
    if ((r.kind === "task" && op.blockedBy(self, r.id).length) || op.guardRefusal(self, r, e, "claim")) continue
    yield r
  }
}
  op.eligible = function fn_eligible(self: Open, roleName: string, opts?: { readonly?: boolean }): BoardRecord[]{
  if (!opts?.readonly) op.sweep(self)
  return [...op.claimable(self, roleName)]
}

/** The next eligible record for a role, in filing order. */
  op.claim = function fn_claim(self: Open, roleName: string, who: Actor, prefer?: string): { record: BoardRecord; verifies: boolean; resumed_from?: { session: string; steps: number; summary?: string }; handoff?: { id: string; session: string; role: string; text: string; at: string } } | { none: true }{
  op.sweep(self)
  if (isQuestionSession(self.log.events, who.session))
    throw new BoardError("question_session", "A question-routing session cannot claim cards.", "Answer with board_answer or escalate with board_escalate, then stop.")
  op.touch(self, who.session)
  op.role(self, roleName)
  if (self.state.sessions.has(who.session))
    throw new BoardError("already_leased", `Session already holds ${self.state.sessions.get(who.session)}.`, "Submit, verify or release it first.")
  const triggers = self.config.runner.triggers.length && op.runnerOpen(self, who.session) ? self.config.runner.triggers : []
  const waiting = claimOrder(self, roleName, triggers, { readonly: true })
  const wanted = who.card ?? prefer
  const r = who.card && prefer && prefer !== who.card
    ? undefined
    : wanted ? waiting.find((record) => record.id === wanted) : waiting[0]
  if (!r) return { none: true }
  const lease: Lease = {
    session: who.session, role: roleName, agent: who.agent, model: who.model, family: familyOf(who.model, self.config.families),
    expiresAt: new Date(self.now().getTime() + self.config.leaseMinutes * 60_000).toISOString(),
  }
  const saved = self.state.runner.resume[r.id]
  const note = saved && (typeof saved.summary === "string" ? { ...saved, summary: sanitizeProviderText(saved.summary, 500) } : saved)
  const step = op.entry(self, r)
  op.commit(self, "claimed", { id: r.id, lease, ...(step && "step" in step ? { step: step.step } : {}), ...(note ? { resumed_from: note } : {}) })
  const handoff = op.latestHandoff(self, r.id)
  return { record: op.rec(self, r.id), verifies: op.isVerifyStage(self, r), ...(note ? { resumed_from: note } : {}), ...(handoff ? { handoff } : {}) }
}
  op.latestHandoff = function fn_latestHandoff(self: Open, id: string): { id: string; session: string; role: string; text: string; at: string } | undefined{
  let found: { id: string; session: string; role: string; text: string; at: string } | undefined
  for (const event of self.events) {
    if (event.type !== "handoff" || event.data.id !== id || typeof event.data.text !== "string") continue
    found = {
      id, session: String(event.data.session ?? ""), role: String(event.data.role ?? ""),
      text: event.data.text, at: typeof event.data.at === "string" ? event.data.at : event.ts,
    }
  }
  return found
}
  op.handoffText = function fn_handoffText(self: Open, value: unknown): string | undefined{
  if (value === undefined) return
  if (typeof value !== "string") throw new BoardError("invalid_handoff", "handoff must be text.", "Pass markdown text.")
  if (value.length > limits.HANDOFF_MAX)
    throw new BoardError("too_large", `A handoff is at most ${limits.HANDOFF_MAX} characters.`, `Shorten the handoff to ${limits.HANDOFF_MAX} characters or fewer.`)
  return value
}
  op.recordHandoff = function fn_recordHandoff(self: Open, session: string, id: string, text: string, role: string): void{
  const kept = op.handoffText(self, text)
  if (!kept) return
  op.rec(self, id)
  op.commit(self, "handoff", { id, session, role, text: kept, at: self.now().toISOString() })
}
  op.repoPaths = function fn_repoPaths(self: Open, value: unknown): string[] | undefined{
  if (value === undefined) return
  if (!Array.isArray(value) || value.length > 40)
    throw new BoardError("schema_invalid", "files_changed must be a list of at most 40 repo-relative paths.", "Pass paths like src/index.js.")
  return value.map((item, index) => {
    const bad = typeof item !== "string" || !item || item.length > 240 || item.startsWith("/") || item.includes("\\") || item.split("/").some((part) => part === "" || part === "..")
    if (bad) throw new BoardError("schema_invalid", `files_changed[${index}] must be a repo-relative path.`, "Use a path inside the repository, such as src/index.js.")
    return item
  })
}
}
