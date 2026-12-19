import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import type { TokenUse } from "./cause.ts"
import { pruneTranscripts } from "./session-log/read.ts"
import { logText } from "./tail.ts"

export type ActivityType = "start" | "claim" | "tool" | "text" | "end"

export type ActivityLine = {
  ts: string
  session: string
  role: string
  type: ActivityType
  model?: string
  card?: string
  step?: string
  tool?: string
  target?: string
  ok?: boolean
  ms?: number
  call?: string
  text?: string
  outcome?: string
  steps?: number
  duration_ms?: number
  tokens?: TokenUse
  cost?: number
}

const TYPES = new Set<ActivityType>(["start", "claim", "tool", "text", "end"])
const TOKEN_KEYS = ["input", "output", "reasoning", "cache_read", "cache_write"] as const

const localDay = (at: Date) => {
  const month = String(at.getMonth() + 1).padStart(2, "0")
  const day = String(at.getDate()).padStart(2, "0")
  return `${at.getFullYear()}-${month}-${day}`
}

const shiftDay = (day: string, delta: number) => {
  const [year, month, date] = day.split("-").map(Number)
  return localDay(new Date(year!, month! - 1, date! + delta))
}

const secrets = () => [process.env.OPENCODE_SERVER_PASSWORD ?? ""]

const pathChar = (ch: string | undefined) => !!ch && ch !== "/" && ch !== "\\" && !/[\s"'`;|&<>]/.test(ch)

export function shortenTarget(target: string, roots: Array<string | undefined>): string {
  const list = [...new Set(roots.filter((root): root is string => !!root).map((root) => resolve(root)))].sort((a, b) => b.length - a.length)
  if (!list.length) return target
  if (isAbsolute(target)) {
    const resolved = resolve(target)
    for (const root of list) {
      const rel = relative(root, resolved)
      if (rel === "") return "."
      if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) return rel.split(sep).join("/")
    }
    return target
  }
  let best: { at: number; len: number } | undefined
  for (const root of list) {
    let from = 0
    while (from <= target.length) {
      const at = target.indexOf(root, from)
      if (at < 0) break
      const before = target[at - 1]
      const after = target[at + root.length]
      if (!pathChar(before) && !pathChar(after)) {
        if (!best || at < best.at || (at === best.at && root.length > best.len)) best = { at, len: root.length }
        break
      }
      from = at + 1
    }
  }
  if (!best) return target
  const after = target[best.at + best.len]
  const slash = after === "/" || after === "\\"
  return target.slice(0, best.at) + (slash ? "" : ".") + target.slice(best.at + best.len + (slash ? 1 : 0))
}

const clean = (value: string | undefined, max: number, shortenObjectIds = false) => {
  if (value === undefined) return
  const text = logText(value, max, secrets(), shortenObjectIds)
  return text ? text : undefined
}

export function appendActivity(boardDir: string, line: Omit<ActivityLine, "ts">, now: Date): void {
  try {
    const out: ActivityLine = { ts: now.toISOString(), session: clean(line.session, 300) ?? "", role: clean(line.role, 300) ?? "", type: line.type }
    const put = (key: "model" | "card" | "step" | "tool" | "target" | "text" | "outcome", max = 300) => {
      const text = clean(line[key], max, key === "target")
      if (text) out[key] = text
    }
    if (line.type === "start") put("model")
    if (line.type === "claim") { put("card"); put("step") }
    if (line.type === "tool") {
      put("tool", 80)
      put("target", 80)
      if (typeof line.ok === "boolean") out.ok = line.ok
      if (typeof line.ms === "number") out.ms = line.ms
      const call = clean(line.call, 64)
      if (call) out.call = call
    }
    if (line.type === "text") put("text", 200)
    if (line.type === "end") {
      put("outcome")
      if (typeof line.steps === "number") out.steps = line.steps
      if (typeof line.duration_ms === "number") out.duration_ms = line.duration_ms
      put("model")
      if (typeof line.cost === "number") out.cost = line.cost
      if (line.tokens) {
        const tokens: TokenUse = {}
        for (const key of TOKEN_KEYS) if (typeof line.tokens[key] === "number") tokens[key] = line.tokens[key]
        if (Object.keys(tokens).length) out.tokens = tokens
      }
    }
    const dir = join(boardDir, "state", "activity")
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, `${localDay(now)}.ndjson`), JSON.stringify(out) + "\n")
  } catch {}
}

export function readActivity(boardDir: string, opts: { since?: Date; session?: string } = {}): ActivityLine[] {
  const dir = join(boardDir, "state", "activity")
  let names: string[] = []
  try { names = readdirSync(dir).filter((name) => /^\d{4}-\d{2}-\d{2}\.ndjson$/.test(name)).sort() }
  catch { return [] }
  const sinceDay = opts.since ? localDay(opts.since) : undefined
  const sinceMs = opts.since?.getTime()
  const lines: ActivityLine[] = []
  for (const name of names) {
    if (sinceDay && name.slice(0, 10) < sinceDay) continue
    let text = ""
    try { text = readFileSync(join(dir, name), "utf8") } catch { continue }
    for (const raw of text.split("\n")) {
      if (!raw) continue
      let row: ActivityLine
      try { row = JSON.parse(raw) as ActivityLine } catch { continue }
      if (!row || typeof row.ts !== "string" || typeof row.session !== "string" || !TYPES.has(row.type)) continue
      if (sinceMs !== undefined) {
        const at = Date.parse(row.ts)
        if (Number.isNaN(at) || at < sinceMs) continue
      }
      if (opts.session && row.session !== opts.session) continue
      lines.push(row)
    }
  }
  return lines
}

export function interruptActivity(boardDir: string, now: Date): void {
  const open = new Map<string, { start: ActivityLine; steps: number }>()
  for (const line of readActivity(boardDir)) {
    if (line.type === "start") open.set(line.session, { start: line, steps: 0 })
    if (line.type === "end") open.delete(line.session)
    const active = open.get(line.session)
    if (active && line.type === "tool" && typeof line.ok === "boolean") active.steps++
  }
  for (const { start: { session, role, ts }, steps } of open.values()) {
    const started = Date.parse(ts)
    appendActivity(boardDir, {
      type: "end", session, role, outcome: "interrupted", steps,
      ...(Number.isFinite(started) ? { duration_ms: Math.max(0, now.getTime() - started) } : {}),
    }, now)
  }
}

export function pruneActivity(boardDir: string, keepDays = 14, now = new Date()): void {
  pruneTranscripts(boardDir, keepDays, now)
  const dir = join(boardDir, "state", "activity")
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return }
  const cutoff = shiftDay(localDay(now), -keepDays)
  for (const name of names) {
    const match = /^(\d{4}-\d{2}-\d{2})\.ndjson$/.exec(name)
    if (!match || match[1]! >= cutoff) continue
    try { rmSync(join(dir, name)) } catch {}
  }
}
