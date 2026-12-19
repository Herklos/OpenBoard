import { h, type ComponentChildren } from "preact"
import { inlineParts } from "../model.ts"
import { copyText } from "./copy.ts"
import { HTTP_LINK, LINK_REL, LINK_TARGET, mdBlocks, type MdBlock } from "./md.ts"

function rich(text: string, key: string): ComponentChildren[] {
  const out: ComponentChildren[] = []
  let n = 0
  for (const part of inlineParts(text)) {
    const id = `${key}${n++}`
    if (part.kind === "code") out.push(h("code", { key: id }, part.text))
    else if (part.kind === "strong") out.push(h("strong", { key: id }, part.text))
    else if (part.kind === "em") out.push(h("em", { key: id }, part.text))
    else {
      let last = 0
      for (const match of part.text.matchAll(HTTP_LINK)) {
        const at = match.index ?? 0
        if (at > last) out.push(part.text.slice(last, at))
        out.push(h("a", { key: id + at, href: match[0], target: LINK_TARGET, rel: LINK_REL }, match[0]))
        last = at + match[0].length
      }
      if (last < part.text.length) out.push(part.text.slice(last))
    }
  }
  return out
}

function node(block: MdBlock, key: string) {
  if (block.type === "code") {
    const text = block.text
    return h("div", { class: "blk", key },
      h("div", { class: "bh" }, block.lang || "Code", h("button", { type: "button", class: "copy", onClick: () => { void copyText(text, "Copied.") } }, "Copy")),
      h("pre", null, h("code", null, text)))
  }
  if (block.type === "ul" || block.type === "ol") return h(block.type, { key }, block.items.map((item, n) => h("li", { key: n }, rich(item, key + n))))
  return h("p", { key, class: block.type === "h" ? "h" : undefined }, rich(block.text, key))
}

export function Markdown(props: { text: string; caret?: boolean }) {
  const out: ComponentChildren[] = mdBlocks(props.text).map((block, index) => node(block, String(index)))
  if (props.caret) out.push(h("span", { class: "caret" }))
  return h("div", { class: "md" }, out)
}
