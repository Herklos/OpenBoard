import { canonicalDomain } from "./domain-alias.ts"
import { Board, KINDS } from "./store.ts"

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

export function actionFrom(body: unknown): WebAction | { error: string; message?: string } {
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
  const idList = (): string[] | undefined | null => {
    if (raw.ids === undefined) return undefined
    if (!Array.isArray(raw.ids) || raw.ids.length < 1 || raw.ids.length > 6 || !raw.ids.every(isRecordId)) return null
    const ids = raw.ids.map((id) => id.trim())
    if (new Set(ids).size !== ids.length) return null
    return ids
  }
  const action = raw.action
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
    const ids = idList()
    if (ids === null) return { error: "invalid" }
    const args: Record<string, unknown> = { id }
    if (note) args.note = note
    if (ids) args.ids = ids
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
    if (raw.refs !== undefined) {
      if (!Array.isArray(raw.refs) || raw.refs.length > 8 || !raw.refs.every(isRecordId)) return { error: "invalid" }
      args.refs = raw.refs
    }
    if (raw.parent !== undefined) {
      if (!isRecordId(raw.parent)) return { error: "invalid" }
      args.links = [{ type: "part_of", target: raw.parent }]
    }
    if (filedBody) args.body = filedBody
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
  if (action === "runner_stop") return { action, args: {} }
  if (action === "runner_resume") {
    const role = plain("role")
    if (role === null) return { error: "invalid" }
    const args: Record<string, unknown> = {}
    if (role) args.role = role
    return { action, args }
  }
  return { error: "unknown_action" }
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
