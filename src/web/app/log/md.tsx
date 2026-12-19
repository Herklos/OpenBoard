import { h, type ComponentChildren } from "preact"

export function Markdown(props: { text: string; caret?: boolean }) {
  const rows = props.text.split("\n")
  const out: ComponentChildren[] = []
  let i = 0
  while (i < rows.length) {
    const row = rows[i] ?? ""
    if (row.startsWith("```")) {
      const buf: string[] = []
      while (rows[++i] && !rows[i]!.startsWith("```")) buf.push(rows[i]!)
      i++
      out.push(h("pre", { key: out.length }, h("code", null, buf.join("\n"))))
    } else if (row.startsWith("- ")) {
      const items: string[] = []
      while (rows[i]?.startsWith("- ")) items.push(rows[i++]!.slice(2))
      out.push(h("ul", { key: out.length }, items.map((text, n) => h("li", { key: n }, text))))
    } else if (row.startsWith("#")) {
      out.push(h("p", { class: "h", key: out.length }, row.replace(/^#+\s/, "")))
      i++
    } else if (!row.trim()) i++
    else {
      const buf: string[] = []
      while (rows[i] && rows[i]!.trim() && !rows[i]!.startsWith("```") && !rows[i]!.startsWith("#") && !rows[i]!.startsWith("- ")) buf.push(rows[i++]!)
      out.push(h("p", { key: out.length }, buf.join(" ")))
    }
  }
  return h("div", { class: "md" }, out)
}
