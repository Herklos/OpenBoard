import { h, type ComponentChildren } from "preact"
import { copyText } from "./copy.ts"
import type { LogPart, ThinkPart } from "./log-state.ts"
import { Markdown } from "./md.tsx"
import { formatMs, pack, toolFace, toolHeld, toolTail, type ToolRow } from "./tools.ts"

const b = "button"
const d = "div"
const yes = (v: boolean) => v ? "true" : "false"
const ah = { "aria-hidden": "true" }
const mark = (name: string, spin?: boolean) => spin ? h("span", { class: "spin", ...ah }) : h("span", { class: name === "chev" ? "chev" : "tc-ic", ...ah }, name === "chev" ? "›" : name === "alert" ? "!" : "•")
const blk = (label: string, text?: string) => text ? h(d, { class: "blk" }, h(d, { class: "bh" }, label, h(b, { type: b, class: "copy", onClick: () => { void copyText(text, "Copied.") } }, "Copy")), h("pre", null, text)) : null
const tone = (status: string) => status === "error" || status === "running" ? status : "done"

function rowView(row: ToolRow, open: boolean, toggle: (id: string) => void, output: boolean, legacy: boolean) {
  const held = toolHeld(row)
  const extra = output && !legacy && !!(row.output || row.input || row.diff || row.tool === "bash" || held)
  const ic = mark(row.status === "running" ? "spin" : row.status === "error" ? "alert" : "done", row.status === "running")
  const head = extra
    ? h(b, { class: "tc-row", "aria-expanded": yes(open), onClick: () => toggle(row.id) }, ic, toolFace(row), mark("chev"))
    : h(d, { class: "tc-row" }, ic, toolFace(row))
  const tail = toolTail(row)
  const command = row.input || row.target
  const panel = extra && open ? h(d, { class: "pn" }, row.tool === "bash" ? blk("Command", command) : null, blk("Input", row.input), blk("Diff", row.diff), blk("Output", row.output), tail ? h("p", { class: "sln" }, tail) : null) : null
  return h(d, { class: "tc", key: row.id, "data-st": tone(row.status) }, head, row.err ? h("p", { class: "er" }, row.err) : null, panel)
}

function thinkView(part: ThinkPart, open: boolean, toggle: (id: string) => void) {
  const label = `${part.end ? "Thought for" : "Thinking…"} ${formatMs(part.ms)}`
  if (!part.end || !part.text) return h("p", { class: "tr", key: part.id }, label)
  return h(d, { key: part.id }, h(b, { class: "tr", "aria-expanded": yes(open), onClick: () => toggle(part.id) }, h("span", { class: "tl" }, label)), open ? h(d, { class: "tb" }, part.text) : null)
}

export function LogBlocks(props: { parts: LogPart[]; legacy: boolean; output: boolean; open: ReadonlySet<string>; onToggle: (id: string) => void }) {
  const out: ComponentChildren[] = []
  const tools: ToolRow[] = []
  const { legacy, output, open, onToggle } = props
  const flush = () => {
    for (const item of pack(tools.splice(0), legacy)) {
      if (item.kind !== "group") { out.push(rowView(item, open.has(item.id), onToggle, output, legacy)); continue }
      const run = item.items.some((row) => row.status === "running")
      const bad = item.items.some((row) => row.status === "error")
      const shown = open.has(item.id)
      out.push(h(d, { class: "g", key: item.id, "data-st": bad ? "error" : run ? "running" : "done" }, h(b, { class: "tc-row", "aria-expanded": yes(shown), onClick: () => onToggle(item.id) }, mark(run ? "spin" : bad ? "alert" : "done", run), item.verb, mark("chev")), shown ? item.items.map((row) => rowView(row, open.has(row.id), onToggle, output, legacy)) : bad ? h("p", { class: "er" }, item.items.find((row) => row.err)?.err ?? "1 failed") : null))
    }
  }
  for (const part of props.parts) {
    if (part.kind === "tool") { tools.push(part); continue }
    flush()
    out.push(part.kind === "text" ? h(Markdown, { key: part.id, text: part.text, caret: !part.end }) : part.kind === "think" ? thinkView(part, open.has(part.id), onToggle) : h("p", { class: part.kind === "milestone" ? "ms" : "sln", key: part.id }, part.kind === "milestone" ? part.text : "Capped."))
  }
  flush()
  return h(d, { class: "slg" }, out)
}
