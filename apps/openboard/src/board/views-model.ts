const FILTER_KEYS = ["scope", "q", "epic", "agent", "type", "blocked", "done", "view", "tab", "release", "released"] as const
const KEYS = ["scope", "q", "epic", "agent", "type", "blocked", "done", "tab"]

export type ViewRow = { name: string; query: string }

export function norm(query: string): string {
  const params = new URLSearchParams(String(query || "").replace(/^\?/, ""))
  if (params.get("view") === "roadmap") { params.delete("view"); params.set("tab", "roadmap") }
  if (params.get("tab") === "board" || params.get("view") === "board") { params.delete("tab"); params.delete("view") }
  params.delete("view")
  const next = new URLSearchParams()
  for (const key of KEYS) {
    const value = params.get(key)
    if (value) next.set(key, value)
  }
  return [...next.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&")
}

export function explicitRouteState(search: string, bootQuery = ""): boolean {
  const here = new URLSearchParams(String(search || "").replace(/^\?/, ""))
  if (FILTER_KEYS.some((key) => here.has(key))) return true
  if (!bootQuery) return false
  const boot = new URLSearchParams(bootQuery)
  return FILTER_KEYS.some((key) => boot.has(key))
}

export function mergeViewQuery(currentSearch: string, viewQuery: string): string {
  const current = new URLSearchParams(String(currentSearch || "").replace(/^\?/, ""))
  const incoming = new URLSearchParams(String(viewQuery || "").replace(/^\?/, ""))
  for (const key of FILTER_KEYS) current.delete(key)
  for (const [key, value] of incoming.entries()) {
    if (value) current.set(key, value)
  }
  if (current.get("tab") === "roadmap") {
    current.delete("tab")
    current.set("view", "roadmap")
  }
  return current.toString()
}

export function shouldDropLocalAfterShare(row: ViewRow, boardRows: ViewRow[]): boolean {
  return boardRows.some((item) => item.name === row.name && norm(item.query) === norm(row.query))
}

export function shouldConfirmBoardSave(row: ViewRow, boardRows: ViewRow[], rev: string, baseRev?: string): boolean {
  return shouldDropLocalAfterShare(row, boardRows) && (baseRev == null || rev !== baseRev)
}

export function shouldConfirmBoardDelete(goneName: string, boardRows: ViewRow[]): boolean {
  return !boardRows.some((row) => row.name === goneName)
}

export function applyDefaultView(args: {
  explicit: boolean
  selectedWhileLoading: boolean
  query: string
}): string | null {
  if (args.explicit || args.selectedWhileLoading) return null
  return args.query || null
}
