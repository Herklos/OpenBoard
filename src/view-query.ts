export const BOARD_QUERY_KEYS = ["scope", "q", "tab", "epic", "agent", "type", "blocked", "done"] as const
const DONE = new Set(["24h", "7d", "30d", "all"])
export const BUILTIN_VIEW = "All work"
export const VIEW_CAP = 50
export const READ_ONLY_VIEWS = "Read-only link: saving views needs a page opened without --read-only."

const SCOPES = new Set(["features", "bugs", "ops"])

export type ViewFailure = { ok: false; error: string; field: "name" | "query"; message: string }

export function hashQuery(hash: string): string {
  const raw = hash.replace(/^#/, "")
  const cut = raw.indexOf("?")
  if (raw.startsWith("/")) return cut === -1 ? "" : raw.slice(cut + 1)
  return raw
}

export function keepBoardQuery(query: string): string {
  const raw = query.startsWith("?") ? query.slice(1) : query
  const params = new URLSearchParams(raw)
  const next = new URLSearchParams()
  for (const key of BOARD_QUERY_KEYS) {
    const value = params.get(key)
    if (!value) continue
    if (key === "scope" && !SCOPES.has(value)) continue
    if (key === "done" && !DONE.has(value)) continue
    next.set(key, value)
  }
  return next.toString()
}

export function capturedQuery(hash: string, tab: string): string {
  const params = new URLSearchParams(keepBoardQuery(hashQuery(hash)))
  if (tab && !params.get("tab")) params.set("tab", tab)
  return params.toString()
}

export function activeViewName(query: string, tab: string, rows: { name: string; query: string }[]): string {
  const now = new URLSearchParams(keepBoardQuery(query))
  now.delete("tab")
  const current = `${now}`
  return rows.find((row) => {
    const saved = new URLSearchParams(keepBoardQuery(row.query))
    const savedTab = saved.get("tab")
    saved.delete("tab")
    return `${saved}` === current && (!savedTab || !tab || savedTab === tab)
  })?.name || BUILTIN_VIEW
}

export function viewSummary(query: string): string {
  const params = new URLSearchParams(query)
  const parts: string[] = []
  const scope = params.get("scope")
  if (scope === "features") parts.push("Features")
  else if (scope === "bugs") parts.push("Bugs")
  else if (scope === "ops") parts.push("Ops")
  const tab = params.get("tab")
  if (tab) parts.push(tab)
  const q = params.get("q")
  if (q) parts.push(`search "${q}"`)
  const epic = params.get("epic")
  if (epic) parts.push(`epic ${epic}`)
  const agent = params.get("agent")
  if (agent) parts.push(`agent ${agent}`)
  const type = params.get("type")
  if (type) parts.push(`type ${type}`)
  if (params.get("blocked") === "1") parts.push("Blocked")
  const done = params.get("done")
  if (done === "24h") parts.push("done 24 h")
  else if (done === "30d") parts.push("done 30 d")
  else if (done === "all") parts.push("done all time")
  else if (done === "7d") parts.push("done 7 d")
  return parts.join(" · ")
}

export function doneSummary(period: string, shown: number, older: number): { line: string; action: string } {
  const phrase = period === "24h" ? "24 hours" : period === "30d" ? "30 days" : "7 days"
  const last = period === "24h" ? "Last 24 hours" : period === "30d" ? "Last 30 days" : "Last 7 days"
  if (period === "all") return shown ? { line: `All ${shown} done cards`, action: "Last 7 days only" } : { line: "No cards done yet.", action: "" }
  if (!shown && !older) return { line: "No cards done yet.", action: "" }
  if (!shown) return { line: `Nothing done in the last ${phrase}.`, action: `Show ${older} older` }
  if (!older) return { line: last, action: "" }
  return { line: `${last} · ${older} older hidden`, action: "Show all" }
}

export function viewGroups(board: number, browser: number): { board: boolean; browser: boolean; hint: boolean } {
  return { board: board > 0, browser: browser > 0, hint: board + browser === 0 }
}

export function changedFilters(current: string, saved: string): number {
  const left = new URLSearchParams(keepBoardQuery(current))
  const right = new URLSearchParams(keepBoardQuery(saved))
  left.delete("tab")
  right.delete("tab")
  const keys = new Set([...left.keys(), ...right.keys()])
  let count = 0
  for (const key of keys) if (left.get(key) !== right.get(key)) count++
  return count
}

export function parseViewName(value: unknown): { ok: true; name: string } | ViewFailure {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return { ok: false, error: "invalid", field: "name", message: "A view name is plain text, 1 to 60 characters." }
  const name = value.trim()
  if (!name || name.length > 60) return { ok: false, error: "invalid", field: "name", message: "A view name is 1 to 60 characters." }
  if (name.toLowerCase() === BUILTIN_VIEW.toLowerCase()) return { ok: false, error: "invalid", field: "name", message: "All work is built in." }
  return { ok: true, name }
}

export function parseViewQuery(value: unknown): { ok: true; query: string } | ViewFailure {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return { ok: false, error: "invalid", field: "query", message: "A view query is plain text." }
  if (value.length > 500) return { ok: false, error: "too_large", field: "query", message: "A view query is at most 500 characters." }
  return { ok: true, query: keepBoardQuery(value.trim()) }
}
