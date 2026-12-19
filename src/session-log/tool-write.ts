import type { LogLine } from "./types.ts"
import { DIFF_CAP, ERR_CAP, INPUT_CAP, OUTPUT_CAP, TARGET_CAP } from "./types.ts"
import { isSensitiveReadPath, logBlock } from "./redact.ts"
import { sealToolLine, toolShape } from "./shape.ts"

const TARGET_KEYS = ["filePath", "file", "path", "command", "pattern", "url", "query", "description", "id", "card", "record"]

export type ToolMem = { status: string; output: boolean }

type ToolCtx = {
  now(): Date
  roots(id: string): Array<string | undefined>
  outputGate(): boolean
  known(id: string, call: string): boolean | undefined
  remember(id: string, call: string, allow: boolean): void
  mem(id: string, call: string): ToolMem | undefined
  save(id: string, call: string, mem: ToolMem): void
  enqueue(id: string, line: LogLine): void
  adopt?(parent: string, child: string): void
}

const targetOf = (input: Record<string, unknown>) => {
  for (const key of TARGET_KEYS) if (typeof input[key] === "string" && input[key]) return { key, value: input[key] }
}

const counts = (diff: string) => {
  let add = 0
  let del = 0
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++") || row.startsWith("---")) continue
    if (row.startsWith("+")) add++
    else if (row.startsWith("-")) del++
  }
  return { add, del }
}

const childOf = (meta: Record<string, unknown>): string => typeof meta.sessionId === "string" ? meta.sessionId : ""

export function writeTool(ctx: ToolCtx, id: string, part: Record<string, unknown>): void {
  const state = part.state && typeof part.state === "object" ? part.state as Record<string, unknown> : {}
  const status = state.status
  if (status !== "running" && status !== "completed" && status !== "error") return
  const call = String(part.callID ?? part.id ?? "")
  if (!call) return
  const metaBag = (part.metadata && typeof part.metadata === "object" ? part.metadata : state.metadata && typeof state.metadata === "object" ? state.metadata : {}) as Record<string, unknown>
  const tool = String(part.tool ?? part.name ?? "tool")
  const child = childOf(metaBag)
  if (child) ctx.adopt?.(id, child)
  const mem = ctx.mem(id, call)
  if (mem?.status === status && status === "running") return
  const allow = mem?.output ?? ctx.known(id, call) ?? ctx.outputGate()
  ctx.save(id, call, { status, output: allow })
  ctx.remember(id, call, allow)
  const input = state.input && typeof state.input === "object" && !Array.isArray(state.input) ? state.input as Record<string, unknown> : {}
  const found = targetOf(input)
  const output = typeof state.output === "string" ? state.output : state.output === undefined ? undefined : JSON.stringify(state.output)
  const diff = typeof metaBag.diff === "string" ? metaBag.diff : undefined
  const filediff = metaBag.filediff && typeof metaBag.filediff === "object" ? metaBag.filediff as { additions?: unknown; deletions?: unknown } : undefined
  const line: LogLine = { ts: ctx.now().toISOString(), id: call, type: "tool", tool, status }
  if (allow) line.detail = true
  const shaped = toolShape(tool, input, output, metaBag)
  const roots = ctx.roots(id)
  if (shaped.target) {
    const target = (logBlock(shaped.target, TARGET_CAP * 4, [], roots).text.split(/\r?\n/, 1)[0] ?? "").trim()
    if (target) line.target = target.length > TARGET_CAP ? target.slice(0, TARGET_CAP) : target
  }
  if (shaped.title) line.title = shaped.title
  if (shaped.meta) line.meta = shaped.meta
  if (shaped.child) line.child = shaped.child
  const childTool = tool === "task" || tool === "subagent"
  if (found && !line.target) {
    const target = (logBlock(found.value, TARGET_CAP * 4, [], roots).text.split(/\r?\n/, 1)[0] ?? "").trim()
    if (target) line.target = target.length > TARGET_CAP ? target.slice(0, TARGET_CAP) : target
  }
  if (!line.title && typeof state.title === "string" && state.title) line.title = logBlock(state.title, 300, [], roots).text.split("\n")[0]
  if (!line.target && line.title && !tool.startsWith("board_")) line.target = line.title
  if (output && (tool === "read" || tool === "grep" || tool === "glob" || tool === "list")) {
    const rows = output.split("\n").filter((row) => row.length > 0)
    if (tool === "read") line.meta = `${output.split("\n").length} lines`
    else if (tool === "grep") line.meta = `${rows.length} matches`
    else line.meta = `${rows.length} files`
  }
  const diffCount = diff ? counts(diff) : undefined
  const additions = typeof filediff?.additions === "number" ? filediff.additions : diffCount?.add
  const deletions = typeof filediff?.deletions === "number" ? filediff.deletions : diffCount?.del
  if (typeof additions === "number") line.add = additions
  if (typeof deletions === "number") line.del = deletions
  if (typeof metaBag.exit === "number") line.exit = metaBag.exit
  const time = state.time && typeof state.time === "object" ? state.time as { start?: unknown; end?: unknown } : undefined
  if (typeof time?.start === "number" && typeof time.end === "number") line.ms = time.end - time.start
  const done = status === "completed" || status === "error"
  if (done && typeof state.error === "string" && state.error) {
    const err = logBlock(state.error, ERR_CAP * 4, [], roots).text.split("\n")[0] ?? ""
    if (err) line.err = err.length > ERR_CAP ? err.slice(0, ERR_CAP) : err
  }
  if (childTool && child) line.child = child
  const hide = tool === "read" && found ? isSensitiveReadPath(found.value.trim()) : false
  if (done && hide) line.secret = true
  if (allow && tool === "bash" && done && !hide && typeof input.command === "string" && input.command) {
    const block = logBlock(input.command, INPUT_CAP, [], roots)
    if (block.text) line.cmd = block.text
  }
  if (done && allow && !hide) {
    const rest = Object.entries(input).filter(([key]) => key !== found?.key)
    if (rest.length) {
      const rendered = rest.map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join("\n")
      const block = logBlock(rendered, INPUT_CAP, [], roots)
      if (block.text) line.input = block.text
    }
    if (shaped.input && tool === "todowrite") line.input = logBlock(shaped.input, INPUT_CAP, [], roots).text
    if (output && !tool.startsWith("board_")) {
      const block = logBlock(output, OUTPUT_CAP, [], roots, true)
      if (block.text) line.output = block.text
      if (typeof block.clipped === "string") line.clipped = block.clipped
    }
    if (!line.output && typeof state.error === "string" && state.error) {
      const full = logBlock(state.error, OUTPUT_CAP, [], roots)
      if (full.text) line.output = full.text
    }
    if (diff) {
      const block = logBlock(diff, DIFF_CAP, [], roots)
      if (block.text) line.diff = block.text
    }
  }
  const sealed = sealToolLine(line, allow, roots)
  if (sealed.child && childTool) ctx.adopt?.(id, sealed.child)
  ctx.enqueue(id, sealed)
}
