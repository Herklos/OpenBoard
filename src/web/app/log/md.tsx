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
    if (part.kind !== TEXT) { out.push(h(part.kind, { key: id }, part.text)); continue }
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

const fence = (row: string) => row.startsWith("```")
export function Markdown(text: string, caret?: boolean, key?: string | number) {
  const lines = text.split(/\r?\n/)
  const out: ComponentChildren[] = []
  let i = 0
  const row = () => lines[i] ?? ""
  const take = (ok: (line: string) => boolean) => { const buf: string[] = []; while (i < lines.length && ok(row())) buf.push(lines[i++] ?? ""); return buf }
  while (i < lines.length) {
    const cur = row(), at = out.length
    if (!cur.trim()) i++
    else if (fence(cur)) {
      const lang = cur.slice(3).trim()
      i++
      const body = take((line) => !fence(line)).join("\n")
      if (fence(row())) i++
      out.push(block(lang || "Code", body, h("code", null, body), at))
    } else if (LIST.test(cur)) {
      const ordered = OL.test(cur)
      const items = take((line) => LIST.test(line) && OL.test(line) === ordered).map((line) => line.replace(LIST, ""))
      out.push(h(ordered ? "ol" : "ul", { key: at }, items.map((item, n) => h("li", { key: n }, rich(item, at + "" + n)))))
    } else if (HEAD.test(cur)) { out.push(h("p", { key: at, class: "h" }, rich(cur.replace(HEAD, ""), "" + at))); i++ }
    else out.push(h("p", { key: at }, rich(take((line) => !!line.trim() && !fence(line) && !LIST.test(line) && !HEAD.test(line)).join(" "), "" + at)))
  }
  if (caret) out.push(el(SP, "caret"))
  return h("div", { key, class: "md" }, out)
}
