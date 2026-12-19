import type { LogLine } from "../../../session-log/types.ts"
import { dot, usageLabel } from "./log-merge.ts"
import { CAP, ERR, FAIL, formatMs, MILE, milestoneText, RUN, STOP, TEXT, THINK, TOOL, toolVerb, type ToolRow, type ToolStatus } from "./tools.ts"

export { deletedNote, elapsedMs, liveOutcome, usageLabel } from "./log-merge.ts"
export { LOG_CAP, LOG_CUT, LOG_ERR, LOG_LEG, LOG_RO, applyHeldSse, catchUp, exportCommand, gateNote, headerMeta, helloCatchUp, holdLoadingSse, jumpText, logFollow, logGap, mergeFetched, mergePage, mergeSse } from "./log-merge.ts"

import type { TranscriptHead } from "../../../session-log/types.ts"

export type TextPart = { k: "text"; id: string; x: string; end: boolean; c: boolean }
export type ThinkPart = { k: "think"; id: string; x: string; ms: number; end: boolean; c: boolean; t0?: string }
export type MilePart = { k: "milestone"; id: string; x: string }
export type CapPart = { k: "cap"; id: string }
export type ToolPart = ToolRow & { k: "tool" }
export type LogPart = TextPart | ThinkPart | MilePart | CapPart | ToolPart

type ToolAcc = ToolRow & { k: "tool" }

export function freshToolFails(seen: ReadonlySet<string> | null, parts: LogPart[]): { ids: string[]; text: string } {
  const ids: string[] = [], news: string[] = []
  for (const part of parts) if (part.k === TOOL && part.s === ERR) {
    ids.push(part.id)
    if (seen && !seen.has(part.id)) news.push((toolVerb(part.u, false) || part.u) + " failed: " + part.g + ".")
  }
  return { ids, text: news.join(" ") }
}

const put = (bag: Map<string, LogPart>, order: LogPart[], key: string, make: () => LogPart) => {
  let prev = bag.get(key)
  if (!prev) { prev = make(); bag.set(key, prev); order.push(prev) }
  return prev
}
export function applyLog(lines: LogLine[], ended: boolean): LogPart[] {
  const bag = new Map<string, LogPart>()
  const order: LogPart[] = []
  for (const line of lines) {
    if (line.type === "step") continue
    if (line.type === CAP) { order.push({ k: CAP, id: line.id || CAP }); continue }
    if (line.type === TEXT || line.type === "reasoning") {
      const think = line.type === "reasoning"
      const prev = put(bag, order, (think ? "r:" : "t:") + line.id, () => ({ k: think ? THINK : TEXT, id: line.id, x: "", end: false, c: false, ms: 0 })) as ThinkPart
      prev.x += line.add ?? ""
      if (line.end) prev.end = true
      if (line.clipped) prev.c = true
      if (think && typeof line.ms === "number") prev.ms = line.ms
      if (think && line.ts && !prev.t0) prev.t0 = line.ts
      continue
    }
    if (line.type !== TOOL) continue
    const prev = put(bag, order, "c:" + line.id, () => ({ k: TOOL, id: line.id, u: line.tool, s: line.status as ToolStatus, g: line.target ?? "" })) as ToolAcc
    if (line.tool) prev.u = line.tool
    prev.s = line.status
    if (line.target) prev.g = line.target
    if (line.clipped) prev.c = line.clipped
    const row = prev as unknown as Record<string, unknown>
    const src = line as unknown as Record<string, unknown>
    for (const name in src) { const val = src[name]; if (val !== undefined && val !== "") row[name] = val }
    if (!prev.t0 && line.ts) prev.t0 = line.ts
    if (!prev.meta && typeof prev.add === "number") prev.meta = prev.del !== undefined ? `+${prev.add} −${prev.del}` : `+${prev.add}`
    if (!prev.meta && prev.s === ERR && prev.exit !== undefined) prev.meta = `exit ${prev.exit}`
  }
  const parts: LogPart[] = []
  for (const part of order) {
    if (part.k !== TOOL || part.s === ERR || part.s === RUN) { parts.push(part); continue }
    const words = milestoneText(part.u, part)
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

export function exportMarkdown(head: TranscriptHead, parts: LogPart[], lines: LogLine[] = [], shown = ""): string {
  const meta = shown || dot([head.model ?? "", head.state ?? "", usageLabel(head, lines)])
  const rows = [`# ${head.role || "agent"} on ${head.card || ""}`, meta]
  for (const part of parts) rows.push(part.k === TEXT ? part.x : part.k === THINK ? "_Thought for " + formatMs(part.ms) + "_" : part.k === MILE ? part.x : part.k === CAP ? "Capped." : part.k === TOOL ? "- " + (toolVerb(part.u, false) || part.u) + " `" + part.g + "`" + (part.s === ERR ? " · failed: " + (part.err ?? part.meta ?? FAIL) : "") : "")
  return rows.filter(Boolean).join("\n\n") + "\n"
}


