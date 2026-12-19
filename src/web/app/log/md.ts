export type MdBlock =
  | { type: "p"; text: string }
  | { type: "h"; text: string }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[] }
  | { type: "code"; lang: string; text: string }

const LIST = /^\s*(?:[-*]|\d+\.)\s+/
export const HTTP_LINK = /https?:\/\/[^\s)]+/g
export const LINK_TARGET = "_blank"
export const LINK_REL = "noopener noreferrer"
const HEAD = /^#{1,6}\s/

export function mdBlocks(src: string): MdBlock[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n")
  const out: MdBlock[] = []
  let i = 0
  const at = () => lines[i] ?? ""
  while (i < lines.length) {
    const row = at()
    if (row.startsWith("```")) {
      const lang = row.slice(3).trim()
      const buf: string[] = []
      for (i++; i < lines.length && !at().startsWith("```"); i++) buf.push(at())
      i++
      out.push({ type: "code", lang, text: buf.join("\n") })
    } else if (LIST.test(row)) {
      const ordered = /^\s*\d+\./.test(row)
      const items: string[] = []
      while (LIST.test(at()) && /^\s*\d+\./.test(at()) === ordered) items.push(at().replace(LIST, "")), i++
      out.push({ type: ordered ? "ol" : "ul", items })
    } else if (!row.trim()) i++
    else if (HEAD.test(row)) { out.push({ type: "h", text: row.replace(HEAD, "") }); i++ }
    else {
      const buf: string[] = []
      while (i < lines.length && at().trim() && !at().startsWith("```") && !LIST.test(at()) && !HEAD.test(at())) buf.push(at()), i++
      out.push({ type: "p", text: buf.join(" ") })
    }
  }
  return out
}

export function linkHrefs(text: string): string[] {
  return [...text.matchAll(HTTP_LINK)].map((match) => match[0])
}
