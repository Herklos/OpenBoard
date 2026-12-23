export type InlineToken = { kind: "text" | "code" | "bold" | "italic"; text: string }
export type MarkdownBlock =
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph" | "code"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }

const INLINE_RE = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*/g
const LIST_RE = /^([-*]|\d+\.)\s+/

export function parseInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  let last = 0
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0
    if (idx > last) tokens.push({ kind: "text", text: text.slice(last, idx) })
    tokens.push(m[1] !== undefined ? { kind: "code", text: m[1] } : m[2] !== undefined ? { kind: "bold", text: m[2] } : { kind: "italic", text: m[3]! })
    last = idx + m[0].length
  }
  if (last < text.length) tokens.push({ kind: "text", text: text.slice(last) })
  return tokens
}

export function parseMarkdownBlocks(input: string): MarkdownBlock[] {
  const lines = input.replace(/\r\n?/g, "\n").split("\n")
  const blocks: MarkdownBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!.trim()
    if (!line) { i++; continue }
    if (line.startsWith("```")) {
      const code: string[] = []
      for (i++; i < lines.length && !lines[i]!.trim().startsWith("```"); i++) code.push(lines[i]!)
      i++
      blocks.push({ kind: "code", text: code.join("\n") })
      continue
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]!.trim() })
      i++
      continue
    }
    const item = line.match(LIST_RE)
    if (item) {
      const ordered = item[1]!.length > 1, items: string[] = []
      for (; i < lines.length; i++) {
        const next = lines[i]!.trim().match(LIST_RE)
        if (!next || (next[1]!.length > 1) !== ordered) break
        items.push(lines[i]!.trim().slice(next[0].length))
      }
      blocks.push({ kind: "list", ordered, items })
      continue
    }
    const para: string[] = []
    for (; i < lines.length; i++) {
      const next = lines[i]!.trim()
      if (!next || next.startsWith("```") || /^#{1,3}\s/.test(next) || LIST_RE.test(next)) break
      para.push(next)
    }
    blocks.push({ kind: "paragraph", text: para.join(" ") })
  }
  return blocks
}

