const LIST_RE = /^([-*]|\d+\.)\s+/

export function parseInlineMarkdown(text: string) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).filter(Boolean).map((part) =>
    part.length > 1 && part.startsWith("`") && part.endsWith("`") ? { kind: "code", text: part.slice(1, -1) }
      : part.length > 3 && part.startsWith("**") && part.endsWith("**") ? { kind: "bold", text: part.slice(2, -2) }
        : { kind: "text", text: part })
}

export function parseMarkdownBlocks(input: string) {
  const blocks: { kind: string; text?: string; items?: string[] }[] = []
  let code: string[] | null = null, open = false
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim(), prev = blocks.at(-1)
    if (code && !line.startsWith("```")) { code.push(raw); continue }
    if (code || line.startsWith("```")) {
      if (code) blocks.push({ kind: "code", text: code.join("\n") })
      code = code ? null : []
    } else if (!line) open = false
    else if (/^#{1,6}\s/.test(line)) { blocks.push({ kind: "heading", text: line.replace(/^#+\s+/, "") }); open = false }
    else if (LIST_RE.test(line)) {
      if (prev?.kind !== "list" || !open) blocks.push({ kind: "list", items: [] })
      blocks.at(-1)!.items!.push(line.replace(LIST_RE, ""))
      open = true
    } else {
      if (open && prev?.kind === "paragraph") prev.text += " " + line
      else blocks.push({ kind: "paragraph", text: line })
      open = true
    }
  }
  if (code) blocks.push({ kind: "code", text: code.join("\n") })
  return blocks
}
