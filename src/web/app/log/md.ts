export type MdBlock =
  | { type: "p" | "h"; text: string }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "code"; lang: string; text: string }

const LIST = /^\s*(?:[-*]|\d+\.)\s+/

export function mdBlocks(src: string): MdBlock[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n")
  const out: MdBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ""
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim()
      const buf: string[] = []
      i += 1
      while (i < lines.length && !(lines[i] ?? "").startsWith("```")) { buf.push(lines[i] ?? ""); i += 1 }
      i += 1
      out.push({ type: "code", lang, text: buf.join("\n") })
      continue
    }
    if (LIST.test(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const items: string[] = []
      while (i < lines.length && LIST.test(lines[i] ?? "")) { items.push((lines[i] ?? "").replace(LIST, "")); i += 1 }
      out.push({ type: ordered ? "ol" : "ul", items })
      continue
    }
    if (!line.trim()) { i += 1; continue }
    if (/^#{1,6}\s/.test(line)) {
      out.push({ type: "h", text: line.replace(/^#+\s/, "") })
      i += 1
      continue
    }
    const buf: string[] = []
    while (i < lines.length && (lines[i] ?? "").trim() && !(lines[i] ?? "").startsWith("```") && !LIST.test(lines[i] ?? "") && !/^#{1,6}\s/.test(lines[i] ?? "")) { buf.push(lines[i] ?? ""); i += 1 }
    out.push({ type: "p", text: buf.join(" ") })
  }
  return out
}

export function linkHrefs(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s)]+/g)].map((match) => match[0])
}
