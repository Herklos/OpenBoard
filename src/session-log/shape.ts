import { logBlock } from "./redact.ts"
import { ERR_CAP, TARGET_CAP } from "./types.ts"

const text = (value: unknown) => typeof value === "string" && value ? value : ""

const COUNT_META = /^(?:\d+ lines|\d+ matches|\d+ files|\d+ of \d+ done)$/
const TOKEN_META = /^[A-Za-z0-9_.:-]{1,64}$/
const CHILD_ID = /^[A-Za-z0-9_.:-]{1,200}$/

/** Host and path only. Userinfo, query, and fragment never survive. */
export function publicHostPath(raw: string): string {
  const trimmed = raw.trim()
  try {
    const url = new URL(trimmed)
    return url.host + url.pathname
  } catch { /* not a URL */ }
  const base = (trimmed.split("#", 1)[0] ?? trimmed).split("?", 1)[0] ?? trimmed
  return base.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1")
}

function oneLine(value: string, cap: number, roots: Array<string | undefined>): string {
  const line = (logBlock(value, cap * 4, [], roots).text.split(/\r?\n/, 1)[0] ?? "").trim()
  return line.length > cap ? line.slice(0, cap) : line
}

type ToolFields = {
  target?: string
  title?: string
  meta?: string
  err?: string
  input?: string
  output?: string
  diff?: string
  cmd?: string
  child?: string
  clipped?: string
}

/** Structured meta stays. Free-form fields are redacted and capped. Bodies require the output gate. */
export function sealToolLine<T extends ToolFields>(line: T, output: boolean, roots: Array<string | undefined>): T {
  const next = { ...line }
  if (next.target) {
    const target = oneLine(next.target, TARGET_CAP, roots)
    if (target) next.target = target
    else delete next.target
  }
  if (next.title) {
    const title = oneLine(next.title, TARGET_CAP, roots)
    if (title) next.title = title
    else delete next.title
  }
  if (next.err) {
    const err = oneLine(next.err, ERR_CAP, roots)
    if (err) next.err = err
    else delete next.err
  }
  if (next.meta) {
    const meta = oneLine(next.meta, TARGET_CAP, roots)
    if (meta && (COUNT_META.test(meta) || TOKEN_META.test(meta))) next.meta = meta
    else if (output && meta) next.meta = meta
    else delete next.meta
  }
  if (next.child && !CHILD_ID.test(next.child)) delete next.child
  if (!output) {
    delete next.input
    delete next.output
    delete next.diff
    delete next.cmd
    delete next.clipped
  } else {
    for (const key of ["input", "output", "diff", "cmd"] as const) {
      const value = next[key]
      if (!value) continue
      const block = logBlock(value, 1 << 20, [], roots)
      if (block.text) next[key] = block.text
      else delete next[key]
    }
  }
  return next
}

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
    const host = publicHostPath(text(input.url))
    if (host) shaped.target = host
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
