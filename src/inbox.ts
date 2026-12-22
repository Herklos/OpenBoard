import { createHash, randomBytes } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync, watch, type FSWatcher } from "node:fs"
import { userInfo } from "node:os"
import { dirname, join, resolve } from "node:path"
import { applyBranchAction, isChatText } from "./actions.ts"
import { cardVersion, conflictSentence } from "./card-version.ts"
import { ensureChatSettled, primaryErrorDetail, settleExistingChat, type Primary } from "./primary.ts"
import { canonical } from "./events.ts"
import { processAlive, processStart, readLock, writerOwns } from "./lock.ts"
import type { Runner } from "./runner.ts"
import { Board, BoardError, stepLabel, type BoardRecord } from "./store.ts"
import { bareTaskWarning } from "./guards.ts"
import { deleteAgentNote } from "./context.ts"
import { approveSuggestion, dismissSuggestion } from "./context-suggestions.ts"
import { applyContextAction, guardContextDeposit } from "./context/inbox.ts"
import { applyRuleChange } from "./rules.ts"
import { applyArchiveAction } from "./archive/items.ts"; import { applySuggestionItem } from "./suggestions/actions.ts"
import { applyDeleteView, applySaveView } from "./saved-views.ts"
import { boardLayout, dismissSetup } from "./setup.ts"
import { refusedItems } from "./inbox/refused.ts"
import { clip } from "./text.ts"
import { resolveRelation, specCite } from "./relations.ts"
import { applyAttach, applyOwnedAttachment, stageAttachments } from "./attachments/apply.ts"
import { applyRoutingAction, overruleTarget, recoverOverruleSendBack } from "./routing/inbox.ts"
import { assertResumeModel, resumeRole } from "./fallback/resume.ts"

export const MAX_ITEM_BYTES = 64 * 1024
const KEEP = 200
const ACTIONS = new Set(["file", "signal", "approve", "reject", "requeue", "cancel", "archive_card", "unarchive_card", "delete_card", "start", "runner_stop", "runner_resume", "chat", "setup_dismiss", "context_save", "context_edit", "context_generate", "context_draft_discard", "context_suggestion_approve", "context_suggestion_dismiss", "note_delete", "rule_change", "link", "unlink", "repeat", "save_view", "delete_view", "attach", "detach", "undone", "suggestion.approve", "suggestion.refuse", "suggestion.note", "suggestion.cancel_revision", "suggestion.restore", "scan.start", "scan.cancel", "answer", "overrule", "settled_ack"])
const KEYS = new Set(["version", "id", "created_at", "by", "action", "args", "seen", "via", "proposalId", "click", "baseVersion"])
const HEX = /^[0-9a-f]{16}$/
const NAME = /^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{16}\.json$/

export type InboxError = { code: string; message: string; next?: string }
export type InboxItem = {
  version: 1
  id: string
  created_at: string
  by: { user: string }
  action: string
  args: Record<string, unknown>
  seen?: { phase: string; step: string; pendingHash: string }
  via?: "web"
  proposalId?: string
  click?: string
  baseVersion?: number
  result?: unknown
  error?: InboxError
}

export type InboxSummary = { waiting: number; lastApplied?: string; rejected: { name: string; message: string }[] }

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)

export function pendingHash(record: BoardRecord): string {
  const step = stepLabel(record.flow[record.run.pos]) ?? ""
  return createHash("sha256").update(canonical({
    phase: record.run.phase,
    step,
    summary: record.run.pending?.summary ?? "",
    reason: record.run.pending?.reason,
    // Everything `openboard approve` shows is covered: a change to any of it makes the approval stale.
    title: record.title,
    last_summary: record.run.last?.summary ?? "",
    evidence: record.run.last?.evidence ?? "",
  })).digest("hex")
}

export function decisionSeen(record: BoardRecord): NonNullable<InboxItem["seen"]> {
  return { phase: record.run.phase, step: stepLabel(record.flow[record.run.pos]) ?? "", pendingHash: pendingHash(record) }
}

export function groupHash(members: { id: string; seen: InboxItem["seen"] | null }[]): string {
  return createHash("sha256").update(canonical(members.map(({ id, seen }) => [id, seen?.pendingHash]))).digest("hex")
}

export function choiceOf(record: BoardRecord, optionId: string, note?: string) {
  const option = record.run.pending?.reason?.options?.find(({ id }) => id === optionId)
  if (!option) throw new BoardError("unknown_option", `No option ${optionId} for ${record.id}.`)
  if (option.needs_note && !note?.trim()) throw new BoardError("note_required", `Provide a note for ${option.label}.`)
  if (optionId === "approve" || optionId === "requeue") return { action: optionId, note }
  if (optionId === "reject") return { action: optionId, note: note?.trim() ? note : option.label }
  return { action: "approve" as const, note: `chose ${option.label}${note ? `: ${note}` : ""}` }
}

export function checkChoice(record: BoardRecord, action: string, note?: string) {
  if (!record.run.pending || !["held", "awaiting_approval"].includes(record.run.phase))
    throw new BoardError("stale_approval", `${record.id} changed after it was shown.`)
  if (action === "requeue" && record.run.pending.gate)
    throw new BoardError("not_requeueable", `${record.id} cannot be requeued.`)
  const max = action === "requeue" ? Board.NOTE_MAX : Board.DECISION_NOTE_MAX
  checkText(note, "note", max)
}

function checkDecisionSeen(record: BoardRecord, seen: InboxItem["seen"]) {
  const current = decisionSeen(record)
  if (!seen || seen.phase !== current.phase || seen.step !== current.step || seen.pendingHash !== current.pendingHash)
    throw new BoardError("stale_approval", `${record.id} changed after it was shown.`, "Run the command again and read the new summary.")
}

export function inboxDir(boardDir: string): string {
  return join(boardDir, "inbox")
}

export function serverLikely(boardDir: string, gesture?: "answer"): boolean {
  const lock = readLock(join(boardDir, "log"))
  if (lock && (gesture !== "answer" || writerOwns(boardDir, lock))) return true
  const path = join(boardDir, "state", "reader.json")
  try { lstatSync(path) } catch { return false }
  if (gesture !== "answer") return true
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(path, "utf8")) } catch { return false }
  if (!isObject(parsed)) return false
  const pid = parsed.pid, start = typeof parsed.start === "string" ? parsed.start : "", observed = typeof pid === "number" ? processStart(pid) : undefined
  if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0) return processAlive(pid) && (!start || observed === undefined || observed === start)
  return false
}

export function appliedItemIds(board: Board): Set<string> {
  const ids = new Set<string>()
  for (const event of board.events) {
    const item = event.data.item
    if (typeof item === "string" && HEX.test(item)) ids.add(item)
  }
  return ids
}

export function deposit(boardDir: string, action: string, args: Record<string, unknown>, seen?: InboxItem["seen"], now = new Date(), via?: "web", proposalId?: string, meta?: { click?: string; baseVersion?: number }): { name: string; item: InboxItem } {
  const dir = inboxDir(boardDir)
  mkdirSync(dir, { recursive: true })
  if (action === "context_generate") guardContextDeposit(boardDir, action, args, waitingItems(boardDir).map(({ item }) => item))
  const id = randomBytes(8).toString("hex")
  const created_at = now.toISOString()
  const stamp = created_at.replace(/[-:]/g, "").replace(".", "").replace("Z", "Z")
  const compact = `${stamp.slice(0, 15)}${stamp.slice(15)}`
  const name = `${compact}-${id}.json`
  const item: InboxItem = {
    version: 1, id, created_at, by: { user: userInfo().username }, action, args, ...(seen ? { seen } : {}), ...(via ? { via } : {}), ...(proposalId ? { proposalId } : {}), ...(meta?.click ? { click: meta.click } : {}), ...(meta?.baseVersion !== undefined ? { baseVersion: meta.baseVersion } : {}),
  }
  const file = join(dir, name)
  const tmp = join(dir, `.${name}.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(item) + "\n", { flag: "wx", ...(action === "chat" ? { mode: 0o600 } : {}) })
  renameSync(tmp, file)
  return { name, item }
}

export function summaryOf(boardDir: string, board?: Board): InboxSummary {
  const dir = inboxDir(boardDir)
  let waiting = 0
  const rejected: InboxSummary["rejected"] = []
  try {
    for (const name of readdirSync(dir)) {
      if (!NAME.test(name)) continue
      const path = join(dir, name)
      let st
      try { st = lstatSync(path) } catch { continue }
      if (!st.isFile() || st.isSymbolicLink()) continue
      waiting++
    }
  } catch { /* no inbox yet */ }
  try {
    for (const name of readdirSync(join(dir, "rejected"))) {
      if (!name.endsWith(".json")) continue
      let message = name
      try {
        const parsed = JSON.parse(readFileSync(join(dir, "rejected", name), "utf8"))
        if (isObject(parsed.error) && typeof parsed.error.message === "string") message = parsed.error.message
      } catch { /* keep the name */ }
      rejected.push({ name, message })
    }
  } catch { /* none */ }
  let lastApplied: string | undefined
  if (board) {
    for (let i = board.events.length - 1; i >= 0; i--) {
      const event = board.events[i]!
      if (event.type === "inbox_applied") { lastApplied = event.ts; break }
    }
  }
  return { waiting, ...(lastApplied ? { lastApplied } : {}), rejected }
}

function refusal(error: unknown): InboxError {
  if (error instanceof BoardError) return { code: error.code, message: error.message, ...(error.next ? { next: error.next } : {}) }
  const message = error instanceof Error ? error.message : "rejected"
  return { code: "rejected", message }
}

function invalid(code: string, message: string, next: string): never {
  throw new BoardError(code, message, next)
}

function checkText(value: unknown, label: string, max?: number): string | undefined {
  if (value === undefined) return
  if (typeof value !== "string") throw invalid("schema_invalid", `${label} must be a string.`, "Pass text.")
  if (/\p{Cc}/u.test(value)) throw invalid("schema_invalid", `${label} must not contain a control character.`, "Remove the control character and send it again.")
  if (max !== undefined && value.length > max) throw invalid("too_large", `${label} is at most ${max} characters.`, "Shorten it.")
  return value
}

/** Body may keep newlines and tabs; other C0/C1 controls are rejected. CRLF becomes LF. */
export function checkBody(value: unknown, label = "body", max?: number): string | undefined {
  if (value === undefined) return
  if (typeof value !== "string") throw invalid("schema_invalid", `${label} must be a string.`, "Pass text.")
  const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(normalized))
    throw invalid("schema_invalid", `${label} must not contain a control character.`, "Remove the control character and send it again.")
  if (max !== undefined && normalized.length > max) throw invalid("too_large", `${label} is at most ${max} characters.`, "Shorten it.")
  return normalized
}

export function inboxSummary(board: Board): InboxSummary {
  return summaryOf(dirname(dirname(board.logPath)), board)
}

export function parseItem(raw: string, size: number): InboxItem {
  if (size > MAX_ITEM_BYTES) invalid("too_large", "An inbox item is at most 64 KiB.", "Split the request.")
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { invalid("invalid_json", "The inbox item is not JSON.", "Write a version 1 object.") }
  if (!isObject(parsed)) invalid("schema_invalid", "The inbox item must be an object.", "Write a version 1 object.")
  for (const key of Object.keys(parsed)) {
    if (!KEYS.has(key)) invalid("schema_invalid", `Unexpected field ${key}.`, "Use version, id, created_at, by, action, args, seen, via, proposalId, click and baseVersion.")
  }
  if (parsed.version !== 1) invalid("unknown_version", `Unknown inbox version ${String(parsed.version)}.`, "Use version 1.")
  if (typeof parsed.id !== "string" || !HEX.test(parsed.id)) invalid("invalid_id", "The item id must be 16 hex characters.", "Let the CLI choose the id.")
  if (typeof parsed.created_at !== "string" || Number.isNaN(Date.parse(parsed.created_at)))
    invalid("schema_invalid", "created_at must be a time.", "Use an ISO time.")
  if (!isObject(parsed.by) || typeof parsed.by.user !== "string" || Object.keys(parsed.by).some((key) => key !== "user"))
    invalid("schema_invalid", "by must be { user }.", "Use the OS user name.")
  if (typeof parsed.action !== "string" || !ACTIONS.has(parsed.action))
    invalid("unknown_action", `Unknown action ${String(parsed.action)}.`, `Use ${[...ACTIONS].join(", ")}.`)
  if (!isObject(parsed.args)) invalid("schema_invalid", "args must be an object.", "Pass an args object.")
  let seen: InboxItem["seen"]
  if (parsed.seen !== undefined) {
    if (!isObject(parsed.seen) || typeof parsed.seen.phase !== "string" || typeof parsed.seen.step !== "string" || typeof parsed.seen.pendingHash !== "string")
      invalid("schema_invalid", "seen must be { phase, step, pendingHash }.", "Approve from the CLI so it records what you saw.")
    seen = { phase: parsed.seen.phase, step: parsed.seen.step, pendingHash: parsed.seen.pendingHash }
  }
  let via: "web" | undefined
  if (parsed.via !== undefined) {
    if (parsed.via !== "web") invalid("schema_invalid", "via must be web.", "Omit via, or set it to web.")
    via = "web"
  }
  const proposalId = parsed.proposalId
  if (proposalId !== undefined && (typeof proposalId !== "string" || !HEX.test(proposalId) || via !== "web" || parsed.action === "chat" || parsed.action === "answer"))
    invalid("schema_invalid", "Invalid proposal id.", "Confirm the proposal from the web API.")
  let click: string | undefined
  if (parsed.click !== undefined) {
    if (typeof parsed.click !== "string" || parsed.click.length < 8 || parsed.click.length > 64 || /\p{Cc}/u.test(parsed.click))
      invalid("schema_invalid", "click must be 8–64 characters.", "Send the click id from the page.")
    click = parsed.click
  }
  let baseVersion: number | undefined
  if (parsed.baseVersion !== undefined) {
    if (typeof parsed.baseVersion !== "number" || !Number.isSafeInteger(parsed.baseVersion) || parsed.baseVersion < 0)
      invalid("schema_invalid", "baseVersion must be a non-negative integer.", "Send the card version from the record view.")
    baseVersion = parsed.baseVersion
  }
  if (parsed.action === "chat" && (Object.keys(parsed.args).length !== 1 || !isChatText(parsed.args.text)))
    invalid("schema_invalid", "Invalid chat message.", "Send text of 1–2000 characters.")
  return {
    version: 1, id: parsed.id, created_at: parsed.created_at, by: { user: parsed.by.user },
    action: parsed.action, args: parsed.args, ...(seen ? { seen } : {}), ...(via ? { via } : {}), ...(typeof proposalId === "string" ? { proposalId } : {}), ...(click ? { click } : {}), ...(baseVersion !== undefined ? { baseVersion } : {}),
  }
}

const OWNER: { role: "owner" } = { role: "owner" }

export function isSignalSignature(value: unknown): value is string {
  return typeof value === "string" && /^[^\p{Cc}\p{Zl}\p{Zp}]{1,200}$/u.test(value)
}

function applySignal(board: Board, args: Record<string, unknown>) {
  const { source, signature } = args
  const title = checkText(args.title, "title")
  const body = checkBody(args.body)
  if (typeof source !== "string" || !source) invalid("schema_invalid", "A source is required.", "Pass --source.")
  if (!isSignalSignature(signature)) invalid("schema_invalid", "Signature must be 1–200 characters without line breaks or control characters.", "Pass --signature.")
  if (!title?.trim()) invalid("schema_invalid", "A title is required.", "Pass --title.")
  if (!board.config.runner.signals?.sources?.includes(source))
    invalid("signal_source_not_enabled", `Signal source ${JSON.stringify(source)} is not enabled.`, "Add the source to runner.signals.sources in .board/config.yaml.")
  return board.fileSignal({ source, signature, title, body })
}

function applyFile(board: Board, args: Record<string, unknown>): { id: string; phase: string; step: string; kind: string; title: string; warning?: string } {
  const boardDir = dirname(dirname(board.logPath))
  const staged = stageAttachments(boardDir, args.attachments)
  const title = checkText(args.title, "title")
  const body = checkBody(args.body, "body")
  if (!title || !title.trim()) invalid("schema_invalid", "A title is required.", "Pass --title.")
  if (typeof args.kind !== "string") invalid("schema_invalid", "kind is required.", "Pass --kind.")
  const record = board.file({
    kind: args.kind,
    title,
    body,
    fields: args.fields as Record<string, unknown> | undefined,
    refs: args.refs as string[] | undefined,
    ...specCite(args.kind, args.cites, args.links, (id) => board.get(id).kind),
    workflow: typeof args.workflow === "string" ? args.workflow : undefined,
    domain: typeof args.domain === "string" ? args.domain : undefined,
    ...(args.repeat !== undefined ? { repeat: args.repeat } : {}),
  }, "owner")
  const tags = Array.isArray(args.tags) ? args.tags.filter((tag): tag is string => typeof tag === "string") : []
  if (tags.length) board.tag(record.id, { add: tags }, "owner")
  if (staged) applyAttach(board, boardDir, record.id, staged)
  const warning = bareTaskWarning(record)
  return { ...decisionState(record), kind: record.kind, title: record.title, ...(warning ? { warning } : {}) }
}

function storedRelation(relation: string, source: string, target: string) {
  try { return resolveRelation(relation, source, target) } catch (e) {
    const error = e as { code?: string; message?: string; next?: string }
    throw new BoardError(error.code ?? "invalid_link_type", error.message ?? "Unknown relation.", error.next)
  }
}

function applyLink(board: Board, args: Record<string, unknown>, remove: boolean) {
  const id = args.id
  const target = args.target
  const relation = typeof args.relation === "string" ? args.relation : typeof args.type === "string" ? args.type : ""
  if (typeof id !== "string" || !id || typeof target !== "string" || !target || !relation)
    invalid("schema_invalid", "link needs an id, a relation and a target.", "Pass id, relation and target.")
  if (args.replace !== undefined && typeof args.replace !== "boolean")
    invalid("schema_invalid", "replace must be true or false.", "Omit replace, or set it to true.")
  const stored = storedRelation(relation, id, target)
  if (!remove && args.close === true && stored.type !== "duplicates")
    invalid("close_requires_duplicates", "--close is only for duplicates.", "Omit --close, or link with the duplicates relation.")
  const link = { type: stored.type, target: stored.target }
  const record = remove
    ? board.unlink(stored.id, link, "owner")
    : board.link(stored.id, link, "owner", { replace: args.replace === true })
  if (!remove && args.close === true) board.cancel(id, `duplicate of ${target}`)
  return { id: record.id, type: stored.type, target: stored.target, ...(args.close === true ? { closed: id } : {}) }
}

function decisionState(record: BoardRecord): { id: string; phase: string; step: string } {
  const phase = record.run.phase
  const step = phase === "done" || record.run.pos >= record.flow.length ? "done" : (stepLabel(record.flow[record.run.pos]) ?? "")
  return { id: record.id, phase, step }
}

function appliedResult(board: Board, itemId: string): Record<string, unknown> | undefined {
  for (let i = board.events.length - 1; i >= 0; i--) {
    const event = board.events[i]!
    if (event.type === "inbox_applied" && event.data.item === itemId && isObject(event.data.result)) return event.data.result
  }
}

function applyDecision(board: Board, item: InboxItem, decision: "approve" | "reject"): { id: string; phase: string; step: string } {
  const id = item.args.id
  if (typeof id !== "string" || !id) invalid("schema_invalid", "An id is required.", "Pass the record id.")
  const note = checkText(item.args.note, "note", Board.DECISION_NOTE_MAX)
  if (decision === "reject" && (!note || !note.trim()))
    throw new BoardError("reason_required", "A reject needs a note.", "Pass --note.")
  const record = board.get(id)
  const choice = item.args.choice === true
  if (choice) checkChoice(record, decision, note)
  else if (record.run.phase !== "awaiting_approval" || !record.run.pending)
    throw new BoardError("not_awaiting_approval", `${id} is not waiting for a decision.`, "Use openboard list --needs-you.")
  const seen = item.seen
  if (!seen) invalid("schema_invalid", "approve and reject must record what was seen.", "Use openboard approve or openboard reject.")
  checkDecisionSeen(record, seen)
  return decisionState(board.decide(id, decision, note, choice))
}

export type DrainHooks = {
  runner?: Runner
  deferChat?: boolean
  primary?: Pick<Primary, "turn" | "cancel">
  resolveProposal?: (id: string, state: "Applied" | "Refused", reason?: string) => void
  afterEffect?: () => void
}
let primaryCancel: ((id: string) => boolean) | undefined

function applyRepeat(board: Board, args: Record<string, unknown>) {
  const id = args.id
  const op = args.op
  if (typeof id !== "string" || !id) invalid("schema_invalid", "An id is required.", "Pass the record id.")
  if (op !== "set" && op !== "pause" && op !== "resume" && op !== "run")
    invalid("schema_invalid", "op must be set, pause, resume or run.", "Use openboard repeat pause, resume, run or set.")
  if (op === "pause") return decisionState(board.pauseRepeat(id))
  if (op === "resume") return decisionState(board.resumeRepeat(id))
  if (op === "run") return decisionState(board.runRepeat(id))
  return decisionState(board.setRepeat(id, args.repeat))
}

function stampOf(item: InboxItem): Record<string, unknown> {
  return { via: item.via ?? "cli", item: item.id, by: item.action === "signal" ? undefined : OWNER, ...(item.proposalId ? { proposalId: item.proposalId } : {}), ...(item.click ? { click: item.click } : {}) }
}

function assertVersion(board: Board, item: InboxItem) {
  const resolved = typeof item.args.id === "string" ? item.args.id : item.action === "overrule" ? overruleTarget(board, item.args) : undefined
  if (typeof item.baseVersion !== "number" || typeof resolved !== "string") return
  try { board.get(resolved) } catch { return }
  if (cardVersion(board.events, resolved) !== item.baseVersion) throw new BoardError("card_changed", conflictSentence(board, resolved, item.action, new Date()), "Reload the card.")
}

export function applyItem(board: Board, item: InboxItem): unknown {
  const stamp = stampOf(item)
  return board.runStamped(stamp, () => {
    assertVersion(board, item)
    let result: unknown
    switch (item.action) {
      case "file":
        result = applyFile(board, item.args)
        break
      case "attach": case "detach": result = applyOwnedAttachment(board, item.action, item.args); break
      case "signal":
        result = applySignal(board, item.args)
        break
      case "approve":
        result = applyDecision(board, item, "approve")
        break
      case "reject":
        result = applyDecision(board, item, "reject")
        break
      case "requeue": {
        const id = item.args.id
        if (typeof id !== "string") throw invalid("schema_invalid", "An id is required.", "Pass the record id.")
        const note = checkText(item.args.note, "note", Board.NOTE_MAX)
        if (item.args.choice === true) {
          const record = board.get(id)
          checkChoice(record, "requeue", note)
          checkDecisionSeen(record, item.seen)
        }
        result = decisionState(board.requeue(id, note))
        break
      }
      case "link":
        result = applyLink(board, item.args, false)
        break
      case "unlink":
        result = applyLink(board, item.args, true)
        break
      case "repeat":
        result = applyRepeat(board, item.args)
        break
      case "archive_card": case "unarchive_card": case "delete_card": result = applyArchiveAction(board, item.action, item.args); break
      case "cancel": {
        const id = item.args.id
        if (typeof id !== "string" || !id) throw invalid("schema_invalid", "An id is required.", "Pass the record id.")
        const note = checkText(item.args.note, "note", Board.DECISION_NOTE_MAX)
        if (!note || !note.trim()) throw new BoardError("reason_required", "cancel needs a note.", "Pass --note.")
        result = decisionState(board.cancel(id, note))
        break
      }
      case "runner_resume": {
        const role = item.args.role
        if (typeof role !== "string" || !role) throw invalid("schema_invalid", "A role is required.", "Pass the role.")
        resumeRole(board, role, item.args.model, item.via ?? "cli", item.args.until)
        result = { resumed: role }; break
      }
      case "setup_dismiss": dismissSetup(board); result = { dismissed: true }; break
      case "context_generate":
      case "context_save":
      case "context_draft_discard":
      case "context_edit":
        result = applyContextAction(board, item, waitingItems(boardLayout(board.logPath).boardDir).map(({ item: waiting }) => waiting))
        break
      case "context_suggestion_approve": {
        const id = item.args.id
        if (typeof id !== "string" || !id) throw invalid("schema_invalid", "An id is required.", "Pass the suggestion id.")
        result = approveSuggestion(board, boardLayout(board.logPath).boardDir, id)
        break
      }
      case "context_suggestion_dismiss": {
        const id = item.args.id
        if (typeof id !== "string" || !id) throw invalid("schema_invalid", "An id is required.", "Pass the suggestion id.")
        result = dismissSuggestion(board, id)
        break
      }
      case "note_delete":
        deleteAgentNote(boardLayout(board.logPath).boardDir, String(item.args.id ?? ""))
        result = { deleted: item.args.id }
        break
      case "rule_change":
        applyRuleChange(boardLayout(board.logPath).boardDir, item.args)
        result = { id: item.args.id, status: item.args.status }
        break
      case "suggestion.approve":
      case "suggestion.refuse":
      case "suggestion.note":
      case "suggestion.cancel_revision":
      case "suggestion.restore":
      case "scan.start":
      case "scan.cancel":
        result = applySuggestionItem(board, item)
        break
      case "save_view":
        applySaveView(boardLayout(board.logPath).boardDir, item.args)
        result = { saved: item.args.name }
        break
      case "delete_view":
        applyDeleteView(boardLayout(board.logPath).boardDir, item.args)
        result = { deleted: item.args.name }
        break
      case "answer": case "overrule": case "settled_ack":
        result = applyRoutingAction(board, item.action, item.args)
        break
      default:
        result = applyBranchAction(board, item)
    }
    board.note("inbox_applied", { item: item.id, action: item.action, result })
    return result
  })
}

export async function applyItemAsync(board: Board, item: InboxItem, hooks: DrainHooks & { boardDir: string }): Promise<unknown> {
  const stamp = stampOf(item)
  assertVersion(board, item)
  const run = async () => {
    if (item.action === "chat") {
      if (!hooks.primary) throw invalid("primary_unavailable", "The primary agent is unavailable.", "Start a writer with General installed.")
      if (!isChatText(item.args.text)) throw invalid("schema_invalid", "Invalid chat message.", "Send text of 1–2000 characters.")
      await hooks.primary.turn(item.id, item.args.text)
      board.note("inbox_applied", { item: item.id, action: item.action })
      return
    }
    if (item.proposalId && item.seen && typeof item.args.id === "string" && pendingHash(board.get(item.args.id)) !== item.seen.pendingHash)
      throw new BoardError("stale_proposal", "The proposal target has changed.")
    if (item.action === "start") {
      const role = item.args.role
      if (typeof role !== "string" || !role) throw invalid("schema_invalid", "A role is required.", "Pass the role.")
      const id = typeof item.args.id === "string" ? item.args.id : undefined
      if (!hooks.runner) throw invalid("runner_unavailable", "This server has no runner yet.", "Retry when the runner is attached.")
      const started = await hooks.runner.forceStart(role, id)
      if (!started.ok) throw new BoardError(started.code, started.message, started.next)
      const result = { session: started.session, role }
      board.note("inbox_applied", { item: item.id, action: item.action, result })
      return result
    }
    if (item.action === "runner_stop") {
      mkdirSync(hooks.boardDir, { recursive: true })
      writeFileSync(join(hooks.boardDir, "runner.stop"), "")
      const result = { stopped: true }
      board.note("inbox_applied", { item: item.id, action: item.action, result })
      return result
    }
    if (item.action === "runner_resume" && item.args.role === "usage") {
      board.runnerResume("usage", item.via ?? "cli")
      const result = { resumed: "usage" }
      board.note("inbox_applied", { item: item.id, action: item.action, result })
      return result
    }
    if (item.action === "runner_resume") {
      const role = item.args.role
      if ((item.args.model !== undefined || item.args.until !== undefined) && (typeof role !== "string" || !role))
        throw invalid("schema_invalid", "A role is required when switching model.", "Pass the role.")
      if (item.args.model !== undefined) assertResumeModel(board, role as string, item.args.model)
      const named = typeof role === "string" && !!role
      const tally = board.runner.breaker
      const breakerBusy = !!tally && (!!tally.tripped || tally.starts > 0 || tally.exhausted > 0)
      const suspended = named && Object.hasOwn(board.runner.suspended, role)
      const withModel = named && item.args.model !== undefined
      const resume = () => resumeRole(board, role as string, item.args.model, item.via ?? "cli", item.args.until)
      if (withModel || suspended) resume()
      const stopPath = join(hooks.boardDir, "runner.stop")
      const cleared = existsSync(stopPath)
      if (breakerBusy) board.note("runner_breaker_reset", { role: named ? role : "" })
      if (suspended || cleared || breakerBusy || withModel) {
        if (cleared) rmSync(stopPath)
        const result = { ...(suspended || withModel ? { resumed: role } : {}), ...(cleared ? { clearedStop: true } : {}), ...(breakerBusy ? { breaker: "reset" } : {}) }
        board.note("inbox_applied", { item: item.id, action: item.action, result })
        return result
      }
      if (!named) throw invalid("schema_invalid", "A role is required.", "Pass the role.")
      resume()
      if (cleared) rmSync(stopPath)
      const result = { resumed: role }
      board.note("inbox_applied", { item: item.id, action: item.action, result })
      return result
    }
    return applyItem(board, item)
  }
  if (item.action === "start" || item.action === "runner_stop" || item.action === "runner_resume") return board.runStamped(stamp, run)
  return run()
}

function place(dir: string, name: string, body: unknown, bucket: "done" | "rejected") {
  const destDir = join(dir, bucket)
  mkdirSync(destDir, { recursive: true })
  const from = join(dir, name)
  const dest = join(destDir, name)
  const tmp = join(destDir, `.${name}.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify(body) + "\n", isObject(body) && body.action === "chat" ? { mode: 0o600 } : undefined)
  renameSync(tmp, dest)
  try { rmSync(from) } catch { /* already gone */ }
  const names = readdirSync(destDir).filter((entry) => entry.endsWith(".json")).sort()
  for (const old of names.slice(0, Math.max(0, names.length - KEEP))) {
    try { rmSync(join(destDir, old)) } catch { /* gone */ }
  }
}

const drains = new Map<string, Promise<void>>()

export function drainInbox(board: Board, boardDir: string, hooks: DrainHooks = {}): Promise<void> {
  let key = resolve(boardDir)
  try { key = realpathSync(key) } catch { /* not created yet */ }
  const previous = drains.get(key) ?? Promise.resolve()
  const run = previous.then(() => drainInboxBody(board, boardDir, hooks), () => drainInboxBody(board, boardDir, hooks))
  const tail = run.then(() => undefined, () => undefined)
  drains.set(key, tail)
  return run.finally(() => {
    if (drains.get(key) === tail) drains.delete(key)
  })
}

async function drainInboxBody(board: Board, boardDir: string, hooks: DrainHooks = {}): Promise<void> {
  const dir = inboxDir(boardDir)
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  const applied = appliedItemIds(board)
  let moved = false
  for (const name of names.filter((entry) => NAME.test(entry)).sort()) {
    const path = join(dir, name)
    let st
    try { st = lstatSync(path) } catch { continue }
    if (st.isSymbolicLink()) {
      place(dir, name, { error: { code: "symlink", message: "An inbox item must be a regular file.", next: "Do not use a symlink." } }, "rejected")
      moved = true
      continue
    }
    if (!st.isFile()) continue
    let item: InboxItem | undefined
    try {
      if (st.size > MAX_ITEM_BYTES) throw invalid("too_large", "An inbox item is at most 64 KiB.", "Split the request.")
      item = parseItem(readFileSync(path, "utf8"), st.size)
      if (item.action === "chat" && hooks.deferChat) continue
      if (applied.has(item.id)) {
        if (!recoverOverruleSendBack(board, item, stampOf(item))) continue
        const prior = appliedResult(board, item.id)
        place(dir, name, { ...item, result: prior ? { ...prior, already: true } : { already: true } }, "done")
        moved = true
        continue
      }
      const result = await applyItemAsync(board, item, { ...hooks, boardDir })
      hooks.afterEffect?.()
      place(dir, name, { ...item, result }, "done")
      moved = true
      applied.add(item.id)
      if (item.proposalId) hooks.resolveProposal?.(item.proposalId, "Applied")
    } catch (error) {
      if (item && appliedItemIds(board).has(item.id)) continue
      const chatCause = item?.action === "chat" && !(error instanceof BoardError) ? primaryErrorDetail(error) : ""
      const err = item?.action === "chat" && !(error instanceof BoardError) ? { code: "primary_failed", message: chatCause ? `The primary turn failed: ${chatCause}` : "The primary turn failed." } : refusal(error)
      if (item?.action === "chat") try { ensureChatSettled(boardDir, item.id, typeof item.args.text === "string" ? item.args.text : "", err.message) } catch {}
      const body = item ? { ...item, error: err } : { name, error: err }
      try {
        place(dir, name, body, "rejected")
        moved = true
        if (board.writable) {
          board.note("inbox_refused", {
            ...(item
              ? { item: item.id, action: item.action, ...(typeof item.args?.id === "string" ? { id: item.args.id } : {}), via: item.via ?? "cli", ...(item.action === "signal" ? {} : { by: OWNER }), ...(item.proposalId ? { proposalId: item.proposalId } : {}) }
              : { name }),
            reason: err.message,
            error: err,
          })
          if (item?.proposalId) hooks.resolveProposal?.(item.proposalId, "Refused", err.code)
        }
      } catch { /* leave it; the next pass tries again */ }
    }
  }
  if (moved && board.writable) {
    const { writeProjections } = await import("./projections.ts")
    writeProjections(boardDir, board)
  }
}

export function watchInbox(opts: {
  boardDir: string
  intervalMs?: number
  holding: () => boolean
  claim: () => Promise<void>
  board: () => Board
  runner: () => Runner | undefined
  primary?: DrainHooks["primary"]
  resolveProposal?: DrainHooks["resolveProposal"]
}): { close(): void } {
  const dir = inboxDir(opts.boardDir)
  mkdirSync(dir, { recursive: true })
  let watcher: FSWatcher | undefined
  let timer: NodeJS.Timeout | undefined
  let running = false
  let closed = false
  if (opts.primary) primaryCancel = (id) => opts.primary!.cancel(id)
  const tick = () => {
    if (closed || running) return
    running = true
    void (async () => {
      try {
        const names = readdirSync(dir).filter((name) => NAME.test(name))
        if (!names.length) return
        if (!opts.holding()) {
          try { await opts.claim() } catch { return }
          if (!opts.holding()) return
        }
        await drainInbox(opts.board(), opts.boardDir, { runner: opts.runner(), primary: opts.primary, resolveProposal: opts.resolveProposal })
      } catch { /* drain rejects a bad item */ } finally { running = false }
    })()
  }
  try { watcher = watch(dir, () => tick()) } catch { /* the platform has no watch; the timer still runs */ }
  timer = setInterval(tick, opts.intervalMs ?? 2000)
  timer.unref?.()
  tick()
  return { close() { closed = true; watcher?.close(); if (timer) clearInterval(timer); if (opts.primary) primaryCancel = undefined } }
}

export const NO_SERVER = "queued in .board/inbox/ but not applied yet: no opencode server is running here, and OpenBoard runs inside opencode as a plugin, not as a standalone daemon.\nStart opencode here (opencode --standalone or opencode serve) to apply it."

export async function waitForItem(boardDir: string, name: string, seconds: number, gesture?: "answer"): Promise<{ code: number; text: string }> {
  // --wait 0 does not block: a visible server (lock or reader.json) has the item queued; otherwise nobody will apply it.
  if (seconds <= 0) return serverLikely(boardDir, gesture) ? { code: 0, text: `queued ${name}` } : { code: 2, text: NO_SERVER }
  const dir = inboxDir(boardDir)
  const deadline = Date.now() + seconds * 1000
  let sawServer = serverLikely(boardDir, gesture)
  while (Date.now() <= deadline) {
    for (const bucket of ["done", "rejected"] as const) {
      const path = join(dir, bucket, name)
      try {
        const body = JSON.parse(readFileSync(path, "utf8"))
        if (bucket === "done") return { code: 0, text: JSON.stringify(body.result ?? body) }
        const error = isObject(body.error) ? body.error : { code: "rejected", message: "rejected" }
        return { code: 1, text: `${error.code}: ${error.message}${error.next ? ` ${error.next}` : ""}` }
      } catch { /* not yet */ }
    }
    // A lazy reader publishes reader.json only once it tries the lock. Keep polling until it does, or the wait ends.
    if (serverLikely(boardDir, gesture)) sawServer = true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!sawServer) return { code: 2, text: NO_SERVER }
  return { code: 1, text: `timed out waiting for ${name}` }
}

export function listInbox(boardDir: string): { waiting: string[]; done: string[]; rejected: string[] } {
  const dir = inboxDir(boardDir)
  const read = (sub?: string) => {
    try { return readdirSync(sub ? join(dir, sub) : dir).filter((name) => name.endsWith(".json") && !name.startsWith(".")).sort() }
    catch { return [] }
  }
  return { waiting: read(), done: read("done"), rejected: read("rejected") }
}

export function clearRejected(boardDir: string): number {
  const dir = join(inboxDir(boardDir), "rejected")
  let n = 0
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue
      rmSync(join(dir, name))
      n++
    }
  } catch { /* none */ }
  return n
}

export function cleanText(value: unknown, max = 400): string {
  const text = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value)
  const flat = text.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim()
  return flat.length > max ? `${clip(flat, max - 1)}…` : flat
}

export type OverlayItem = {
  proposalId?: string
  requestId: string
  action: string
  targetId?: string
  state: "queued" | "refused" | "done" | "unreadable"
  ageMs: number
  seenHash8?: string
  sentBack?: boolean
  error?: InboxError
  file?: string
  path?: string
  createdAt?: string
  /** Refused items only. Original args, JSON-safe, at most 4 KB. Omitted for chat. */
  proposal?: unknown
  /** Refused items only. `via` and the submitter role, or `you` when `by.user` is set and there is no role. */
  submitter?: string
  /** Refused items only. Rejection file mtime. */
  rejectedAt?: string
  /** Refused items only. Record ids found in args. Omitted for chat. */
  ids?: string[]
}

export type InboxOverlay = {
  writer: { alive: boolean; since?: string }
  items: OverlayItem[]
}

const DONE_KEEP = 20
function ageMsOf(createdAt: string | undefined, mtimeMs: number, now: Date): number {
  const parsed = createdAt ? Date.parse(createdAt) : NaN
  const start = Number.isFinite(parsed) ? parsed : mtimeMs
  return Math.max(0, now.getTime() - start)
}

function targetOf(args: Record<string, unknown> | undefined): string | undefined {
  return args && typeof args.id === "string" ? args.id : undefined
}

function readNamed(dir: string, name: string): { raw: string; size: number; mtimeMs: number } | undefined {
  const path = join(dir, name)
  try {
    const st = lstatSync(path)
    if (st.isSymbolicLink() || !st.isFile()) return undefined
    return { raw: readFileSync(path, "utf8"), size: st.size, mtimeMs: st.mtimeMs }
  } catch { return undefined }
}

/** Waiting inbox files that parse as items, plus the file name. Skips unreadable names. */
export function waitingItems(boardDir: string): { name: string; item: InboxItem }[] {
  const dir = inboxDir(boardDir)
  const out: { name: string; item: InboxItem }[] = []
  let names: string[]
  try { names = readdirSync(dir) } catch { return out }
  for (const name of names.filter((n) => NAME.test(n)).sort()) {
    const file = readNamed(dir, name)
    if (!file) continue
    try { out.push({ name, item: parseItem(file.raw, file.size) }) } catch { /* unreadable; overlay reports it */ }
  }
  return out
}

export function inboxOverlay(boardDir: string, now = new Date()): InboxOverlay {
  const dir = inboxDir(boardDir)
  const lock = readLock(join(boardDir, "log"))
  const writer = lock
    ? { alive: true as const, since: lock.start }
    : { alive: false as const }
  const items: OverlayItem[] = []

  let waitingNames: string[] = []
  try { waitingNames = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith(".")) } catch { /* none */ }
  for (const name of waitingNames.sort()) {
    const file = readNamed(dir, name)
    if (!file) {
      items.push({ requestId: "", action: "", state: "unreadable", ageMs: 0, file: name })
      continue
    }
    try {
      if (!NAME.test(name)) throw new Error("name")
      const item = parseItem(file.raw, file.size)
      items.push({
        requestId: item.id,
        ...(item.proposalId ? { proposalId: item.proposalId } : {}),
        action: item.action,
        ...(targetOf(item.args) ? { targetId: targetOf(item.args) } : {}),
        state: "queued",
        ageMs: ageMsOf(item.created_at, file.mtimeMs, now),
        ...(item.seen?.pendingHash ? { seenHash8: item.seen.pendingHash.slice(0, 8) } : {}),
      })
    } catch {
      items.push({ requestId: "", action: "", state: "unreadable", ageMs: ageMsOf(undefined, file.mtimeMs, now), file: name })
    }
  }

  items.push(...refusedItems(join(dir, "rejected"), now))

  try {
    const doneNames = readdirSync(join(dir, "done")).filter((n) => n.endsWith(".json")).sort().slice(-DONE_KEEP)
    for (const name of doneNames) {
      const file = readNamed(join(dir, "done"), name)
      if (!file) continue
      try {
        const parsed = JSON.parse(file.raw) as Record<string, unknown>
        const id = typeof parsed.id === "string" ? parsed.id : ""
        const action = typeof parsed.action === "string" ? parsed.action : ""
        const args = isObject(parsed.args) ? parsed.args : undefined
        const created = typeof parsed.created_at === "string" ? parsed.created_at : undefined
        const seen = isObject(parsed.seen) && typeof parsed.seen.pendingHash === "string" ? parsed.seen.pendingHash.slice(0, 8) : undefined
        items.push({
          requestId: id,
          ...(typeof parsed.proposalId === "string" ? { proposalId: parsed.proposalId } : {}),
          action,
          ...(targetOf(args as Record<string, unknown> | undefined) ? { targetId: targetOf(args as Record<string, unknown>) } : {}),
          state: "done",
          ageMs: ageMsOf(created, file.mtimeMs, now),
          ...(seen ? { seenHash8: seen } : {}),
          ...(isObject(parsed.result) && typeof parsed.result.sentBack === "boolean" ? { sentBack: parsed.result.sentBack } : {}),
        })
      } catch {
        items.push({ requestId: "", action: "", state: "unreadable", ageMs: ageMsOf(undefined, file.mtimeMs, now), file: name })
      }
    }
  } catch { /* none */ }

  return { writer, items }
}

const REQUEST_ID = /^[0-9a-f]{16}$/

function rejectedDir(boardDir: string): string | undefined {
  const dir = join(inboxDir(boardDir), "rejected")
  try {
    const st = lstatSync(dir)
    if (st.isSymbolicLink() || !st.isDirectory()) return
    return dir
  } catch { return }
}

function findRejected(boardDir: string, id: string): { path: string; raw: string } | undefined {
  const dir = rejectedDir(boardDir)
  if (!dir) return
  let names: string[]
  try { names = readdirSync(dir) } catch { return }
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith(".") || name.includes("/") || name.includes("\\") || name.includes("..")) continue
    const file = readNamed(dir, name)
    if (!file) continue
    try {
      const parsed = JSON.parse(file.raw) as unknown
      if (isObject(parsed) && parsed.id === id) return { path: join(dir, name), raw: file.raw }
    } catch { /* not this file */ }
  }
}

export function retryRejected(boardDir: string, id: string, now = new Date()): { status: "retried"; name: string } | { status: "bad_id" | "not_found" | "invalid" } {
  if (!REQUEST_ID.test(id)) return { status: "bad_id" }
  const found = findRejected(boardDir, id)
  if (!found) return { status: "not_found" }
  let parsed: unknown
  try { parsed = JSON.parse(found.raw) } catch { return { status: "invalid" } }
  if (!isObject(parsed)) return { status: "invalid" }
  const rest = { ...parsed }
  delete rest.error
  let item: InboxItem
  try { item = parseItem(JSON.stringify(rest), Buffer.byteLength(JSON.stringify(rest))) } catch { return { status: "invalid" } }
  const queued = deposit(boardDir, item.action, item.args, item.seen, now, item.via, item.proposalId)
  rmSync(found.path)
  return { status: "retried", name: queued.name }
}

export function dismissRejected(boardDir: string, id: string): "dismissed" | "bad_id" | "not_found" {
  if (!REQUEST_ID.test(id)) return "bad_id"
  const found = findRejected(boardDir, id)
  if (!found) return "not_found"
  rmSync(found.path)
  return "dismissed"
}

/** Removes a waiting web-deposited item. */
export function cancelInboxItem(boardDir: string, requestId: string): "cancelled" | "not_found" | "not_cancellable" | "bad_id" {
  if (!REQUEST_ID.test(requestId)) return "bad_id"
  const dir = inboxDir(boardDir)
  let names: string[]
  try { names = readdirSync(dir) } catch { names = [] }
  const abort = () => { try { primaryCancel?.(requestId) } catch {} }
  for (const name of names.filter((n) => NAME.test(n))) {
    const file = readNamed(dir, name)
    if (!file) continue
    let item: InboxItem
    try { item = parseItem(file.raw, file.size) } catch { continue }
    if (item.id !== requestId) continue
    if (item.via !== "web") return "not_cancellable"
    try {
      if (item.action === "chat") try { settleExistingChat(boardDir, item.id, "Cancelled by you.") } catch {}
      if (item.action === "chat" || item.proposalId) place(dir, name, { ...item, error: { code: "cancelled", message: item.action === "chat" ? "Cancelled by you." : "Cancelled by the owner." } }, "rejected"); else rmSync(join(dir, name))
    } catch { return "not_found" }
    abort()
    return "cancelled"
  }
  try { if (!settleExistingChat(boardDir, requestId, "Cancelled by you.")) return "not_found"; abort(); return "cancelled" } catch { return "not_found" }
}

/** Cheap signature of inbox + done + rejected for change detection. */
export function inboxSignature(boardDir: string): string {
  const dir = inboxDir(boardDir)
  const parts: string[] = []
  const scan = (sub?: string) => {
    const path = sub ? join(dir, sub) : dir
    let names: string[]
    try { names = readdirSync(path) } catch { return }
    for (const name of names.sort()) {
      try {
        const st = lstatSync(join(path, name))
        parts.push(`${sub ?? ""}/${name}:${st.size}:${st.mtimeMs}`)
      } catch { parts.push(`${sub ?? ""}/${name}:gone`) }
    }
  }
  scan()
  scan("done")
  scan("rejected")
  return parts.join("|")
}
