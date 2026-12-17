import { readdirSync, readFileSync, lstatSync } from "node:fs"
import { join } from "node:path"
import { cleanText } from "../inbox.ts"
import type { OverlayItem } from "../inbox.ts"

const RECORD_ID = /^[A-Z]-\d+$/
const CAP = 4096

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function scrub(value: unknown, depth: number): unknown {
  if (depth > 6) return null
  if (typeof value === "string") return cleanText(value, 500)
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value
  if (Array.isArray(value)) return value.slice(0, 32).map((item) => scrub(item, depth + 1))
  const row = objectOf(value)
  if (!row) return null
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(row).slice(0, 32)) out[cleanText(key, 80)] = scrub(item, depth + 1)
  return out
}

function fit(value: unknown): unknown {
  let current = value
  for (let guard = 0; guard < 8 && JSON.stringify(current).length > CAP; guard++) {
    const row = objectOf(current)
    if (!row) return undefined
    const keys = Object.keys(row)
    if (keys.length <= 1) return undefined
    delete row[keys[keys.length - 1]!]
    current = row
  }
  return JSON.stringify(current).length > CAP ? undefined : current
}

function collectIds(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (RECORD_ID.test(value) && !out.includes(value)) out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectIds(item, out)
    return
  }
  const row = objectOf(value)
  if (!row) return
  for (const item of Object.values(row)) collectIds(item, out)
}

function submitterOf(parsed: Record<string, unknown>): string | undefined {
  const via = typeof parsed.via === "string" ? cleanText(parsed.via, 80) : ""
  const by = objectOf(parsed.by)
  const role = by && typeof by.role === "string" ? cleanText(by.role, 80) : ""
  const owner = parsed.action !== "chat" && !role && by && typeof by.user === "string" && cleanText(by.user, 80) ? "you" : ""
  const text = [via, role || owner].filter(Boolean).join(" / ")
  return text || undefined
}

/** Refused inbox files for the Needs me card. Chat args stay off the payload. */
export function refusedItems(dir: string, now: Date): OverlayItem[] {
  const items: OverlayItem[] = []
  let names: string[]
  try { names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort() } catch { return items }
  for (const name of names) {
    const path = join(dir, name)
    let raw = ""
    let mtimeMs = now.getTime()
    try {
      const st = lstatSync(path)
      if (st.isSymbolicLink() || !st.isFile()) continue
      raw = readFileSync(path, "utf8")
      mtimeMs = st.mtimeMs
    } catch { continue }
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const err = objectOf(parsed.error)
      const error = err && typeof err.code === "string" && typeof err.message === "string"
        ? { code: err.code, message: err.message, ...(typeof err.next === "string" ? { next: err.next } : {}) }
        : { code: "rejected", message: "rejected" }
      const action = typeof parsed.action === "string" ? parsed.action : ""
      const args = objectOf(parsed.args)
      const created = typeof parsed.created_at === "string" ? parsed.created_at : undefined
      const rejectedAt = new Date(mtimeMs).toISOString()
      const chat = action === "chat"
      const seenRow = objectOf(parsed.seen)
      const seen = seenRow && typeof seenRow.pendingHash === "string" ? seenRow.pendingHash.slice(0, 8) : undefined
      const target = args && typeof args.id === "string" ? args.id : undefined
      const start = Date.parse(rejectedAt)
      items.push({
        requestId: typeof parsed.id === "string" ? parsed.id : "",
        ...(typeof parsed.proposalId === "string" ? { proposalId: parsed.proposalId } : {}),
        action,
        ...(target ? { targetId: target } : {}),
        state: "refused",
        ageMs: Math.max(0, now.getTime() - (Number.isFinite(start) ? start : mtimeMs)),
        ...(seen ? { seenHash8: seen } : {}),
        error,
        file: name,
        path: `.board/inbox/rejected/${name}`,
        ...(created ? { createdAt: created } : {}),
        rejectedAt,
        ...(chat ? {} : { proposal: fit(scrub(args ?? {}, 0)), ids: collect(args) }),
        ...(submitterOf(parsed) ? { submitter: submitterOf(parsed) } : {}),
      })
    } catch {
      items.push({ requestId: "", action: "", state: "unreadable", ageMs: Math.max(0, now.getTime() - mtimeMs), file: name })
    }
  }
  return items
}

function collect(args: Record<string, unknown> | undefined): string[] {
  const ids: string[] = []
  if (args) collectIds(args, ids)
  return ids
}
