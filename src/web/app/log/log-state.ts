import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"
import { milestoneText, usageLabel } from "../model.ts"
import { CAP, ERR, FAIL, formatMs, MILE, RUN, STOP, TEXT, THINK, TOOL, toolVerb, type ToolRow, type ToolStatus } from "./tools.ts"

export { deletedNote, elapsedMs, liveOutcome, usageLabel } from "../model.ts"

export const LOG_ERR = "Couldn't load this log. The board server didn't answer."
export const LOG_RO = "Thinking and tool output are hidden on read-only links."
export const LOG_LEG = "Recorded before full logs: tool calls only, no input or output. Messages were cut at 200 characters."
export const LOG_CUT = "Cut at 200 characters when recorded."
export const LOG_CAP = "Log capped at 2 MB. Later tool calls are listed without output."

export function gateNote(gates: { text: boolean; reasoning: boolean; output: boolean }): string {
  const off = [[gates.text, "agent messages", "text"], [gates.reasoning, "thinking", "reasoning"], [gates.output, "tool output", "output"]].filter((row) => !row[0])
  const add = off.map((row) => row[2]).join(", ").replace(/, ([^,]*)$/, " or $1")
  return off.length ? `Not recorded: ${off.map((row) => row[1]).join(", ")}. Add ${add} to observability.show in .board/config.yaml.` : ""
}

export type TextPart = { k: "text"; id: string; x: string; end: boolean; c: boolean }
export type ThinkPart = { k: "think"; id: string; x: string; ms: number; end: boolean; c: boolean; t0?: string }
export type MilePart = { k: "milestone"; id: string; x: string }
export type CapPart = { k: "cap"; id: string }
export type ToolPart = ToolRow & { k: "tool" }
export type LogPart = TextPart | ThinkPart | MilePart | CapPart | ToolPart

type ToolAcc = ToolRow & { k: "tool" }

export function logGap(next: number, event: { from: number; next: number }): boolean {
  return event.from !== next
}

export function logFollow(top: number, height: number, view: number): boolean {
  return height - top - view <= 48
}

export function mergePage(cursor: number, prior: LogLine[], page: { next: number; lines: LogLine[] }, replace: boolean): { cursor: number; lines: LogLine[]; stop: boolean } {
  if (!replace && page.next <= cursor) return { cursor, lines: prior, stop: true }
  return { cursor: page.next, lines: replace ? page.lines : prior.concat(page.lines), stop: false }
}

export function mergeFetched(at: number, lines: LogLine[], from: number, page: { next: number; lines: LogLine[]; reset?: boolean; legacy?: boolean }, replace: boolean, priorLegacy = false): { cursor: number; lines: LogLine[]; stop: boolean; retry: boolean } {
  if (page.reset || (page.legacy && page.next === 0) || (priorLegacy && page.legacy === false)) return { cursor: page.next, lines: page.lines, stop: page.legacy === true, retry: false }
  if (at > from && (page.next <= at || !replace)) return { cursor: at, lines, stop: page.next <= at, retry: page.next > at }
  if (!replace && page.next <= at) return { cursor: at, lines, stop: true, retry: false }
  return { cursor: page.next, lines: replace ? page.lines : lines.concat(page.lines), stop: false, retry: false }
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

export function freshToolFails(seen: ReadonlySet<string> | null, parts: LogPart[]): { ids: string[]; text: string } {
  const ids: string[] = []
  const news: string[] = []
  for (const part of parts) if (part.k === TOOL && part.s === ERR) {
    ids.push(part.id)
    if (seen && !seen.has(part.id)) news.push(`${toolVerb(part.u, false) || part.u} failed: ${part.g}.`)
  }
  return { ids, text: news.join(" ") }
}

const COPY = "title,meta,err,input,cmd,output,diff,child,add,del,exit,ms,secret".split(",")

export function applyLog(lines: LogLine[], ended: boolean): LogPart[] {
  const bag = new Map<string, LogPart>()
  const order: LogPart[] = []
  for (const line of lines) {
    if (line.type === "step") continue
    if (line.type === CAP) { order.push({ k: CAP, id: line.id || CAP }); continue }
    if (line.type === TEXT || line.type === "reasoning") {
      const think = line.type === "reasoning"
      const key = (think ? "r:" : "t:") + line.id
      let prev = bag.get(key) as ThinkPart | undefined
      if (!prev) { bag.set(key, prev = { k: think ? THINK : TEXT, id: line.id, x: "", end: false, c: false, ms: 0, t0: line.ts } as ThinkPart); order.push(prev) }
      prev.x += line.add ?? ""
      if (line.end) prev.end = true
      if (line.clipped) prev.c = true
      if (think && typeof line.ms === "number") prev.ms = line.ms
      continue
    }
    if (line.type !== TOOL) continue
    const key = "c:" + line.id
    let prev = bag.get(key) as ToolAcc | undefined
    if (!prev) { bag.set(key, prev = { k: TOOL, id: line.id, u: line.tool, s: line.status as ToolStatus, g: line.target ?? "", t0: line.ts }); order.push(prev) }
    if (line.tool) prev.u = line.tool
    prev.s = line.status
    if (line.target) prev.g = line.target
    if (line.clipped) prev.c = line.clipped
    const row = prev as unknown as Record<string, unknown>
    const src = line as unknown as Record<string, unknown>
    for (const name of COPY) if (src[name] !== undefined && src[name] !== "") row[name] = src[name]
    if (!prev.meta && typeof prev.add === "number") prev.meta = prev.del !== undefined ? `+${prev.add} −${prev.del}` : `+${prev.add}`
    if (!prev.meta && prev.s === ERR && prev.exit !== undefined) prev.meta = `exit ${prev.exit}`
  }
  const parts: LogPart[] = []
  for (const part of order) {
    if (part.k !== TOOL || part.s === ERR || part.s === RUN) { parts.push(part); continue }
    const words = milestoneText(part.u, { target: part.g, title: part.title, input: part.input, status: part.s, meta: part.meta })
    parts.push(words ? { k: MILE, id: `m:${part.id}`, x: words } : part)
  }
  const merged = mergeThink(parts)
  if (ended) for (const part of merged) {
    if (part.k === TEXT || part.k === THINK) part.end = true
    else if (part.k === TOOL && part.s === RUN) part.s = STOP
  }
  return merged
}

function mergeThink(parts: LogPart[]): LogPart[] {
  const out: LogPart[] = []
  for (const part of parts) {
    const prev = out.at(-1)
    if (part.k === THINK && prev?.k === THINK) {
      prev.x = [prev.x, part.x].filter(Boolean).join("\n\n")
      prev.ms += part.ms
      prev.end = prev.end && part.end
      prev.c = prev.c || part.c
      prev.id = `${prev.id}+${part.id}`
      continue
    }
    out.push(part)
  }
  return out
}

export function headerMeta(head: TranscriptHead, dur: string, lines: LogLine[]): string {
  return [head.model, dur, head.steps ? `${head.steps} steps` : "", usageLabel(head, lines)].filter(Boolean).join(" · ")
}

export function exportMarkdown(head: TranscriptHead, parts: LogPart[], lines: LogLine[] = [], shown = ""): string {
  const meta = shown || [head.model, head.state, usageLabel(head, lines)].filter(Boolean).join(" · ")
  const rows = [`# ${head.role || "agent"} on ${head.card || ""}`.trim(), meta]
  for (const part of parts) rows.push(part.k === TEXT ? part.x : part.k === THINK ? `_Thought for ${formatMs(part.ms)}_` : part.k === MILE ? part.x : part.k === CAP ? "Capped." : part.k === TOOL ? `- ${toolVerb(part.u, false) || part.u} \`${part.g}\`${part.s === ERR ? ` · failed: ${part.err ?? part.meta ?? FAIL}` : ""}` : "")
  return `${rows.filter(Boolean).join("\n\n")}\n`
}


