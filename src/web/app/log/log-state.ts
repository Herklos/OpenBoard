import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"
import { usageLine } from "../model.ts"
import { CAP, DONE, ERR, FAIL, formatMs, MILE, milestoneText, RUN, STOP, TEXT, THINK, TOOL, toolVerb, type ToolRow, type ToolStatus } from "./tools.ts"

export type TextPart = { kind: "text"; id: string; text: string; end: boolean; clipped: boolean }
export type ThinkPart = { kind: "think"; id: string; text: string; ms: number; end: boolean; clipped: boolean }
export type MilePart = { kind: "milestone"; id: string; text: string }
export type CapPart = { kind: "cap"; id: string }
export type ToolPart = ToolRow & { kind: "tool" }
export type LogPart = TextPart | ThinkPart | MilePart | CapPart | ToolPart

type ToolAcc = ToolRow & { kind: "tool" }

export function logGap(next: number, event: { from: number; next: number }): boolean {
  return event.from !== next
}

export function logFollow(top: number, height: number, view: number): boolean {
  return height - top - view <= 32
}

export function mergePage(cursor: number, prior: LogLine[], page: { next: number; lines: LogLine[] }, replace: boolean): { cursor: number; lines: LogLine[]; stop: boolean } {
  if (!replace && page.next <= cursor) return { cursor, lines: prior, stop: true }
  return { cursor: page.next, lines: replace ? page.lines : prior.concat(page.lines), stop: false }
}

export function mergeFetched(at: number, lines: LogLine[], from: number, page: { next: number; lines: LogLine[] }, replace: boolean): { cursor: number; lines: LogLine[]; stop: boolean; retry: boolean } {
  if (at > from && (page.next <= at || !replace)) return { cursor: at, lines, stop: page.next <= at, retry: page.next > at }
  const prior = replace ? [] : lines
  const cursor = replace ? 0 : at
  if (!replace && page.next <= cursor) return { cursor, lines: prior, stop: true, retry: false }
  return { cursor: page.next, lines: replace ? page.lines : prior.concat(page.lines), stop: false, retry: false }
}

export function helloCatchUp(cursor: number): { cursor: number; refetch: boolean } {
  return { cursor, refetch: true }
}

export function holdLoadingSse<T extends { session: string }>(phase: string, session: string, event: T | null): T | null {
  if (phase !== "loading" || !event || event.session !== session) return null
  return event
}

export function applyHeldSse(cursor: number, lines: LogLine[], held: { from: number; next: number; lines: LogLine[] } | null): { cursor: number; lines: LogLine[]; refetch: boolean } {
  if (!held) return { cursor, lines, refetch: false }
  return mergeSse(cursor, lines, held)
}

export function mergeSse(cursor: number, prior: LogLine[], event: { from: number; next: number; lines: LogLine[] }): { cursor: number; lines: LogLine[]; refetch: boolean } {
  if (event.from !== cursor) return { cursor, lines: prior, refetch: true }
  if (event.next < cursor) return { cursor, lines: prior, refetch: false }
  return { cursor: event.next, lines: prior.concat(event.lines), refetch: false }
}

export function catchUp(cursor: number, _seq: number, _seen: number): number {
  return cursor
}

export function deletedNote(days: number): string {
  const n = Number.isInteger(days) && days >= 0 ? days : 14
  return `Logs are kept for ${n} days (observability.keep_days). The card's timeline still lists this session's tool calls.`
}

export function freshToolFails(seen: ReadonlySet<string> | null, parts: LogPart[]): { ids: string[]; text: string } {
  const rows = parts.filter((part): part is ToolPart => part.kind === TOOL && part.status === ERR)
  if (seen === null) return { ids: rows.map((part) => part.id), text: "" }
  const news = rows.filter((part) => !seen.has(part.id))
  return { ids: rows.map((part) => part.id), text: news.map((part) => `${toolVerb(part.tool, false) || part.tool} failed: ${part.target}.`).join(" ") }
}

export function liveOutcome(role: string, state: string | undefined, card: string): string {
  if (state === FAIL) return `${role} stopped.`
  if (state === "advanced" || state === DONE) return `${role} finished. ${card} submitted for review.`
  if (state === "interrupted") return `${role} interrupted.`
  return `${role} ended.`
}

export function elapsedMs(startedAt: string | undefined, endedAt: string | undefined, running: boolean, now: number): number | undefined {
  if (!startedAt) return
  const start = Date.parse(startedAt)
  if (!Number.isFinite(start)) return
  const end = !running && endedAt ? Date.parse(endedAt) : now
  return Math.max(0, (Number.isFinite(end) ? end : now) - start)
}

const COPY = "target,title,meta,err,input,cmd,output,diff,clipped,child,add,del,exit,ms,secret".split(",")

export function applyLog(lines: LogLine[], ended: boolean): LogPart[] {
  const bag = new Map<string, LogPart>()
  const caps: CapPart[] = []
  for (const line of lines) {
    if (line.type === "step") continue
    if (line.type === CAP) { caps.push({ kind: CAP, id: line.id || CAP }); continue }
    if (line.type === TEXT || line.type === "reasoning") {
      const think = line.type === "reasoning"
      const key = `${think ? "r" : "t"}:${line.id}`
      let prev = bag.get(key) as (TextPart & { ms: number }) | ThinkPart | undefined
      if (!prev) {
        prev = { kind: think ? THINK : TEXT, id: line.id, text: "", end: false, clipped: false, ms: 0 } as ThinkPart
        bag.set(key, prev)
      }
      prev.text += line.add ?? ""
      if (line.end) prev.end = true
      if (line.clipped) prev.clipped = true
      if (think && typeof line.ms === "number") prev.ms = line.ms
      continue
    }
    if (line.type !== TOOL) continue
    const key = `c:${line.id}`
    let prev = bag.get(key) as ToolAcc | undefined
    if (!prev) {
      prev = { kind: TOOL, id: line.id, tool: line.tool, status: line.status as ToolStatus, target: line.target ?? "" }
      bag.set(key, prev)
    }
    if (line.tool) prev.tool = line.tool
    prev.status = line.status
    const row = prev as unknown as Record<string, unknown>
    const src = line as unknown as Record<string, unknown>
    for (const name of COPY) if (src[name] !== undefined && src[name] !== "") row[name] = src[name]
    if (!prev.meta && typeof prev.add === "number") prev.meta = prev.del !== undefined ? `+${prev.add} −${prev.del}` : `+${prev.add}`
    if (!prev.meta && prev.status === ERR && prev.exit !== undefined) prev.meta = `exit ${prev.exit}`
  }
  const parts: LogPart[] = []
  for (const part of bag.values()) {
    if (part.kind !== TOOL || part.status === ERR) { parts.push(part); continue }
    const words = milestoneText(part.tool, part)
    parts.push(words ? { kind: MILE, id: `m:${part.id}`, text: words } : part)
  }
  for (const cap of caps) parts.push(cap)
  const merged = mergeThink(parts)
  if (ended) for (const part of merged) {
    if (part.kind === TEXT || part.kind === THINK) part.end = true
    else if (part.kind === TOOL && part.status === RUN) part.status = STOP
  }
  return merged
}

function mergeThink(parts: LogPart[]): LogPart[] {
  const out: LogPart[] = []
  for (const part of parts) {
    const prev = out.at(-1)
    if (part.kind === THINK && prev?.kind === THINK) {
      prev.text = [prev.text, part.text].filter(Boolean).join("\n\n")
      prev.ms += part.ms
      prev.end = prev.end && part.end
      prev.clipped = prev.clipped || part.clipped
      prev.id = `${prev.id}+${part.id}`
      continue
    }
    out.push(part)
  }
  return out
}

export function usageLabel(head: TranscriptHead, lines: LogLine[] = []): string {
  const bag = head.tokens
  let n = bag ? (bag.input ?? 0) + (bag.output ?? 0) : 0
  let cost = head.cost ?? 0
  let sawN = !!bag
  let sawC = typeof head.cost === "number"
  if (!bag || typeof head.cost !== "number") for (const line of lines) if (line.type === "step") {
    const tok = line.tokens
    if (!bag && tok) { sawN = true; n += (tok.input ?? 0) + (tok.output ?? 0) }
    if (typeof head.cost !== "number" && typeof line.cost === "number") { sawC = true; cost += line.cost }
  }
  return usageLine({ ...(sawN ? { tokens: n } : {}), ...(sawC ? { cost_usd: cost } : {}) }, 0)
}

export function headerMeta(head: TranscriptHead, dur: string, lines: LogLine[]): string {
  return [head.model, dur, head.steps ? `${head.steps} steps` : "", usageLabel(head, lines)].filter(Boolean).join(" · ")
}

export function exportMarkdown(head: TranscriptHead, parts: LogPart[], lines: LogLine[] = []): string {
  const out = [`# ${head.role || "agent"} on ${head.card || ""}`.trim()]
  const meta = [head.model, head.state, usageLabel(head, lines)].filter(Boolean).join(" · ")
  if (meta) out.push(meta)
  for (const part of parts) {
    const row = part.kind === TEXT ? part.text
      : part.kind === THINK ? `_Thought for ${formatMs(part.ms)}_`
      : part.kind === MILE ? part.text
      : part.kind === CAP ? "Capped."
      : part.kind === TOOL ? `- ${toolVerb(part.tool, false) || part.tool} \`${part.target}\`${part.status === ERR ? ` · failed: ${part.err ?? part.meta ?? FAIL}` : ""}`
      : ""
    if (row) out.push(row)
  }
  return `${out.join("\n\n")}\n`
}

export function gateNote(gates: { text: boolean; reasoning: boolean; output: boolean }): string {
  const off = [[gates.text, "agent messages", TEXT], [gates.reasoning, "thinking", "reasoning"], [gates.output, "tool output", "output"]].filter((row) => !row[0])
  return off.length ? `Not recorded: ${off.map((row) => row[1]).join(", ")} (${off.map((row) => row[2]).join(", ")}).` : ""
}
