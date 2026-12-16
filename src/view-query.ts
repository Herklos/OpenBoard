export const BOARD_QUERY_KEYS = ["scope", "q", "tab", "epic", "agent", "type", "blocked"] as const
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
  return parts.join(" · ")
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
