import type { WebAction } from "../actions.ts"

const ID = /^(?:sg-[0-9a-f]{8}|S-\d{4,})$/

export function suggestionActionFrom(action: string, raw: Record<string, unknown>): WebAction | { error: string; field?: string; message?: string } | undefined {
  if (action === "scan.start" || action === "scan.cancel") {
    if (raw.target !== "rules" && raw.target !== "context") return { error: "invalid", field: "target" }
    const args: Record<string, unknown> = { target: raw.target }
    if (raw.id !== undefined) {
      if (typeof raw.id !== "string" || !raw.id) return { error: "invalid", field: "id" }
      args.id = raw.id
    }
    return { action, args }
  }
  if (!action.startsWith("suggestion.")) return
  if (typeof raw.id !== "string" || !ID.test(raw.id)) return { error: "invalid", field: "id" }
  const id = raw.id
  if (action === "suggestion.approve") {
    const args: Record<string, unknown> = { id }
    if (raw.expect !== undefined) {
      const expect = raw.expect
      if (!expect || typeof expect !== "object" || Array.isArray(expect)) return { error: "invalid", field: "expect" }
      const row = expect as Record<string, unknown>
      if ((row.target !== "rule" && row.target !== "context" && row.target !== "note") || typeof row.version !== "number" || !Number.isInteger(row.version))
        return { error: "invalid", field: "expect" }
      args.expect = { target: row.target, version: row.version }
    }
    if (raw.finalText !== undefined) {
      if (typeof raw.finalText !== "string") return { error: "invalid", field: "finalText" }
      args.finalText = raw.finalText
    }
    return { action, args }
  }
  if (action === "suggestion.refuse") {
    if (raw.note !== undefined && typeof raw.note !== "string") return { error: "invalid", field: "note" }
    return { action, args: { id, ...(typeof raw.note === "string" ? { note: raw.note } : {}) } }
  }
  if (action === "suggestion.note") {
    if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > 500) return { error: "invalid", field: "text" }
    return { action, args: { id, text: raw.text.trim() } }
  }
  if (action === "suggestion.cancel_revision" || action === "suggestion.restore") return { action, args: { id } }
  return { error: "unknown_action" }
}
