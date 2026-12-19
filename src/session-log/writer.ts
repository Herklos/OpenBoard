import { appendFileSync, mkdirSync, statSync } from "node:fs"
import { DIFF_CAP, ERR_CAP, FILE_CAP, FLUSH_MS, HOLD_BACK, INPUT_CAP, OUTPUT_CAP, REASONING_CAP, TARGET_CAP, TEXT_CAP, type LogLine } from "./types.ts"
import { clipBytes, isSensitiveReadPath, logBlock } from "./redact.ts"
import { noteSessionId, sessionPath } from "./read.ts"

const TARGET_KEYS = ["filePath", "file", "path", "command", "pattern", "url", "query", "description", "id", "card", "record"]
const PEM_BEGIN = "-----BEGIN "

function heldTail(raw: string, ended: boolean, clipped: boolean, cap: number): string {
  if (ended || clipped || !raw) return ""
  let at = Math.max(0, raw.length - HOLD_BACK)
  const begin = raw.lastIndexOf(PEM_BEGIN)
  if (begin >= 0 && begin < at && !/-----END [A-Z0-9 ]+-----/.test(raw.slice(begin))) {
    if (Buffer.byteLength(raw.slice(begin)) <= cap) at = begin
  }
  return raw.slice(at)
}

export type TranscriptAttach = {
  owns(id: string): boolean
  show(): readonly string[]
  now?: () => Date
  roots?: (id: string) => Array<string | undefined>
}

type PartKind = "text" | "reasoning" | "unknown"

type OpenPart = {
  kind: PartKind
  raw: string
  out: string
  bytes: number
  emitted: number
  clipped: boolean
  deltas: boolean
  over: boolean
  ended: boolean
  gate: boolean
  gates: { text: boolean; reasoning: boolean }
  ms?: number
  started: boolean
}

type ToolMem = { status: string; output: boolean }
type SessionBuf = { parts: Map<string, OpenPart>; tools: Map<string, ToolMem>; step: number; capped: boolean; timer?: ReturnType<typeof setTimeout>; lines: string[] }

export function attachTranscript(boardDir: string, hooks: TranscriptAttach): { onEvent(ev: unknown): void; flush(): void; close(): void; peek(): { sessions: number; parts: number; tools: number; raw: number } } {
  const sessions = new Map<string, SessionBuf>()
  const steps = new Map<string, number>()
  const now = () => (hooks.now ?? (() => new Date()))()
  const roots = (id: string) => hooks.roots?.(id) ?? []
  const gate = () => {
    const show = new Set(hooks.show())
    return { text: show.has("text"), reasoning: show.has("reasoning"), output: show.has("output") }
  }
  const session = (id: string): SessionBuf => {
    const hit = sessions.get(id)
    if (hit) return hit
    const created: SessionBuf = { parts: new Map(), tools: new Map(), step: steps.get(id) ?? 0, capped: false, lines: [] }
    noteSessionId(boardDir, id)
    try { if (statSync(sessionPath(boardDir, id)).size >= FILE_CAP) created.capped = true } catch { /* new file */ }
    sessions.set(id, created)
    return created
  }
  const enqueue = (id: string, line: LogLine) => {
    const buf = session(id)
    const path = sessionPath(boardDir, id)
    let size = 0
    try { size = statSync(path).size } catch { /* uncreated */ }
    const rowOf = (item: LogLine) => JSON.stringify(item) + "\n"
    const pending = () => Buffer.byteLength(buf.lines.join(""))
    if (!buf.capped && size + pending() + Buffer.byteLength(rowOf(line)) > FILE_CAP) {
      const cap: LogLine = { ts: line.ts, id: "cap", type: "cap" }
      const capRow = rowOf(cap)
      if (size + pending() + Buffer.byteLength(capRow) <= FILE_CAP) buf.lines.push(capRow)
      buf.capped = true
    }
    let next = line
    if (buf.capped && line.type === "tool") {
      const { input: _input, output: _output, diff: _diff, cmd: _cmd, ...rest } = line
      next = rest
    } else if (buf.capped && line.type === "text") {
      if (!line.end) return
      const { add: _add, ...rest } = line
      next = rest
    } else if (buf.capped && line.type === "reasoning") {
      if (!line.end && !line.start) return
      const { add: _add, ...rest } = line
      next = rest
    }
    const row = rowOf(next)
    if (size + pending() + Buffer.byteLength(row) > FILE_CAP) return
    buf.lines.push(row)
  }
  const write = (id: string) => {
    const buf = sessions.get(id)
    if (!buf?.lines.length) return
    const path = sessionPath(boardDir, id)
    mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true })
    appendFileSync(path, buf.lines.join(""))
    buf.lines = []
    try { if (statSync(path).size >= FILE_CAP) buf.capped = true } catch { /* ignore */ }
  }
  const arm = (id: string) => {
    const buf = session(id)
    if (buf.timer) return
    buf.timer = setTimeout(() => { buf.timer = undefined; flushSession(id, false) }, FLUSH_MS)
    buf.timer.unref?.()
  }
  const partOf = (id: string, partId: string, kind: PartKind): OpenPart => {
    const buf = session(id)
    const hit = buf.parts.get(partId)
    if (hit) {
      if (hit.kind === "unknown" && kind !== "unknown") {
        hit.kind = kind
        hit.gate = kind === "text" ? hit.gates.text : hit.gates.reasoning
      }
      return hit
    }
    const show = gate()
    const gates = { text: show.text, reasoning: show.reasoning }
    const created: OpenPart = { kind, raw: "", out: "", bytes: 0, emitted: 0, clipped: false, deltas: false, over: false, ended: false, gate: kind === "text" ? gates.text : kind === "reasoning" ? gates.reasoning : false, gates, started: false }
    buf.parts.set(partId, created)
    return created
  }
  const release = (id: string, partId: string, part: OpenPart) => {
    const buf = session(id)
    if (part.kind === "unknown") {
      if (part.ended) buf.parts.delete(partId)
      return
    }
    if (!part.gate) part.raw = ""
    const cap = part.kind === "text" ? TEXT_CAP : REASONING_CAP
    const hold = heldTail(part.raw, part.ended, part.clipped, cap)
    const redFull = part.gate && part.raw ? logBlock(part.raw, 1 << 20, [], roots(id)).text : ""
    const redHold = hold ? logBlock(hold, 1 << 20, [], roots(id)).text : ""
    let stable = redFull
    if (hold && redFull.endsWith(redHold)) stable = redFull.slice(0, redFull.length - redHold.length)
    else if (hold) {
      if (part.kind === "reasoning" && !part.started) {
        part.started = true
        enqueue(id, { ts: now().toISOString(), id: partId, type: "reasoning", start: true })
      }
      return
    }
    let add = stable.startsWith(part.out) ? stable.slice(part.out.length) : ""
    const line: { ts: string; id: string; type: "text" | "reasoning"; add?: string; start?: true; end?: true; ms?: number; clipped?: true } = { ts: now().toISOString(), id: partId, type: part.kind === "reasoning" ? "reasoning" : "text" }
    if (part.kind === "reasoning" && !part.started) { part.started = true; line.start = true }
    if (add && part.gate && !buf.capped) {
      const room = cap - part.bytes
      if (room <= 0) { add = ""; part.clipped = true; line.clipped = true }
      else if (Buffer.byteLength(add) > room) { add = clipBytes(add, room); part.clipped = true; line.clipped = true }
      if (add) { line.add = add; part.bytes += Buffer.byteLength(add); part.emitted = part.bytes; part.out += add }
      if (part.bytes >= cap) { part.clipped = true; line.clipped = true }
    }
    if (part.ended) {
      line.end = true
      if (part.kind === "reasoning" && typeof part.ms === "number") line.ms = part.ms
    }
    if (part.clipped) part.raw = ""
    const seen = part.bytes > 0 || part.started
    if (!line.add && !line.start && !(line.end && seen)) { if (part.ended) buf.parts.delete(partId); return }
    if (line.add || line.end || line.start) enqueue(id, line as LogLine)
    if (part.ended) buf.parts.delete(partId)
  }
  const flushSession = (id: string, forceEnd: boolean) => {
    const buf = sessions.get(id)
    if (!buf) return
    for (const [partId, part] of buf.parts) release(id, partId, part)
    if (forceEnd) for (const part of buf.parts.values()) part.ended = part.ended
    write(id)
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
  const toolLine = (id: string, part: Record<string, unknown>) => {
    const state = part.state && typeof part.state === "object" ? part.state as Record<string, unknown> : {}
    const status = state.status
    if (status !== "running" && status !== "completed" && status !== "error") return
    const call = String(part.callID ?? part.id ?? "")
    if (!call) return
    const buf = session(id)
    const mem = buf.tools.get(call)
    if (mem?.status === status && status === "running") return
    const allow = mem?.output ?? gate().output
    if (status === "running") buf.tools.set(call, { status, output: allow })
    else buf.tools.delete(call)
    const metaBag = (part.metadata && typeof part.metadata === "object" ? part.metadata : state.metadata && typeof state.metadata === "object" ? state.metadata : {}) as Record<string, unknown>
    const tool = String(part.tool ?? part.name ?? "tool")
    const input = state.input && typeof state.input === "object" && !Array.isArray(state.input) ? state.input as Record<string, unknown> : {}
    const found = targetOf(input)
    const output = typeof state.output === "string" ? state.output : state.output === undefined ? undefined : JSON.stringify(state.output)
    const diff = typeof metaBag.diff === "string" ? metaBag.diff : undefined
    const filediff = metaBag.filediff && typeof metaBag.filediff === "object" ? metaBag.filediff as { additions?: unknown; deletions?: unknown } : undefined
    const line: LogLine = { ts: now().toISOString(), id: call, type: "tool", tool, status }
    if (found) {
      const target = (logBlock(found.value, TARGET_CAP * 4, [], roots(id)).text.split(/\r?\n/, 1)[0] ?? "").trim()
      if (target) line.target = target.length > TARGET_CAP ? target.slice(0, TARGET_CAP) : target
    }
    if (typeof state.title === "string" && state.title) line.title = logBlock(state.title, 300, [], roots(id)).text.split("\n")[0]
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
      const err = logBlock(state.error, ERR_CAP * 4, [], roots(id)).text.split("\n")[0] ?? ""
      if (err) line.err = err.length > ERR_CAP ? err.slice(0, ERR_CAP) : err
    }
    if (typeof metaBag.sessionId === "string") line.child = metaBag.sessionId
    const hide = tool === "read" && found ? isSensitiveReadPath(found.value) : false
    if (done && hide) line.secret = true
    if (tool === "bash" && done && allow && !hide && typeof input.command === "string" && input.command) {
      const block = logBlock(input.command, INPUT_CAP, [], roots(id))
      if (block.text) line.cmd = block.text
    }
    if (done && allow && !hide) {
      const rest = Object.entries(input).filter(([key]) => key !== found?.key)
      if (rest.length) {
        const rendered = rest.map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join("\n")
        const block = logBlock(rendered, INPUT_CAP, [], roots(id))
        if (block.text) line.input = block.text
      }
      if (output) {
        const block = logBlock(output, OUTPUT_CAP, [], roots(id), true)
        if (block.text) line.output = block.text
        if (typeof block.clipped === "string") line.clipped = block.clipped
      }
      if (diff) {
        const block = logBlock(diff, DIFF_CAP, [], roots(id))
        if (block.text) line.diff = block.text
      }
    }
    enqueue(id, line)
  }
  const onPart = (id: string, part: Record<string, unknown>) => {
    const type = part.type
    if (type === "text" || type === "reasoning") {
      const partId = String(part.id ?? "")
      if (!partId) return
      const open = partOf(id, partId, type)
      if (open.gate && !open.clipped && typeof part.text === "string") {
        if (open.emitted === 0) open.raw = part.text
        else if (open.emitted > 0 && part.text.length > open.raw.length && (part.text.startsWith(open.raw) || part.text.startsWith(open.out))) open.raw = part.text
      }
      const time = part.time && typeof part.time === "object" ? part.time as { start?: unknown; end?: unknown; completed?: unknown } : undefined
      if (type === "reasoning" && typeof time?.start === "number" && typeof time.end === "number") open.ms = time.end - time.start
      if (time?.end !== undefined || time?.completed !== undefined) {
        open.ended = true
        release(id, partId, open)
      }
      return
    }
    if (type === "tool") toolLine(id, part)
    if (type === "step-finish") {
      const buf = session(id)
      buf.step += 1
      steps.set(id, buf.step)
      const line: LogLine = { ts: now().toISOString(), id: `s${buf.step}`, type: "step", n: buf.step }
      if (part.tokens && typeof part.tokens === "object") line.tokens = part.tokens as NonNullable<Extract<LogLine, { type: "step" }>["tokens"]>
      if (typeof part.cost === "number") line.cost = part.cost
      if (typeof part.reason === "string") line.reason = part.reason
      enqueue(id, line)
    }
  }
  const onEvent = (ev: unknown) => {
    const event = ev as { type?: string; data?: Record<string, unknown> }
    const data = event.data
    if (!data) return
    const info = data.info && typeof data.info === "object" ? data.info as { sessionID?: unknown; finish?: unknown; time?: { completed?: unknown } } : undefined
    const id = typeof data.sessionID === "string" ? data.sessionID : typeof info?.sessionID === "string" ? info.sessionID : ""
    if (!id || !hooks.owns(id)) return
    if (event.type === "message.part.delta") {
      const field = data.field
      if (field !== "text" && field !== "reasoning" && field !== undefined) return
      const partId = String(data.partID ?? data.partId ?? "")
      if (!partId || typeof data.delta !== "string") return
      const hinted = data.part && typeof data.part === "object" ? (data.part as { type?: unknown }).type : undefined
      const kind: PartKind = hinted === "reasoning" || field === "reasoning" ? "reasoning" : hinted === "text" ? "text" : "unknown"
      const open = partOf(id, partId, kind)
      open.deltas = true
      const blind = open.kind === "unknown" && !open.gates.text && !open.gates.reasoning
      if (!blind && !open.clipped && (open.kind === "unknown" || open.gate) && !(open.kind === "unknown" && open.over)) {
        open.raw += data.delta
        if (open.kind === "unknown" && Buffer.byteLength(open.raw) > TEXT_CAP * 4) {
          open.raw = clipBytes(open.raw, TEXT_CAP * 4)
          open.over = true
        }
      }
      arm(id)
      return
    }
    if (event.type === "message.part.updated") {
      const part = data.part && typeof data.part === "object" ? data.part as Record<string, unknown> : data
      const capped = sessions.get(id)?.capped === true
      if (part && typeof part === "object") onPart(id, part)
      const buf = sessions.get(id)
      if (buf?.capped && !capped) flushSession(id, false)
      else arm(id)
      return
    }
    if (event.type === "message.updated" && (typeof info?.finish === "string" || typeof info?.time?.completed === "number")) {
      const buf = session(id)
      for (const part of buf.parts.values()) part.ended = true
      flushSession(id, false)
      const live = sessions.get(id)
      const running = [...(live?.tools.values() ?? [])].some((tool) => tool.status === "running")
      if (live && !running && live.parts.size === 0) {
        if (live.timer) clearTimeout(live.timer)
        sessions.delete(id)
      }
    }
  }
  const peek = () => {
    let raw = 0
    let parts = 0
    let tools = 0
    for (const buf of sessions.values()) {
      parts += buf.parts.size
      tools += buf.tools.size
      for (const part of buf.parts.values()) raw += part.raw.length + part.out.length
    }
    return { sessions: sessions.size, parts, tools, raw }
  }
  return {
    onEvent,
    peek,
    flush() { for (const id of sessions.keys()) flushSession(id, false) },
    close() {
      for (const [id, buf] of sessions) {
        if (buf.timer) clearTimeout(buf.timer)
        for (const part of buf.parts.values()) part.ended = true
        flushSession(id, true)
      }
      steps.clear()
    },
  }
}
