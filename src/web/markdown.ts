export function inlineMarkdown(text: string, links = false): string {
  return text.replace(/&lt;[^\n]*?&gt;|(!?)\[([^\]\n]+)\]\(([^\s()]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*/g,
    (literal, image, label, href, code, bold) => {
      if (code) return `<code>${code}</code>`
      if (bold) return `<strong>${bold}</strong>`
      if (!links || image || !href || !/^https?:\/\//i.test(href)) return literal
      const url = URL.parse(href)
      return url ? `<a href="${href}" target="_blank" rel="noopener">${label} (${url.hostname})</a>` : literal
    })
}

export function markdown(text: string): string {
  const lines = text.split("\n")
  const bullet = /^( *)(-|\d+\.) +(.+)$/
  let i = 0
  function list(indent: number, nested = false): string {
    const tag = lines[i]!.trimStart().startsWith("-") ? "ul" : "ol"
    let items = ""
    for (let match; (match = bullet.exec(lines[i] ?? ""));) {
      if (!(nested && match[1]!.length > indent) && (match[1]!.length !== indent || (match[2] === "-") !== (tag === "ul"))) break
      i++
      const next = bullet.exec(lines[i] ?? "")
      const sub = !nested && next && next[1]!.length > indent ? list(next[1]!.length, true) : ""
      items += `<li>${inlineMarkdown(match[3]!)}${sub}</li>`
    }
    return `<${tag}>${items}</${tag}>`
  }
  let html = ""
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    if (/^```/.test(line)) {
      const start = ++i
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) i++
      html += `<pre><code>${lines.slice(start, i++).join("\n")}</code></pre>`
      continue
    }
    const match = bullet.exec(line)
    if (match) { html += list(match[1]!.length); continue }
    const heading = /^#{1,6} +(.+)$/.exec(line)
    if (heading) {
      html += `<p><strong>${inlineMarkdown(heading[1]!)}</strong></p>`
      i++
      continue
    }
    const start = i++
    while (lines[i]?.trim() && !bullet.test(lines[i]!) && !/^(?:```|#{1,6} +)/.test(lines[i]!)) i++
    const paragraph = lines.slice(start, i).join("\n")
    html += `<p>${line.includes("|") ? paragraph : inlineMarkdown(paragraph, true)}</p>`
  }
  return html
}
