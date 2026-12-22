import { LIMITS, NOTE_ID, STAGES } from "./context.ts"
export { applyBranchAction } from "./action/branch.ts"
import { ruleChangeArgs } from "./rules.ts"
import { archiveActionFrom } from "./archive/items.ts"
import { suggestionActionFrom } from "./suggestions/action-parse.ts"
import { parseViewName, parseViewQuery } from "./view-query.ts"
import { canonicalDomain } from "./domain-alias.ts"
import { parseRepeat, RepeatError } from "./repeat.ts"
import { parseFiles } from "./attachments/apply.ts"
import { Board, KINDS } from "./store.ts"
import { routingActionFrom } from "./routing/inbox.ts"

export type Seen = { phase: string; step: string; pendingHash: string }
export type WebAction = { action: string; args: Record<string, unknown>; seen?: Seen }

function flatten(value: string): string {
  return value.replace(/\p{Cc}+/gu, " ").trim()
}

function bodyText(value: string): string | null {
  const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(normalized)) return null
  return normalized
}

export function actionFrom(body: unknown): WebAction | { error: string; message?: string; field?: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid" }
  const raw = body as Record<string, unknown>
  if (typeof raw.action !== "string") return { error: "invalid" }
  const text = (key: string): string | undefined | null => {
    if (raw[key] === undefined) return undefined
    if (typeof raw[key] !== "string") return null
    return flatten(raw[key] as string)
  }
  const plain = (key: string): string | undefined | null => {
    if (raw[key] === undefined) return undefined
    if (typeof raw[key] !== "string") return null
    const value = (raw[key] as string).trim()
    if (/\p{Cc}/u.test(value)) return null
    return value
  }
  const seenOf = (): Seen | undefined | null => {
    if (raw.seen === undefined) return undefined
    if (!raw.seen || typeof raw.seen !== "object" || Array.isArray(raw.seen)) return null
    const row = raw.seen as Record<string, unknown>
    if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return null
    return { phase: row.phase, step: row.step, pendingHash: row.pendingHash }
  }
  const action = raw.action
  if (action === "answer" || action === "overrule" || action === "settled_ack") return routingActionFrom(raw)
  if (action === "choose") {
    const id = plain("id")
    const option = plain("option")
    const hash = plain("hash")
    if (!id || !option || !hash) return { error: "invalid" }
    const note = text("note")
    if (note === null) return { error: "invalid" }
    const args: Record<string, unknown> = { id, option, hash }
    if (note) args.note = note
    return { action, args }
  }
  if (action === "approve" || action === "reject" || action === "requeue" || action === "cancel") {
    const id = plain("id")
    if (!id) return { error: "invalid" }
    const note = text("note")
    if (note === null) return { error: "invalid" }
    const seen = seenOf()
    if (seen === null) return { error: "invalid" }
    if ((action === "approve" || action === "reject") && !seen) return { error: "invalid" }
    if ((action === "reject" || action === "cancel") && !note) return { error: "note_required" }
    const limit = action === "requeue" ? Board.NOTE_MAX : Board.DECISION_NOTE_MAX
    if (note && note.length > limit) return { error: "too_large", message: `A ${action === "requeue" ? "requeue" : "decision"} note is at most ${limit} characters.` }
    const args: Record<string, unknown> = { id }
    if (note) args.note = note
    return { action, args, ...(seen ? { seen } : {}) }
  }
  if (action === "file") {
    const kind = raw.kind
    const title = plain("title")
    let filedBody: string | undefined | null
    if (raw.body === undefined) filedBody = undefined
    else if (typeof raw.body !== "string") filedBody = null
    else filedBody = bodyText(raw.body)
    if (!KINDS.some((known) => known === kind)) return { error: "invalid" }
    if (title === null || !title || filedBody === null) return { error: "invalid" }
    const args: Record<string, unknown> = { kind, title }
    const domain = plain("domain")
    if (domain === null || domain === "") return { error: "invalid" }
    if (domain !== undefined) args.domain = canonicalDomain(domain)
    const workflow = plain("workflow")
    if (workflow === null || workflow === "") return { error: "invalid" }
    if (workflow !== undefined) args.workflow = workflow
    if (raw.refs !== undefined) {
      if (!Array.isArray(raw.refs) || raw.refs.length > 8 || !raw.refs.every(isRecordId)) return { error: "invalid" }
      args.refs = raw.refs
    }
    if (raw.parent !== undefined) {
      if (!isRecordId(raw.parent)) return { error: "invalid" }
      args.links = [{ type: "part_of", target: raw.parent }]
    }
    if (raw.fields !== undefined) {
      if (!fileFields(raw.fields)) return { error: "invalid", field: "fields" }
      args.fields = raw.fields
    }
    if (raw.cites !== undefined) {
      if (!Array.isArray(raw.cites) || raw.cites.length > 8 || !raw.cites.every(isRecordId)) return { error: "invalid" }
      args.cites = raw.cites
    }
    if (filedBody) args.body = filedBody
    if (raw.attachments !== undefined) {
      try { args.attachments = parseFiles(raw.attachments) } catch (error) {
        return { error: "invalid", message: error instanceof Error ? error.message : "Invalid attachments." }
      }
    }
    if (raw.repeat !== undefined) {
      try { args.repeat = parseRepeat(raw.repeat) } catch (error) {
        if (error instanceof RepeatError) return { error: "invalid", message: error.message }
        return { error: "invalid" }
      }
    }
    return { action, args }
  }
  if (action === "repeat") {
    const id = plain("id")
    const op = plain("op")
    if (!id || !isRecordId(id) || (op !== "set" && op !== "pause" && op !== "resume" && op !== "run")) return { error: "invalid" }
    const args: Record<string, unknown> = { id, op }
    if (op === "set") {
      try { args.repeat = parseRepeat(raw.repeat) } catch (error) {
        if (error instanceof RepeatError) return { error: "invalid", message: error.message }
        return { error: "invalid" }
      }
    } else if (raw.repeat !== undefined) return { error: "invalid" }
    return { action, args }
  }
  if (action === "start") {
    const role = plain("role")
    const id = plain("id")
    if (!role || id === null) return { error: "invalid" }
    const args: Record<string, unknown> = { role }
    if (id) args.id = id
    return { action, args }
  }
  if (action === "runner_stop" || action === "setup_dismiss") return { action, args: {} }
  if (action === "context_generate") {
    if (raw.mode !== "fill" && raw.mode !== "update") return { error: "invalid", field: "mode" }
    return { action, args: { mode: raw.mode } }
  }
  if (action === "context_draft_discard") {
    const id = plain("id")
    if (!id || !/^dr-[0-9a-f]{8}$/.test(id)) return { error: "invalid", field: "id" }
    return { action, args: { id } }
  }
  if (action === "context_save") {
    if (typeof raw.baseVersion !== "number" || !Number.isInteger(raw.baseVersion) || raw.baseVersion < 0) return { error: "invalid", field: "baseVersion" }
    if (!raw.fields || typeof raw.fields !== "object" || Array.isArray(raw.fields)) return { error: "invalid", field: "fields" }
    const draftId = plain("draftId")
    if (draftId === null || (draftId !== undefined && !/^dr-[0-9a-f]{8}$/.test(draftId))) return { error: "invalid", field: "draftId" }
    const source = raw.fields as Record<string, unknown>
    const fields: Record<string, unknown> = {}
    let accepted = 0
    for (const key of ["pitch", "stage", "focus", "guidance"] as const) {
      if (source[key] === undefined) continue
      const row = source[key]
      if (!row || typeof row !== "object" || Array.isArray(row)) return { error: "invalid", field: key }
      const decision = (row as { decision?: unknown }).decision
      if (decision !== "accepted" && decision !== "rejected" && decision !== "edited") return { error: "invalid", field: key }
      const item: Record<string, unknown> = { decision }
      if ((row as { value?: unknown }).value !== undefined || decision === "edited" || (decision === "accepted" && !draftId)) {
        const rawValue = (row as { value?: unknown }).value
        if (typeof rawValue !== "string") return { error: "invalid", field: key }
        const parsed = key === "guidance" ? bodyText(rawValue) : flatten(rawValue)
        if (parsed === null) return { error: "invalid", field: key }
        const value = key === "guidance" ? parsed.trim() : parsed
        if (key !== "stage" && value.length > LIMITS[key]) return { error: "too_large", field: key }
        if (key === "stage" && value && !(STAGES as readonly string[]).includes(value)) return { error: "invalid", field: key }
        item.value = value
      }
      if (decision === "accepted" || decision === "edited") accepted++
      fields[key] = item
    }
    if (!accepted) return { error: "nothing_to_save", message: "Nothing was accepted." }
    return { action, args: { baseVersion: raw.baseVersion, fields, ...(draftId ? { draftId } : {}) } }
  }
  if (action === "context_edit") {
    if (typeof raw.baseVersion !== "number" || !Number.isInteger(raw.baseVersion) || raw.baseVersion < 0) return { error: "invalid", field: "baseVersion" }
    if (!raw.fields || typeof raw.fields !== "object" || Array.isArray(raw.fields)) return { error: "invalid", field: "fields" }
    const source = raw.fields as Record<string, unknown>
    const fields: Record<string, unknown> = {}
    for (const key of ["pitch", "focus", "guidance"] as const) {
      if (source[key] === undefined) continue
      if (typeof source[key] !== "string") return { error: "invalid", field: key }
      const parsed = key === "guidance" ? bodyText(source[key] as string) : flatten(source[key] as string)
      if (parsed === null) return { error: "invalid", field: key }
      const value = key === "guidance" ? parsed.trim() : parsed
      if (value.length > LIMITS[key]) return { error: "too_large", field: key }
      fields[key] = value
    }
    if (source.stage !== undefined) {
      if (typeof source.stage !== "string") return { error: "invalid", field: "stage" }
      const stage = flatten(source.stage)
      if (stage && !(STAGES as readonly string[]).includes(stage)) return { error: "invalid", field: "stage" }
      fields.stage = stage
    }
    return { action, args: { baseVersion: raw.baseVersion, fields } }
  }
  if (action === "context_suggestion_approve" || action === "context_suggestion_dismiss") {
    const id = plain("id")
    if (!id || !/^sg-[0-9a-f]{8}$/.test(id)) return { error: "invalid", field: "id" }
    return { action, args: { id } }
  }
  if (action === "note_delete") {
    const id = raw.id
    if (typeof id !== "string" || !NOTE_ID.test(id)) return { error: "invalid", field: "id" }
    return { action, args: { id } }
  }
  if (action === "rule_change") {
    const change = ruleChangeArgs(raw)
    if ("error" in change) return change
    return { action, args: change.args }
  }
  if (action === "link" || action === "unlink") {
    const id = plain("id")
    const relation = plain("relation")
    const target = plain("target")
    if (!id || !relation || !target || !isRecordId(id) || !isRecordId(target)) return { error: "invalid" }
    if (raw.replace !== undefined && typeof raw.replace !== "boolean") return { error: "invalid" }
    if (raw.close !== undefined && typeof raw.close !== "boolean") return { error: "invalid" }
    const args: Record<string, unknown> = { id, relation, target }
    if (raw.replace === true) args.replace = true
    if (raw.close === true) args.close = true
    return { action, args }
  }
  if (action === "save_view" || action === "delete_view") {
    const name = parseViewName(raw.name)
    if (!name.ok) return { error: name.error, field: name.field, message: name.message }
    const base = typeof raw.base === "string" ? { base: raw.base } : {}
    if (action === "delete_view") return { action, args: { name: name.name, ...base } }
    if (raw.query === undefined) return { error: "invalid", field: "query", message: "A view query is required." }
    const query = parseViewQuery(raw.query)
    if (!query.ok) return { error: query.error, field: query.field, message: query.message }
    let renameFrom: string | undefined
    if (raw.renameFrom !== undefined) {
      const from = parseViewName(raw.renameFrom)
      if (!from.ok) return { error: from.error, field: from.field, message: from.message }
      renameFrom = from.name
    }
    return { action, args: { name: name.name, query: query.query, ...base, ...(renameFrom ? { renameFrom } : {}) } }
  }
  if (action === "attach" || action === "detach") {
    const id = plain("id")
    if (!id || !isRecordId(id)) return { error: "invalid" }
    if (action === "detach") {
      const sha256 = plain("sha256")
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) return { error: "invalid" }
      return { action, args: { id, sha256 } }
    }
    try { return { action, args: { id, files: parseFiles(raw.files) } } } catch (error) {
      return { error: "invalid", message: error instanceof Error ? error.message : "Invalid attachments." }
    }
  }
  if (action === "undone") {
    const id = plain("id")
    const of = plain("of")
    if (!id || !of) return { error: "invalid" }
    return { action, args: { id, of } }
  }
  const archived = archiveActionFrom(action, raw)
  if (archived) return archived
  const suggestion = suggestionActionFrom(action, raw)
  if (suggestion) return suggestion
  if (action === "runner_resume") {
    const role = plain("role")
    if (role === null) return { error: "invalid" }
    if ((raw.model !== undefined || raw.until !== undefined) && !role)
      return { error: "schema_invalid", message: "A role is required when switching model." }
    const args: Record<string, unknown> = {}
    if (role) args.role = role
    if (raw.model !== undefined) {
      const model = plain("model")
      if (!model || !/^[^/\s]+\/\S+$/.test(model)) return { error: "schema_invalid", message: "model must be provider/model." }
      args.model = model
    }
    if (raw.until !== undefined) {
      const until = plain("until")
      if (until === null || until === undefined || (until !== "" && Number.isNaN(Date.parse(until))))
        return { error: "schema_invalid", message: "until must be an ISO timestamp." }
      args.until = until
    }
    return { action, args }
  }
  return { error: "unknown_action" }
}

function fileFields(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (Object.keys(row).length !== 1 || !Array.isArray(row.acceptance) || row.acceptance.length > 12) return false
  return row.acceptance.every((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false
    const keys = Object.keys(item as object)
    const entry = item as Record<string, unknown>
    return keys.length === 2 && keys.includes("id") && keys.includes("text") && typeof entry.id === "string" && typeof entry.text === "string"
  })
}

export function isRecordId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(value)
}

export function sanitizeChat(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/gu, "")
}

export function isChatText(text: unknown): text is string {
  return typeof text === "string" && text.length >= 1 && [...text].length <= 2000 && text === sanitizeChat(text)
}
