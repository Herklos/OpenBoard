import { h, type ComponentChildren } from "preact"
import { block, el } from "./copy.ts"
import { LOG_CUT, type LogPart, type ThinkPart } from "./log-state.ts"
import { Markdown } from "./md.tsx"
import { logHref, openLog } from "./open.ts"
import { AX, BTN, CHEV, DIV, DONE, ERR, FAIL, formatMs, groupItems, GRP, liveMs, RUN, SP, STOP, TEXT, THINK, TOOL, toolHeld, toolTail, toolVerb, type ToolRow } from "./tools.ts"

const yes = (v: boolean) => v ? "true" : "false"
const ah = { "aria-hidden": "true" }
const mark = (name: string, spin?: boolean) => spin ? h(SP, { class: "spin", ...ah }) : h(SP, { class: name === CHEV ? CHEV : "tc-ic", ...ah }, name === CHEV ? "›" : name === "alert" ? "!" : "•")
const blk = (label: string, text?: string) => text ? block(label, text) : null
const tone = (status: string) => status === ERR || status === RUN ? status : DONE
const icOf = (status: string) => mark(status === RUN ? "spin" : status === ERR ? "alert" : DONE, status === RUN)
const ctl = (dom: string, key: string, on: boolean, go: (id: string) => void, cls: string, ...kids: ComponentChildren[]) => h(BTN, { class: cls, [AX]: yes(on), "aria-controls": dom, onClick: () => go(key) }, ...kids)
const vh = (text: string) => h(SP, { class: "vh" }, text)
const face = (row: ToolRow) => {
  const verb = toolVerb(row.u, row.s === RUN)
  const cut = row.g.lastIndexOf("/")
  const dir = cut < 0 ? "" : row.g.slice(0, cut + 1)
  const base = row.g.slice(cut + 1)
  const bits = [row.meta ?? "", row.ms !== undefined && row.s !== STOP ? formatMs(row.ms) : ""].filter(Boolean)
  return h(SP, null, verb, verb && row.g ? " " : "", dir && h(SP, { class: "dir" }, dir), base && h(SP, { class: "base" }, base), bits.length ? h(SP, { class: "du" }, bits.map((bit) => [vh(", "), bit])) : null, row.s === STOP ? h(SP, ah, " " + STOP) : null, vh(", " + (row.s === ERR ? FAIL : row.s === STOP ? STOP : row.s === RUN ? RUN : DONE)))
}

function rowView(row: ToolRow, open: boolean, toggle: (id: string) => void, output: boolean, legacy: boolean) {
  const held = toolHeld(row)
  const extra = output && !legacy && !!(row.output || row.input || row.diff || row.u === "bash" || held)
  const pid = `p-${row.id}`
  const head = extra
    ? ctl(pid, row.id, open, toggle, "tc-row", icOf(row.s), face(row), mark(CHEV))
    : el(DIV, "tc-row", icOf(row.s), face(row))
  const tail = toolTail(row)
  const panel = extra ? h(DIV, { id: pid, class: "pn", hidden: !open }, row.u === "bash" ? blk("Command", row.cmd || row.g) : null, blk("Input", row.input), blk("Diff", row.diff), blk("Output", row.output), tail ? el("p", "sln", tail) : null) : null
  const child = row.child ? h("a", { class: "linkish", href: logHref(row.child), onClick: (event: Event) => { event.preventDefault(); openLog(row.child!) } }, "View log") : null
  return h(DIV, { class: "tc", key: row.id, "data-st": tone(row.s) }, head, child, row.err ? el("p", "er", row.err) : null, panel)
}

function thinkView(part: ThinkPart, open: boolean, toggle: (id: string) => void, now?: number) {
  const label = `${part.end ? "Thought for" : "Thinking…"} ${formatMs(liveMs(part.ms, part.t0, now, !part.end) ?? 0)}`
  const id = `r-${part.id}`
  const preview = !open && part.x.trim() ? h(SP, { class: "tp", ...ah }, " · " + part.x.replace(/\s+/g, " ").trim().slice(0, 140)) : null
  const head = [mark(CHEV), el(SP, "tl", label), preview]
  const panel = h(DIV, { id, class: "tb", hidden: !open }, part.x, open && part.c ? el("p", "sln", "Thinking clipped at 8 KB.") : null)
  return part.x ? h(DIV, { key: part.id }, ctl(id, part.id, open, toggle, "tr", head), panel) : h("p", { class: "tr", key: part.id }, head)
}

export function LogBlocks(props: { parts: LogPart[]; legacy: boolean; output: boolean; open: ReadonlySet<string>; onToggle: (id: string) => void; now?: number }) {
  const out: ComponentChildren[] = []
  const tools: ToolRow[] = []
  const { legacy, output, open, onToggle } = props
  const flush = () => {
    for (const item of groupItems(tools.splice(0).map((row) => { const ms = liveMs(row.ms, row.t0, props.now, row.s === RUN); return ms === row.ms ? row : { ...row, ms } }), legacy)) {
      if (item.k !== GRP) { out.push(rowView(item, open.has(item.id), onToggle, output, legacy)); continue }
      const run = item.items.some((row) => row.s === RUN)
      const bad = item.items.some((row) => row.s === ERR)
      const shown = open.has(item.id)
      const err = item.items.find((row) => row.err)?.err ?? "1 failed"
      const st = bad ? ERR : run ? RUN : DONE
      const gid = `p-${item.id}`
      const rest = item.name ? item.name.slice(item.verb.length) : ""
      out.push(h(DIV, { class: "g", key: item.id, "data-st": st }, ctl(gid, item.id, shown, onToggle, "tc-row", icOf(st), item.verb, mark(CHEV)), rest ? el(SP, "sln", rest) : null, bad && !shown ? el("p", "er", err) : null, h(DIV, { id: gid, hidden: !shown }, shown ? item.items.map((row) => rowView(row, open.has(row.id), onToggle, output, legacy)) : null)))
    }
  }
  for (const part of props.parts) {
    if (part.k === TOOL) { tools.push(part); continue }
    flush()
    if (part.k === "cap") continue
    if (part.k === TEXT) {
      out.push(h(Markdown, { key: part.id, text: part.x, caret: !part.end }))
      if (legacy) out.push(el("p", "sln", LOG_CUT))
    } else out.push(part.k === THINK ? thinkView(part, open.has(part.id), onToggle, props.now) : h("p", { class: "ms", key: part.id }, part.x))
  }
  flush()
  return el(DIV, "slg", out)
}
