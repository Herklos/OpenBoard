import { h, type ComponentChildren } from "preact"
import { inlineParts } from "../model.ts"

const LIST = /^\s*(?:[-*]|\d+\.)\s+/
const HEAD = /^#{1,6}\s/

const link = (href: string) => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, href)

function bits(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = []
  for (const part of inlineParts(text)) {
    if (part.kind !== "text") { out.push(h(part.kind === "code" ? "code" : part.kind === "strong" ? "strong" : "em", null, part.text)); continue }
    for (const seg of part.text.split(/(https?:\/\/[^\s)]+)/)) {
      if (seg) out.push(/^https?:\/\//.test(seg) ? link(seg) : seg)
    }
  }
  return out
}

export function Markdown(props: { text: string; caret?: boolean }) {
  const src = props.text.replace(/\r\n/g, "\n").split("\n")
  const at = (n: number) => src[n] ?? ""
  const out: ComponentChildren[] = []
  const caret = props.caret ? h("i", { class: "caret", "aria-hidden": "true" }) : null
  const fence = (row: string) => row.startsWith("```")
  for (let i = 0; i < src.length;) {
    const row = at(i)
    if (fence(row)) {
      const lang = row.slice(3).trim() || "Code"
      const buf: string[] = []
      while (++i < src.length && !fence(at(i))) buf.push(at(i))
      i += 1
      out.push(h("div", { class: "blk", key: out.length }, h("div", { class: "bh" }, lang), h("pre", { tabIndex: 0, "aria-label": lang }, h("code", null, buf.join("\n")))))
      continue
    }
    if (LIST.test(row)) {
      const tag = /^\s*\d+\./.test(row) ? "ol" : "ul"
      const items: string[] = []
      while (LIST.test(at(i))) items.push(at(i++).replace(LIST, ""))
      out.push(h(tag, { key: out.length }, items.map((item, n) => h("li", { key: n }, bits(item)))))
      continue
    }
    if (!row.trim()) { i += 1; continue }
    if (HEAD.test(row)) { out.push(h("p", { class: "h", key: out.length }, bits(row.replace(HEAD, "")), ++i >= src.length ? caret : null)); continue }
    const buf: string[] = []
    while (i < src.length && at(i).trim() && !fence(at(i)) && !LIST.test(at(i)) && !HEAD.test(at(i))) buf.push(at(i++))
    out.push(h("p", { key: out.length }, bits(buf.join(" ")), i >= src.length ? caret : null))
  }
  return h("div", { class: "md" }, out)
}
