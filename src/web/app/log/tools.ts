export const RUN = "running" as const
export const ERR = "error" as const
export const LOAD = "loading" as const
export const READY = "ready" as const
export const MISS = "missing" as const
export const TOOL = "tool" as const
export const TEXT = "text" as const
export const THINK = "think" as const
export const DONE = "done" as const
export const MILE = "milestone" as const
export const STOP = "stopped" as const
export const FAIL = "failed" as const
export const SRCH = "search" as const
export const CAP = "cap" as const
export const GRP = "group" as const
export const BTN = "button" as const
export const DIV = "div" as const
export const SP = "span" as const
export const CHEV = "chev" as const
export const AX = "aria-expanded" as const

export type ToolStatus = "running" | "completed" | "error" | "stopped"
export type ToolRow = {
  id: string
  tool: string
  status: ToolStatus
  target: string
  ms?: number
  meta?: string
  err?: string
  add?: number
  del?: number
  exit?: number
  title?: string
  input?: string
  cmd?: string
  output?: string
  diff?: string
  clipped?: string
  child?: string
  secret?: true
  t0?: string
}
export type Grouped = (ToolRow & { kind: "tool" }) | { kind: "group"; id: string; family: string; verb: string; name?: string; items: ToolRow[] }

const BASE: Record<string, string> = {
  read: "Read", edit: "Edit", multiedit: "Edit", write: "Write", patch: "Patch", apply_patch: "Patch",
  grep: "Search", glob: "Find", list: "List", webfetch: "Fetch",
}
const ODD: Record<string, readonly [string, string]> = {
  bash: ["Bash", "Running"], websearch: ["Web search", "Searching"], task: ["Agent", "Delegating"], todowrite: ["Todos", "Updating todos"],
}
const FAM: Record<string, "read" | "search" | "fetch"> = {
  read: "read", grep: SRCH, glob: SRCH, list: SRCH, webfetch: "fetch", websearch: "fetch",
}

export function toolVerb(tool: string, running: boolean): string {
  if (tool === "todoread") return ""
  const odd = ODD[tool]
  if (odd) return odd[running ? 1 : 0]
  const base = BASE[tool]
  return base ? running ? base.replace(/e$/, "") + "ing" : base : tool
}
export function toolFamily(tool: string): "read" | "search" | "fetch" | null {
  return FAM[tool] ?? null
}
export function splitTarget(target: string): { dir: string; base: string } {
  const cut = target.lastIndexOf("/")
  return cut < 0 ? { dir: "", base: target } : { dir: target.slice(0, cut + 1), base: target.slice(cut + 1) }
}
export function toolFace(row: ToolRow): string {
  const dur = row.status === STOP ? STOP : row.ms === undefined ? "" : formatMs(row.ms)
  return [toolVerb(row.tool, row.status === RUN), row.target, row.meta ?? "", dur].filter(Boolean).join(" ")
}
export function toolHeld(row: ToolRow): boolean {
  return row.tool === "read" && row.status === "completed" && !row.output && row.secret === true
}
export function toolTail(row: ToolRow): string {
  return row.clipped ? `Showing first 3 KB and last 1 KB · ${row.clipped} hidden` : toolHeld(row) ? "Output not kept for this file." : ""
}
export function liveMs(ms: number | undefined, t0: string | undefined, now: number | undefined, live: boolean): number | undefined {
  const start = live && now && t0 ? Date.parse(t0) : NaN
  return start === start ? Math.max(0, now! - start) : ms
}
export function formatMs(ms: number): string {
  const n = Math.max(0, ms)
  const sec = n < 1e4 ? Math.max(1, Math.round(n / 100)) / 10 : Math.round(n / 1e3)
  return n < 6e4 ? sec + "s" : (sec / 60 | 0) + "m " + (sec % 60 < 10 ? "0" : "") + sec % 60 + "s"
}
export { milestoneText } from "../model.ts"
export function accessName(row: { tool: string; status: string; target: string; meta?: string; ms?: number; exit?: number }): string {
  const meta = row.meta || (row.status === ERR && row.exit !== undefined ? `exit ${row.exit}` : "")
  const state = row.status === ERR ? FAIL : row.status === STOP ? STOP : row.status === RUN ? RUN : DONE
  return [[toolVerb(row.tool, row.status === RUN), row.target].filter(Boolean).join(" "), meta, row.ms !== undefined && row.status !== STOP ? formatMs(row.ms) : "", state].filter(Boolean).join(", ")
}
const noun = (family: string) => family === "read" ? "files" : family === SRCH ? "searches" : "pages"
const leg = (row: { tool: string; target: string }) => row.tool + "\n" + row.target
function verbOf(family: string, items: ToolRow[]): string {
  const run = items.find((row) => row.status === RUN)
  const word = noun(family), n = items.length
  return run ? `${toolVerb(run.tool, true)} ${items.indexOf(run) + 1} of ${n} ${word}` : `${family === "read" ? "Read " + n : n} ${word}`
}
function named(family: string, verb: string, items: ToolRow[]): string {
  if (family === "legacy") return `${verb}: ${items[0]?.target ?? ""}`
  let names = "", bad = 0, ms = 0
  for (let i = 0; i < items.length; i++) {
    const row = items[i]!
    if (i < 2) names += (i ? ", " : "") + (family === "read" ? row.target.slice(row.target.lastIndexOf("/") + 1) : row.target)
    if (row.status === ERR) bad++
    ms += row.ms ?? 0
  }
  return `${verb}: ${names}${items.length > 2 ? ` +${items.length - 2}` : ""}${bad ? `, ${bad} failed` : ""}${ms ? `, ${formatMs(ms)}` : ""}`
}
export function groupItems(rows: ToolRow[], legacy = false): Grouped[] {
  const out: Grouped[] = []
  let prevKey = ""
  for (const row of rows) {
    if (row.tool === "todoread") continue
    const prev = out.at(-1)
    if (prev?.kind === TOOL && prev.tool === "todowrite" && row.tool === "todowrite") { out[out.length - 1] = { ...row, kind: TOOL }; prevKey = ""; continue }
    const key = toolFamily(row.tool) || (legacy ? leg(row) : "")
    if (!prev || !key || key !== prevKey) { out.push({ ...row, kind: TOOL }); prevKey = key; continue }
    const items = prev.kind === TOOL ? [prev, row] : [...prev.items, row]
    const fam = toolFamily(row.tool) || "legacy"
    const verb = fam === "legacy" ? `${items.length} ${toolVerb(row.tool, false).toLowerCase()}s` : verbOf(fam, items)
    out[out.length - 1] = { kind: GRP, id: `g-${items[0]!.id}`, family: fam, verb, name: named(fam, verb, items), items }
    prevKey = key
  }
  return out
}
