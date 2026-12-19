import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"
import { formatCost, formatTokenCount } from "../../../text.ts"

type Tok = { input?: number; output?: number }
export function deletedNote(days: number): string {
  return `Logs are kept for ${Number.isInteger(days) && days >= 0 ? days : 14} days (observability.keep_days). The card's timeline still lists this session's tool calls.`
}
export const dot = (parts: string[]) => parts.filter(Boolean).join(" · ")
export function liveOutcome(role: string, state = "", card = "", how = ""): string {
  const who = role || "agent"
  if (state === "failed") return who + " stopped."
  if (state === "interrupted") return who + " interrupted."
  if (state === "idle" || state === "limit") return who + " stopped: " + state + "."
  const tail = /^su/i.test(how) ? card + " submitted for review." : /^v/i.test(how) ? card + " verified." : /^an/i.test(how) ? card + " answered." : ""
  return state === "advanced" || state === "done" ? who + " finished." + (tail && " " + tail) : who + " ended."
}
export function elapsedMs(startedAt?: string, endedAt?: string, running?: boolean, now = 0): number | undefined {
  const start = Date.parse(startedAt || "")
  if (start !== start) return
  const end = !running && endedAt ? Date.parse(endedAt) : now
  return Math.max(0, (end === end ? end : now) - start)
}
export function usageLabel(head: { tokens?: Tok; cost?: number }, lines: { type?: string; tokens?: Tok; cost?: number }[] = []): string {
  let n = 0, cost = 0, sawN = 0, sawC = 0
  const take = (tok?: Tok, c?: number) => { if (tok) { sawN = 1; n += (tok.input ?? 0) + (tok.output ?? 0) } if (typeof c === "number") { sawC = 1; cost += c } }
  take(head.tokens, head.cost)
  const moreN = !sawN, moreC = !sawC
  if (moreN || moreC) for (const line of lines) if (line.type === "step") take(moreN ? line.tokens : undefined, moreC ? line.cost : undefined)
  return dot([sawN ? formatTokenCount(n) + " tokens" : "", sawC ? formatCost(cost) : ""])
}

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

type FetchPage = { next: number; lines: LogLine[]; reset?: boolean; legacy?: boolean; more?: boolean; gen?: string; fb?: number }

const doneTool = (line: LogLine) => line.type === "tool" && line.status !== "running"
function keepTools(prior: LogLine[], page: LogLine[]): LogLine[] {
  const upd = new Map<string, LogLine>()
  for (const line of page) if (doneTool(line)) upd.set(line.id, line)
  if (!upd.size) return prior
  const seen = new Set<string>()
  let hit = false
  const rows = prior.map((line) => {
    if (line.type !== "tool") return line
    seen.add(line.id)
    const next = upd.get(line.id)
    if (!next || line.status !== "running") return line
    hit = true
    return next
  })
  const extra = [...upd.values()].filter((line) => !seen.has(line.id))
  return hit || extra.length ? rows.concat(extra) : prior
}

export function mergeFetched(at: number, lines: LogLine[], from: number, page: FetchPage, replace: boolean, priorLegacy = false, priorGen = "", priorFb = 0) {
  const gen = page.gen ?? priorGen, fb = page.fb ?? priorFb
  const out = (cursor: number, rows: LogLine[], stop: boolean, retry: boolean, nextFb = fb) => ({ cursor, lines: rows, stop, retry, gen, fb: nextFb })
  const flip = Boolean(page.reset || (priorGen && page.gen && page.gen !== priorGen) || (priorLegacy && page.legacy === false))
  if (page.legacy) return out(0, replace ? page.lines : lines.concat(page.lines), page.more !== true, false)
  if (flip) return from ? out(0, [], false, true, 0) : out(page.next, page.lines, false, false)
  const behind = !replace && (at > from || page.next < at || (page.next === at && !page.lines.length))
  if (behind) return out(at, keepTools(lines, page.lines), page.next <= at, at > from && page.next > at)
  return out(page.next > at ? page.next : at, replace ? page.lines : lines.concat(page.lines), false, false)
}

export function exportCommand(session: string): string {
  const arg = /^[A-Za-z0-9_./:@%+=,-]+$/.test(session) ? session : `'${session.replaceAll("'", "'\\''")}'`
  return `opencode session export ${arg}`
}

export function jumpText(seen: number, total: number): string {
  const n = total - seen
  return n > 0 ? `Jump to latest · ${n} new` : "Jump to latest"
}

export function helloCatchUp(cursor: number): { cursor: number; refetch: boolean } {
  return { cursor, refetch: true }
}

export function holdLoadingSse<T extends { session: string }>(phase: string, session: string, event: T | null): T | null {
  if (phase !== "loading" || !event || event.session !== session) return null
  return event
}

export function mergeSse(cursor: number, prior: LogLine[], event: { from: number; next: number; lines: LogLine[]; gen?: string }, legacy = false, gen = "") {
  const next = event.gen ?? gen
  const pack = (refetch: boolean, at = cursor, rows = prior, id = next) => ({ cursor: at, lines: rows, refetch, gen: id })
  if (legacy) return pack(true, cursor, prior, gen)
  if (gen && event.gen && event.gen !== gen) return pack(true, 0, [], event.gen)
  if (event.from !== cursor) return pack(true)
  return event.next < cursor ? pack(false) : pack(false, event.next, prior.concat(event.lines))
}

export function applyHeldSse(cursor: number, lines: LogLine[], held: { from: number; next: number; lines: LogLine[] } | null): { cursor: number; lines: LogLine[]; refetch: boolean } {
  if (!held) return { cursor, lines, refetch: false }
  return mergeSse(cursor, lines, held)
}

export function catchUp(cursor: number, _seq: number, _seen: number): number {
  return cursor
}

export function headerMeta(head: TranscriptHead, dur: string, lines: LogLine[]): string {
  return dot([head.model ?? "", dur, head.steps ? head.steps + " steps" : "", usageLabel(head, lines)])
}
