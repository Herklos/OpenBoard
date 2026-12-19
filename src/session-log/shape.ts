const text = (value: unknown) => typeof value === "string" && value ? value : ""

function bag(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== "string") return {}
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}

export type ToolShape = { target?: string; title?: string; meta?: string; input?: string; child?: string }

/** Targets and board facts that must survive the output gate. */
export function toolShape(tool: string, input: Record<string, unknown>, output: unknown, meta: Record<string, unknown>): ToolShape {
  const out = bag(output)
  const nest = bag(out.record)
  const path = text(input.filePath) || text(input.file) || text(input.path)
  const shaped: ToolShape = {}
  if (tool === "read" && path) {
    const off = typeof input.offset === "number" ? input.offset : undefined
    const lim = typeof input.limit === "number" ? input.limit : undefined
    shaped.target = off !== undefined && lim !== undefined ? `${path}:${off}–${off + lim - 1}` : off !== undefined ? `${path}:${off}` : path
  } else if (tool === "grep" || tool === "glob") {
    const pat = text(input.pattern)
    const where = path || "."
    shaped.target = pat ? `"${pat}" in ${where}` : where
  } else if (tool === "websearch") {
    const query = text(input.query)
    if (query) shaped.target = `"${query}"`
  } else if (tool === "webfetch" && text(input.url)) {
    try {
      const url = new URL(text(input.url))
      shaped.target = url.host + url.pathname
    } catch { shaped.target = text(input.url) }
  } else if (tool === "todowrite" && Array.isArray(input.todos)) {
    const todos = input.todos as { content?: unknown; title?: unknown; status?: unknown }[]
    const done = todos.filter((item) => item.status === "completed" || item.status === "done").length
    shaped.target = `${done} of ${todos.length} done`
    shaped.input = todos.map((item) => `${item.status === "completed" || item.status === "done" ? "done" : "open"}: ${text(item.content) || text(item.title)}`).join("\n")
  } else if (tool.startsWith("board_")) {
    const id = text(input.id) || text(input.card) || text(out.id) || text(nest.id)
    const step = text(input.step) || text(out.step) || text(nest.step) || text(out.phase)
    const kind = text(input.kind) || text(out.kind)
    const cause = text(input.cause) || text(out.cause) || text(input.reason)
    if (id) shaped.target = id
    if (tool === "board_claim" && step) shaped.title = step
    else if (tool === "board_block") { if (kind) shaped.meta = kind; if (cause) shaped.title = cause }
    else if (tool === "board_note") shaped.title = text(input.title) || text(out.title)
    else if (cause) shaped.title = cause
    else if (step) shaped.title = step
  } else if (tool === "task") {
    const child = text(meta.sessionId) || text(out.sessionId)
    if (child) shaped.child = child
    const state = text(meta.status) || text(meta.state) || text(out.status)
    if (state) shaped.meta = state
    const desc = text(input.description)
    if (desc) shaped.target = desc
  }
  return shaped
}
