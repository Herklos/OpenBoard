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
  u: string
  s: ToolStatus
  g: string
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
  c?: string
  child?: string
  secret?: true
  t0?: string
}
export type Grouped = (ToolRow & { k: "tool" }) | { k: "group"; id: string; family: string; verb: string; name?: string; items: ToolRow[] }

const BASE: Record<string, string> = {
  read: "Read", edit: "Edit", multiedit: "Edit", write: "Write", patch: "Patch", apply_patch: "Patch",
  grep: "Search", glob: "Find", list: "List", webfetch: "Fetch",
}
const ODD: Record<string, readonly [string, string]> = {
  bash: ["Bash", "Running"], websearch: [["Web", "search"].join(" "), "Searching"], task: ["Agent", "Delegating"], todowrite: ["Todos", "Updating todos"],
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
  const dur = row.s === STOP ? STOP : row.ms === undefined ? "" : formatMs(row.ms)
  return [toolVerb(row.u, row.s === RUN), row.g, row.meta ?? "", dur].filter(Boolean).join(" ")
}
export function toolHeld(row: ToolRow): boolean {
  return row.u === "read" && row.s === "completed" && !row.output && row.secret === true
}
export function toolTail(row: ToolRow): string {
  return row.c ? `Showing first 3 KB and last 1 KB · ${row.c} hidden` : toolHeld(row) ? "Output not kept for this file." : ""
}
export function liveMs(ms: number | undefined, t0: string | undefined, now: number | undefined, live: boolean): number | undefined {
  const start = live && now && t0 ? Date.parse(t0) : NaN
  return start === start ? Math.max(0, now! - start) : ms
}
export function formatMs(ms: number): string {
  const sec = ms < 1e4 ? Math.max(1, Math.round(ms / 100)) / 10 : Math.round(ms / 1e3)
  if (sec < 60) return sec + "s"
  const min = Math.floor(sec / 60), rest = Math.round(sec - min * 60)
  return rest ? `${min}m ${rest}s` : `${min}m`
}
const pick = (input: string | undefined, key: string) => input?.match(new RegExp(`(?:^|\\n)\\s*${key}\\s*[:=]\\s*(.+)`, "i"))?.[1]?.trim() ?? ""
export function milestoneText(tool: string, fields: { target?: string; g?: string; title?: string; input?: string; status?: string; meta?: string; s?: string }): string {
  const status = fields.status || fields.s || ""
  if (!tool.startsWith("board_") || status === "error" || status === "running") return ""
  const raw = fields.target || fields.g || ""
  const id = /^[A-Z]+-\d+$/.test(raw) ? raw : "", name = tool.slice(6), title = fields.title || "", one = (key: string) => title || pick(fields.input, key)
  if (name === "claim") { const step = one("step"); return id ? `Claimed ${id}${step ? ` · step ${step}` : ""}` : "" }
  if (name === "submit") return id ? `Submitted ${id} for review` : ""
  if (name === "verify" || name === "answer") return id ? `${name === "verify" ? "Verified" : "Answered"} ${id}` : ""
  if (name === "note") { const text = one("title"); return text ? `Noted: ${text}` : "" }
  if (name === "hold") { const why = one("reason") || pick(fields.input, "handoff"); return id ? `Held ${id}${why ? `: ${why}` : ""}` : "" }
  if (name === "block") {
    if ((fields.meta || pick(fields.input, "kind")) === "question") return id ? `Asked a question on ${id}` : ""
    const cause = one("cause") || pick(fields.input, "reason")
    return id ? `Held ${id}${cause ? `: ${cause}` : ""}` : ""
  }
  const label = title || name.replaceAll("_", " ")
  return id ? `${label} ${id}` : title ? label : ""
}
export function accessName(row: { tool: string; status: string; target: string; meta?: string; ms?: number; exit?: number }): string {
  const meta = row.meta || (row.status === ERR && row.exit !== undefined ? `exit ${row.exit}` : "")
  const state = row.status === ERR ? FAIL : row.status === STOP ? STOP : row.status === RUN ? RUN : DONE
  return [[toolVerb(row.tool, row.status === RUN), row.target].filter(Boolean).join(" "), meta, row.ms !== undefined && row.status !== STOP ? formatMs(row.ms) : "", state].filter(Boolean).join(", ")
}
const leg = (row: ToolRow) => row.u + "\n" + row.g
function label(family: string, items: ToolRow[]): [string, string] {
  const n = items.length, at = items.findIndex((row) => row.s === RUN)
  const word = family === "read" ? "files" : family === SRCH ? "searches" : "pages"
  const verb = family === "legacy" ? `${n} ${toolVerb(items[0]?.u ?? "", false).toLowerCase()}s` : at < 0 ? `${family === "read" ? "Read " + n : n} ${word}` : `${toolVerb(items[at]!.u, true)} ${at + 1} of ${n} ${word}`
  if (family === "legacy") return [verb, `${verb}: ${items[0]?.g ?? ""}`]
  let names = "", bad = 0, ms = 0
  for (let i = 0; i < n; i++) {
    const row = items[i]!
    if (i < 2) names += (names ? ", " : "") + (family === "read" ? row.g.slice(row.g.lastIndexOf("/") + 1) : row.g)
    if (row.s === ERR) bad++
    ms += row.ms ?? 0
  }
  return [verb, `${verb}: ${names}${n > 2 ? ` +${n - 2}` : ""}${bad ? `, ${bad} failed` : ""}${ms ? `, ${formatMs(ms)}` : ""}`]
}
export function groupItems(rows: ToolRow[], legacy = false): Grouped[] {
  const out: Grouped[] = []
  let prevKey = ""
  for (const row of rows) {
    if (row.u === "todoread") continue
    const prev = out.at(-1)
    if (prev?.k === TOOL && prev.u === "todowrite" && row.u === "todowrite") { out[out.length - 1] = { ...row, k: TOOL }; prevKey = ""; continue }
    const key = legacy ? leg(row) : (toolFamily(row.u) || "")
    if (!prev || !key || key !== prevKey) { out.push({ ...row, k: TOOL }); prevKey = key; continue }
    const items = prev.k === TOOL ? [prev, row] : [...prev.items, row]
    const fam = legacy ? "legacy" : (toolFamily(row.u) || "legacy")
    const [verb, name] = label(fam, items)
    out[out.length - 1] = { k: GRP, id: `g-${items[0]!.id}`, family: fam, verb, name, items }
    prevKey = key
  }
  return out
}
