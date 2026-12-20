const KEYS = ["scope", "q", "epic", "agent", "type", "blocked", "done", "tab"]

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
