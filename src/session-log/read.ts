import { createHash } from "node:crypto"
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readActivity, type ActivityLine } from "../activity.ts"
import { logBlock } from "./redact.ts"
import { FILE_CAP, LOG_TYPES, PAGE_BYTES, type LogGates, type LogLine, type TranscriptHead, type TranscriptPage } from "./types.ts"

const SAFE = /^[A-Za-z0-9_-]{1,100}$/

export function sessionKey(id: string): string {
  return SAFE.test(id) ? id : createHash("sha1").update(id).digest("hex")
}

export function sessionPath(boardDir: string, id: string): string {
  return join(boardDir, "state", "sessions", `${sessionKey(id)}.ndjson`)
}

const idMapPath = (boardDir: string) => join(boardDir, "state", "sessions", ".ids")

export function noteSessionId(boardDir: string, id: string): void {
  const key = sessionKey(id)
  if (key === id) return
  const path = idMapPath(boardDir)
  let prev = ""
  try { prev = readFileSync(path, "utf8") } catch { /* first id */ }
  if (prev.includes(`"k":${JSON.stringify(key)}`)) return
  mkdirSync(join(boardDir, "state", "sessions"), { recursive: true })
  appendFileSync(path, `${JSON.stringify({ k: key, id })}\n`)
}

export function sessionAlias(boardDir: string, key: string): string {
  try {
    for (const line of readFileSync(idMapPath(boardDir), "utf8").split("\n")) {
      if (!line.includes(key)) continue
      const row = JSON.parse(line) as { k?: string; id?: string }
      if (row.k === key && row.id) return row.id
    }
  } catch { /* no map */ }
  return key
}

export type ReadOpts = { show: readonly string[]; readOnly: boolean; roots: Array<string | undefined> }

export const gatesOf = (show: readonly string[]): LogGates => ({
  text: show.includes("text"), reasoning: show.includes("reasoning"), output: show.includes("output"),
})

export function maskReadOnly(line: LogLine, gates: LogGates): LogLine {
  if (line.type === "text") {
    if (gates.text) return line
    const next = { ...line }
    delete next.add
    return next
  }
  if (line.type === "reasoning") {
    const next = { ...line }
    delete next.add
    return next
  }
  if (line.type === "tool") {
    const next = { ...line }
    delete next.input
    delete next.output
    delete next.diff
    delete next.cmd
    return next
  }
  return line
}

function headOf(lines: ActivityLine[]): TranscriptHead {
  const start = lines.find((line) => line.type === "start")
  const end = [...lines].reverse().find((line) => line.type === "end")
  const claim = [...lines].reverse().find((line) => line.type === "claim")
  const head: TranscriptHead = { state: end?.outcome ?? (lines.length ? "running" : "unknown"), steps: end?.steps ?? lines.filter((line) => line.type === "tool").length }
  const role = start?.role || claim?.role
  const card = claim?.card || end?.card
  const model = start?.model || end?.model
  if (role) head.role = role
  if (card) head.card = card
  if (model) head.model = model
  if (start) head.startedAt = start.ts
  if (end) head.endedAt = end.ts
  if (end?.tokens) {
    const tokens: { input?: number; output?: number } = {}
    if (typeof end.tokens.input === "number") tokens.input = end.tokens.input
    if (typeof end.tokens.output === "number") tokens.output = end.tokens.output
    if (Object.keys(tokens).length) head.tokens = tokens
  }
  if (typeof end?.cost === "number") head.cost = end.cost
  return head
}

function synthesize(lines: ActivityLine[], gates: LogGates, roots: Array<string | undefined>): LogLine[] {
  const out: LogLine[] = []
  lines.forEach((line, index) => {
    let row: LogLine | undefined
    if (line.type === "tool") {
      row = {
        ts: line.ts, id: line.call || `tool-${index}`, type: "tool", tool: line.tool || "tool",
        status: line.ok === false ? "error" : "completed",
        ...(line.target ? { target: line.target } : {}),
        ...(typeof line.ms === "number" ? { ms: line.ms } : {}),
      }
    } else if (line.type === "text" && line.text && gates.text) {
      row = { ts: line.ts, id: `text-${index}`, type: "text", add: line.text, end: true, ...(line.text.length >= 200 ? { clipped: true } : {}) }
    } else if (line.type === "claim") {
      row = {
        ts: line.ts, id: `claim-${index}`, type: "tool", tool: "board_claim", status: "completed",
        ...(line.card ? { target: line.card } : {}),
        ...(line.step ? { input: `step: ${line.step}`, title: line.step } : {}),
      }
    }
    if (row) out.push(paint(row, roots))
  })
  return out
}

function paint(line: LogLine, roots: Array<string | undefined>): LogLine {
  const touch = (value: string | undefined) => value === undefined ? undefined : logBlock(value, 1024 * 1024, [], roots).text
  if (line.type === "text" || line.type === "reasoning") {
    const add = touch(line.add)
    return add === undefined ? line : { ...line, add }
  }
  if (line.type === "tool") {
    const next = { ...line }
    if (next.target) next.target = touch(next.target)
    if (next.title) next.title = touch(next.title)
    if (next.err) next.err = touch(next.err)
    if (next.input) next.input = touch(next.input)
    if (next.output) next.output = touch(next.output)
    if (next.diff) next.diff = touch(next.diff)
    if (next.cmd) next.cmd = touch(next.cmd)
    return next
  }
  return line
}

export function parseLogLines(text: string, roots: Array<string | undefined>): LogLine[] {
  const lines: LogLine[] = []
  for (const raw of text.split("\n")) {
    if (!raw) continue
    let row: LogLine
    try { row = JSON.parse(raw) as LogLine } catch { continue }
    if (!row || typeof row.ts !== "string" || typeof row.id !== "string" || !LOG_TYPES.has(row.type)) continue
    lines.push(paint(row, roots))
  }
  return lines
}

function readSlice(path: string, after: number, maxBytes: number): { text: string; next: number; size: number; capped: boolean; more: boolean; reset: boolean } | undefined {
  let size = 0
  try { size = statSync(path).size } catch { return }
  const reset = Number.isFinite(after) && after > size
  const start = reset || !(Number.isFinite(after) && after > 0) ? 0 : after
  const len = Math.max(0, Math.min(maxBytes, size - start))
  const buf = Buffer.alloc(len)
  if (len) {
    const fd = openSync(path, "r")
    try { readSync(fd, buf, 0, len, start) } finally { closeSync(fd) }
  }
  let end = buf.lastIndexOf(0x0a)
  if (end < 0) return { text: "", next: start, size, capped: false, more: false, reset }
  const chunk = buf.subarray(0, end)
  let capped = chunk.includes(Buffer.from('"type":"cap"'))
  if (!capped && start > 0) {
    const probeLen = Math.min(start, 64 * 1024)
    const probe = Buffer.alloc(probeLen)
    const fd = openSync(path, "r")
    try { readSync(fd, probe, 0, probeLen, start - probeLen) } finally { closeSync(fd) }
    capped = probe.includes(Buffer.from('"type":"cap"'))
  }
  const next = start + end + 1
  return { text: chunk.toString("utf8"), next, size, capped, more: next > start && next < size, reset }
}

export function readTranscript(boardDir: string, id: string, after = 0, maxBytes = PAGE_BYTES, opts: ReadOpts): TranscriptPage | null {
  const daily = readActivity(boardDir, { session: id })
  const path = sessionPath(boardDir, id)
  const slice = readSlice(path, after, maxBytes)
  if (!slice && !daily.length) return null
  const gates = gatesOf(opts.show)
  const shown = (rows: LogLine[]) => rows.map((line) => {
    const next = opts.readOnly ? maskReadOnly(line, gates) : line
    if (gates.output || next.type !== "tool" || !next.cmd) return next
    const hidden = { ...next }
    delete hidden.cmd
    return hidden
  })
  if (!slice) {
    return {
      id, head: headOf(daily), gates, readOnly: opts.readOnly, lines: shown(synthesize(daily, gates, opts.roots)),
      next: 0, legacy: true, capped: false, size: 0, more: false, reset: after > 0,
    }
  }
  const lines = parseLogLines(slice.text, opts.roots)
  let capped = slice.capped
  if (!capped) {
    try {
      const size = statSync(path).size
      if (size >= FILE_CAP) capped = true
      else if (size > 0) {
        const n = Math.min(512, size)
        const buf = Buffer.alloc(n)
        const fd = openSync(path, "r")
        try { readSync(fd, buf, 0, n, size - n) } finally { closeSync(fd) }
        capped = buf.includes('"type":"cap"')
      }
    } catch { /* unreadable */ }
  }
  if (after <= 0 && lines.length) {
    const first = lines[0]!.ts
    const older = daily.filter((line) => line.ts < first)
    lines.unshift(...synthesize(older, gates, opts.roots))
  }
  if (capped) {
    const seen = new Set(lines.flatMap((line) => line.type === "tool" ? [line.id] : []))
    for (const row of synthesize(daily, gates, opts.roots)) if (row.type === "tool" && !seen.has(row.id)) lines.push(row)
  }
  return {
    id, head: headOf(daily), gates, readOnly: opts.readOnly, lines: shown(lines), next: slice.next,
    legacy: false, capped, size: slice.size, more: slice.more, reset: slice.reset,
  }
}

export function pruneTranscripts(boardDir: string, keepDays = 14, now = new Date()): void {
  const dir = join(boardDir, "state", "sessions")
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return }
  const cutoff = now.getTime() - keepDays * 86_400_000
  const dropped = new Set<string>()
  for (const name of names) {
    if (!name.endsWith(".ndjson")) continue
    const path = join(dir, name)
    try {
      if (statSync(path).mtimeMs >= cutoff) continue
      rmSync(path)
      dropped.add(name.slice(0, -".ndjson".length))
    } catch { /* already gone */ }
  }
  if (!dropped.size) return
  const map = idMapPath(boardDir)
  try {
    const kept = readFileSync(map, "utf8").split("\n").filter((line) => {
      if (!line) return false
      try { return !dropped.has((JSON.parse(line) as { k?: string }).k ?? "") } catch { return false }
    })
    writeFileSync(map, kept.length ? `${kept.join("\n")}\n` : "")
  } catch { /* no sidecar */ }
}
