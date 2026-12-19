import { h, type ComponentChildren } from "preact"
import { block, el } from "./copy.ts"
import type { LogPart, ThinkPart } from "./log-state.ts"
import { Markdown } from "./md.tsx"
import { AX, BTN, CHEV, DIV, DONE, ERR, formatMs, groupItems, GRP, MILE, RUN, SP, TEXT, THINK, TOOL, toolFace, toolHeld, toolTail, type ToolRow } from "./tools.ts"

const yes = (v: boolean) => v ? "true" : "false"
const ah = { "aria-hidden": "true" }
const mark = (name: string, spin?: boolean) => spin ? h(SP, { class: "spin", ...ah }) : h(SP, { class: name === CHEV ? CHEV : "tc-ic", ...ah }, name === CHEV ? "›" : name === "alert" ? "!" : "•")
const blk = (label: string, text?: string) => text ? block(label, text) : null
const tone = (status: string) => status === ERR || status === RUN ? status : DONE
const icOf = (status: string) => mark(status === RUN ? "spin" : status === ERR ? "alert" : DONE, status === RUN)

function rowView(row: ToolRow, open: boolean, toggle: (id: string) => void, output: boolean, legacy: boolean) {
  const held = toolHeld(row)
  const extra = output && !legacy && !!(row.output || row.input || row.diff || row.tool === "bash" || held)
  const pid = `p-${row.id}`
  const head = extra
    ? h(BTN, { class: "tc-row", [AX]: yes(open), "aria-controls": pid, onClick: () => toggle(row.id) }, icOf(row.status), toolFace(row), mark(CHEV))
    : el(DIV, "tc-row", icOf(row.status), toolFace(row))
  const tail = toolTail(row)
  const panel = extra ? h(DIV, { id: pid, class: "pn", hidden: !open }, row.tool === "bash" ? blk("Command", row.cmd || row.target) : null, blk("Input", row.input), blk("Diff", row.diff), blk("Output", row.output), tail ? el("p", "sln", tail) : null) : null
  const child = row.child ? h("a", { class: "linkish", href: `#/?session=${encodeURIComponent(row.child)}` }, "View log") : null
  return h(DIV, { class: "tc", key: row.id, "data-st": tone(row.status) }, head, child, row.err ? el("p", "er", row.err) : null, panel)
}

function thinkView(part: ThinkPart, open: boolean, toggle: (id: string) => void) {
  const label = `${part.end ? "Thought for" : "Thinking…"} ${formatMs(part.ms)}`
  if (!part.end || !part.text) return h("p", { class: "tr", key: part.id }, label)
  const id = `r-${part.id}`
  return h(DIV, { key: part.id }, h(BTN, { class: "tr", [AX]: yes(open), "aria-controls": id, onClick: () => toggle(part.id) }, el(SP, "tl", label)), h(DIV, { id, class: "tb", hidden: !open }, part.text))
}

export function LogBlocks(props: { parts: LogPart[]; legacy: boolean; output: boolean; open: ReadonlySet<string>; onToggle: (id: string) => void }) {
  const out: ComponentChildren[] = []
  const tools: ToolRow[] = []
  const { legacy, output, open, onToggle } = props
  const flush = () => {
    for (const item of groupItems(tools.splice(0), legacy)) {
      if (item.kind !== GRP) { out.push(rowView(item, open.has(item.id), onToggle, output, legacy)); continue }
      const run = item.items.some((row) => row.status === RUN)
      const bad = item.items.some((row) => row.status === ERR)
      const shown = open.has(item.id)
      const err = item.items.find((row) => row.err)?.err ?? "1 failed"
      const st = bad ? ERR : run ? RUN : DONE
      const gid = `p-${item.id}`
      const rest = item.name ? item.name.slice(item.verb.length) : ""
      out.push(h(DIV, { class: "g", key: item.id, "data-st": st }, h(BTN, { class: "tc-row", [AX]: yes(shown), "aria-controls": gid, onClick: () => onToggle(item.id) }, icOf(st), item.verb, mark(CHEV)), rest ? el(SP, "sln", rest) : null, bad && !shown ? el("p", "er", err) : null, h(DIV, { id: gid, hidden: !shown }, shown ? item.items.map((row) => rowView(row, open.has(row.id), onToggle, output, legacy)) : null)))
    }
  }
  for (const part of props.parts) {
    if (part.kind === TOOL) { tools.push(part); continue }
    flush()
    out.push(part.kind === TEXT ? h(Markdown, { key: part.id, text: part.text, caret: !part.end }) : part.kind === THINK ? thinkView(part, open.has(part.id), onToggle) : h("p", { class: part.kind === MILE ? "ms" : "sln", key: part.id }, part.kind === MILE ? part.text : "Capped."))
  }
  flush()
  return el(DIV, "slg", out)
}
