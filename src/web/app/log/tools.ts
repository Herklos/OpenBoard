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
export function iconKey(tool: string): string {
  return tool.startsWith("board_") ? "board" : "activity"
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
export function formatMs(ms: number): string {
  const n = Math.max(0, ms)
  const sec = n < 1e4 ? Math.max(1, Math.round(n / 100)) / 10 : Math.round(n / 1e3)
  return n < 6e4 ? sec + "s" : Math.floor(sec / 60) + "m " + String(sec % 60).padStart(2, "0") + "s"
}
function pick(input: string | undefined, key: string): string {
  return input ? (new RegExp(`(?:^|\\n)\\s*${key}\\s*[:=]\\s*(.+)`, "i").exec(input)?.[1]?.trim() ?? "") : ""
}
export function milestoneText(tool: string, fields: { target?: string; title?: string; input?: string; status?: string }): string {
  if (!tool.startsWith("board_") || fields.status === ERR) return ""
  const card = /\b([A-Z]+-\d+)\b/.exec(`${fields.target ?? ""}\n${fields.title ?? ""}\n${fields.input ?? ""}`)?.[1] ?? fields.target ?? ""
  const name = tool.slice(6)
  if (name === "claim") { const step = pick(fields.input, "step") || fields.title || ""; return `Claimed ${card}${step ? ` · step ${step}` : ""}` }
  if (name === "submit") return `Submitted ${card} for review`
  if (name === "hold" || name === "note") return `Asked a question on ${card}`
  if (name === "block") return `Held ${card}: ${pick(fields.input, "reason") || fields.title || ""}`.trim()
  const label = fields.title || name.replaceAll("_", " ")
  return card ? `${label} ${card}` : label
}
export function accessName(row: { tool: string; status: string; target: string; meta?: string; ms?: number; exit?: number }): string {
  const meta = row.meta || (row.status === ERR && row.exit !== undefined ? `exit ${row.exit}` : "")
  const state = row.status === ERR ? FAIL : row.status === STOP ? STOP : row.status === RUN ? RUN : DONE
  return [[toolVerb(row.tool, row.status === RUN), row.target].filter(Boolean).join(" "), meta, row.ms !== undefined && row.status !== STOP ? formatMs(row.ms) : "", state].filter(Boolean).join(", ")
}
const noun = (family: string) => family === "read" ? "files" : family === SRCH ? "searches" : "pages"
function verbOf(family: string, items: ToolRow[]): string {
  const running = items.find((row) => row.status === RUN)
  const word = noun(family)
  const n = items.length
  return running ? `${toolVerb(running.tool, true)} ${items.indexOf(running) + 1} of ${n} ${word}` : family === "read" ? `Read ${n} ${word}` : `${n} ${word}`
}
function leaf(target: string): string {
  const cut = target.lastIndexOf("/")
  return cut < 0 ? target : target.slice(cut + 1)
}
export function groupItems(rows: ToolRow[], legacy = false): Grouped[] {
  return pack(rows, legacy).map((item) => {
    if (item.kind !== "group") return item
    if (item.family === "legacy") return { ...item, name: `${item.verb}: ${item.items[0]?.target ?? ""}` }
    const names = item.items.slice(0, 2).map((row) => item.family === "read" ? leaf(row.target) : row.target).join(", ")
    const extra = item.items.length > 2 ? ` +${item.items.length - 2}` : ""
    const failed = item.items.filter((row) => row.status === ERR).length
    const ms = item.items.reduce((sum, row) => sum + (row.ms ?? 0), 0)
    const name = [`${item.verb}: ${names}${extra}`, failed ? `${failed} failed` : "", ms ? formatMs(ms) : ""].filter(Boolean).join(", ")
    return { ...item, name }
  })
}
const leg = (row: { tool: string; target: string }) => `${row.tool}\n${row.target}`
export function pack(rows: ToolRow[], legacy = false): Grouped[] {
  const out: Grouped[] = []
  const sig = (row: ToolRow) => toolFamily(row.tool) || (legacy ? leg(row) : "")
  for (const row of rows) {
    if (row.tool === "todoread") continue
    const prev = out.at(-1)
    if (prev?.kind === TOOL && prev.tool === "todowrite" && row.tool === "todowrite") { out[out.length - 1] = { ...row, kind: TOOL }; continue }
    const key = sig(row)
    const prevKey = !prev ? "" : prev.kind === GRP ? prev.family === "legacy" ? leg(prev.items[0]!) : prev.family : sig(prev)
    if (!key || key !== prevKey || !prev) { out.push({ ...row, kind: TOOL }); continue }
    const items = prev.kind === TOOL ? [prev, row] : [...prev.items, row]
    const family = toolFamily(row.tool)
    out[out.length - 1] = { kind: GRP, id: `g-${items[0]!.id}`, family: family || "legacy", verb: family ? verbOf(family, items) : `${items.length} ${toolVerb(row.tool, false).toLowerCase()}s`, items }
  }
  return out
}
