import { h, type ComponentChildren } from "preact"
import { inlineParts } from "../model.ts"
import { block, el } from "./copy.ts"
import { HTTP_LINK, LINK_REL, LINK_TARGET } from "./md.ts"
import { SP, TEXT } from "./tools.ts"

const LIST = /^\s*(?:[-*]|\d+\.)\s+/
const OL = /^\s*\d+\./
const HEAD = /^#{1,6}\s/

function rich(text: string, key: string): ComponentChildren[] {
  const out: ComponentChildren[] = []
  let n = 0
  for (const part of inlineParts(text)) {
    const id = `${key}${n++}`
    if (part.kind !== TEXT) { out.push(h(part.kind === "code" ? "code" : part.kind === "strong" ? "strong" : "em", { key: id }, part.text)); continue }
    let last = 0
    for (const match of part.text.matchAll(HTTP_LINK)) {
      const at = match.index ?? 0
      if (at > last) out.push(part.text.slice(last, at))
      out.push(h("a", { key: id + at, href: match[0], target: LINK_TARGET, rel: LINK_REL }, match[0]))
      last = at + match[0].length
    }
    if (last < part.text.length) out.push(part.text.slice(last))
  }
  return out
}

export function Markdown(props: { text: string; caret?: boolean }) {
  const lines = props.text.split(/\r?\n/)
  const out: ComponentChildren[] = []
  let i = 0
  const at = () => lines[i] ?? ""
  const take = (ok: (row: string) => boolean) => { const buf: string[] = []; while (i < lines.length && ok(at())) buf.push(at()), i++; return buf }
  while (i < lines.length) {
    const row = at()
    const key = out.length
    if (row.startsWith("```")) {
      const lang = row.slice(3).trim()
      i++
      const text = take((item) => !item.startsWith("```")).join("\n")
      if (at().startsWith("```")) i++
      out.push(block(lang || "Code", text, h("code", null, text), key))
    } else if (LIST.test(row)) {
      const ordered = OL.test(row)
      const items = take((item) => LIST.test(item) && OL.test(item) === ordered).map((item) => item.replace(LIST, ""))
      out.push(h(ordered ? "ol" : "ul", { key }, items.map((item, n) => h("li", { key: n }, rich(item, String(key) + n)))))
    } else if (!row.trim()) i++
    else if (HEAD.test(row)) { out.push(h("p", { key, class: "h" }, rich(row.replace(HEAD, ""), String(key)))); i++ }
    else out.push(h("p", { key }, rich(take((item) => !!item.trim() && !item.startsWith("```") && !LIST.test(item) && !HEAD.test(item)).join(" "), String(key))))
  }
  if (props.caret) out.push(el(SP, "caret"))
  return el("div", "md", out)
}
