import { h, type ComponentChildren } from "preact"
import { block, el } from "./copy.ts"
import { LOG_CAP, LOG_CUT, type LogPart, type ThinkPart } from "./log-state.ts"
import { Markdown } from "./md.ts"
import { logHref, openLog } from "../route.ts"
import { AX, BTN, CHEV, DIV, DONE, ERR, FAIL, formatMs, groupItems, GRP, liveMs, RUN, SP, splitTarget, STOP, TEXT, THINK, TOOL, toolTail, toolVerb, type ToolRow } from "./tools.ts"
const AH = { "aria-hidden": "true" }
const CHILD = /^[A-Za-z0-9_-]{1,100}$/
const vh = (text: string) => h(SP, { class: "vh" }, text)
const mark = (name: string, spin?: boolean) => h(SP, { class: spin ? "spin" : name === CHEV ? CHEV : "tc-ic", ...AH }, spin ? null : name === CHEV ? "›" : name === "alert" ? "!" : "•")
const diffBody = (text: string) => text.split("\n").flatMap((line, i) => [i ? "\n" : "", line[1] !== line[0] && "+-".includes(line[0] ?? "") ? vh(line[0]! < "," ? "added: " : "removed: ") : "", line])
const blk = (label: string, text?: string) => text ? block(label, text, label === "Diff" ? diffBody(text) : undefined) : null
const tone = (status: string) => status === ERR || status === RUN ? status : DONE
const icOf = (status: string) => mark(status === RUN ? "spin" : status === ERR ? "alert" : DONE, status === RUN)
const ctl = (dom: string, key: string, on: boolean, go: (id: string, tail?: boolean) => void, cls: string, tail: boolean, ...kids: ComponentChildren[]) => h(BTN, { class: cls, [AX]: "" + on, "aria-controls": dom, onClick: () => go(key, tail) }, ...kids)
const bit = (cls: string, text?: string) => text ? el(SP, cls, vh(", "), text) : null
const face = (row: ToolRow, now?: number) => {
  const verb = toolVerb(row.u, row.s === RUN), target = row.g || row.title || "", cut = splitTarget(target)
  const state = row.s === ERR ? FAIL : row.s === STOP ? STOP : row.s === RUN ? RUN : DONE
  const ms = liveMs(row.ms, row.t0, now, row.s === RUN)
  return h(SP, null, verb, verb && target ? " " : "", target ? h(SP, { class: "tgt" }, cut.dir && el(SP, "dir", cut.dir), cut.base && el(SP, "base", cut.base)) : null, bit("mu", row.meta), bit("du", ms !== undefined && row.s !== STOP ? formatMs(ms) : ""), row.s === STOP ? h(SP, AH, " " + STOP) : null, vh(", " + state))
}
const todoList = (input: string) => h("ul", { class: "todos" }, input.split("\n").filter(Boolean).map((line, i) => h("li", { key: i }, /^done\b/i.test(line.trim()) ? "☑ " : "☐ ", line)))
const canOpen = (row: ToolRow) => !!(row.input || row.cmd || row.output || row.diff || row.err || row.child || row.secret || row.c)

function rowView(row: ToolRow, open: boolean, toggle: (id: string, tail?: boolean) => void, end: boolean, now?: number) {
  const extra = canOpen(row)
  const pid = `p-${row.id}`
  const note = toolTail(row)
  const head = extra ? ctl(pid, row.id, open, toggle, "tc-row", end, icOf(row.s), face(row, now), mark(CHEV)) : el(DIV, "tc-row", icOf(row.s), face(row, now))
  const todos = row.u === "todowrite" && row.input ? todoList(row.input) : null
  const panel = !extra ? null : h(DIV, { id: pid, class: "pn", hidden: !open }, [
    blk("Command", row.cmd || (row.u === "bash" ? row.g : "")),
    todos ?? blk("Input", row.input),
    blk("Diff", row.diff),
    blk("Output", row.output),
    blk("Error", row.err),
    note ? el("p", "sln", note) : null,
  ])
  const childId = row.child && CHILD.test(row.child) ? row.child : ""
  const child = childId ? h("a", { class: "linkish", href: logHref(childId), onClick: (event: Event) => { event.preventDefault(); openLog(childId, undefined, event.currentTarget) } }, "View log") : null
  return h(DIV, { class: "tc", key: row.id, "data-st": tone(row.s) }, head, child, row.err ? el("p", "er", row.err) : null, panel)
}

function thinkView(part: ThinkPart, open: boolean, toggle: (id: string, tail?: boolean) => void, end: boolean, now?: number) {
  const ms = liveMs(part.ms, part.t0, now, !part.end) ?? part.ms
  const label = `${part.end ? "Thought for" : "Thinking…"} ${formatMs(ms)}`
  const id = `r-${part.id}`
  if (!part.end || !part.x) return h("p", { class: "tr", key: part.id }, el(SP, "tl", label))
  const preview = !open && part.x.trim() ? h(SP, { class: "tp", ...AH }, " · " + part.x.replace(/\s+/g, " ").trim().slice(0, 140)) : null
  return h(DIV, { key: part.id }, ctl(id, part.id, open, toggle, "tr", end, mark(CHEV), el(SP, "tl", label), preview), h(DIV, { id, class: "tb", hidden: !open }, part.x, open && part.c ? el("p", "sln", "Thinking clipped at 8 KB.") : null))
}

export function LogBlocks(parts: LogPart[], legacy: boolean, _output: boolean, open: ReadonlySet<string>, onToggle: (id: string, tail?: boolean) => void, now?: number) {
  const out: ComponentChildren[] = []
  const tools: ToolRow[] = []
  let at = 0
  let last = ""
  for (let i = parts.length - 1; i >= 0 && !last; i--) if (parts[i]!.k !== "cap") last = parts[i]!.id
  const flush = (end: boolean) => {
    const rows = groupItems(tools.splice(0), legacy)
    if (!rows.length) return
    out.push(h(DIV, { class: "run", key: `r${at++}` }, rows.map((item) => {
      if (item.k !== GRP) return rowView(item, open.has(item.id), onToggle, end && item.id === last, now)
      const gid = item.id, shown = open.has(gid), bad = item.items.some((row) => row.s === ERR)
      const endG = end && item.items.some((row) => row.id === last)
      const st = bad ? ERR : item.items.some((row) => row.s === RUN) ? RUN : DONE
      const pid = "p-" + gid
      return h(DIV, { class: "g", key: gid, "data-st": st }, ctl(pid, gid, shown, onToggle, "tc-row", endG, icOf(st), item.name, mark(CHEV)), bad && !shown ? el("p", "er", item.items.find((row) => row.err)?.err ?? "1 failed") : null, h(DIV, { id: pid, hidden: !shown }, shown ? item.items.map((row) => rowView(row, open.has(row.id), onToggle, endG, now)) : null))
    })))
  }
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (part.k === TOOL) { tools.push(part); continue }
    flush(!parts.slice(i).some((item) => item.k !== "cap"))
    if (part.k === "cap") out.push(el("p", "sln", LOG_CAP))
    else if (part.k === TEXT) { out.push(Markdown(part.x, !part.end, part.id)); if (part.c && part.x.length <= 200) out.push(el("p", "sln", LOG_CUT)) }
    else out.push(part.k === THINK ? thinkView(part, open.has(part.id), onToggle, part.id === last, now) : h("p", { class: "ms", key: part.id }, part.x))
  }
  flush(true)
  return el(DIV, "slg", out)
}
