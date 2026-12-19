import { h, type ComponentChildren } from "preact"
import type { LogLine, TranscriptHead } from "../../../session-log/types.ts"
import { inlineParts } from "../model.ts"
import { block, el } from "./copy.ts"


export type MdBlock =
  | { type: "p"; text: string }
  | { type: "h"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "code"; lang: string; text: string }

const LIST = /^\s*(?:[-*]|\d+\.)\s+/
export const HTTP_LINK = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s)]+/g
export const LINK_TARGET = "_blank"
export const LINK_REL = "noopener noreferrer"
const HEAD = /^#{1,6}\s/
const orderedLine = (row: string) => /^\s*\d+\./.test(row)
export function mdBlocks(src: string): MdBlock[] {
  const lines = src.split(/\r?\n/), out: MdBlock[] = [], n = lines.length
  let i = 0
  const rowAt = (at: number) => lines[at] ?? ""
  while (i < n) {
    const row = rowAt(i)
    if (row.startsWith("```")) {
      const lang = row.slice(3).trim(), buf: string[] = []
      for (i++; i < n && !rowAt(i).startsWith("```"); i++) buf.push(rowAt(i))
      i++
      out.push({ type: "code", lang, text: buf.join("\n") })
    } else if (LIST.test(row)) {
      const ordered = orderedLine(row), items: string[] = []
      while (LIST.test(rowAt(i)) && orderedLine(rowAt(i)) === ordered) items.push(rowAt(i).replace(LIST, "")), i++
      out.push({ type: ordered ? "ol" : "ul", items })
    } else if (!row.trim()) i++
    else if (HEAD.test(row)) out.push({ type: "h", text: row.replace(HEAD, "") }), i++
    else {
      const buf: string[] = []
      while (i < n && rowAt(i).trim() && !rowAt(i).startsWith("```") && !LIST.test(rowAt(i)) && !HEAD.test(rowAt(i))) buf.push(rowAt(i)), i++
      out.push({ type: "p", text: buf.join(" ") })
    }
  }
  return out
}

export function linkHrefs(text: string): string[] {
  return [...text.matchAll(HTTP_LINK)].map((match) => match[2] || match[0])
}

function rich(text: string, key: string): ComponentChildren[] {
  const out: ComponentChildren[] = []
  let n = 0
  for (const part of inlineParts(text)) {
    const id = `${key}${n++}`
    if (part.kind !== "text") { out.push(h(part.kind, { key: id }, part.text)); continue }
    let last = 0
    for (const match of part.text.matchAll(HTTP_LINK)) {
      const at = match.index ?? 0
      if (at > last) out.push(part.text.slice(last, at))
      out.push(h("a", { key: id + at, href: match[2] || match[0], target: LINK_TARGET, rel: LINK_REL }, match[1] || match[0]))
      last = at + match[0].length
    }
    if (last < part.text.length) out.push(part.text.slice(last))
  }
  return out
}

export function Markdown(text: string, caret?: boolean, key?: string | number) {
  const out: ComponentChildren[] = mdBlocks(text).map((item, at) => item.type === "code"
    ? block(item.lang || "Code", item.text, h("code", null, item.text), at)
    : item.type === "ul" || item.type === "ol"
      ? h(item.type, { key: at }, item.items.map((line, n) => h("li", { key: n }, rich(line, at + "" + n))))
      : h("p", { key: at, class: item.type === "h" ? "h" : undefined }, rich(item.text, "" + at)))
  if (caret) out.push(el("span", "caret"))
  return h("div", { key, class: "md" }, out)
}
