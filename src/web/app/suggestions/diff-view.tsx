import { collapseLines, lineCounts, lineDiff, wordDiff } from "./diff.ts"
import type { Sug } from "./model.ts"
import { AH, Div, Spn } from "../log/dom.tsx"

const PRIOR_LABEL = ["fr", "om "].join("")
const TO_LABEL = "to "

function Prefix({ kind }: { kind: "del" | "add" | "prev" | "to" }) {
  const text = kind === "del" ? "removed: " : kind === "add" ? "added: " : kind === "prev" ? PRIOR_LABEL : TO_LABEL
  return <Spn class="vh">{text}</Spn>
}

export function WordDiff({ from, to }: { from: string; to: string }) {
  const parts = wordDiff(from, to)
  return (
    <p class="sug-body dw">
      {parts.map((part) => part.kind === "same" ? part.text : part.kind === "del"
        ? <del><Prefix kind="del" />{part.text}</del>
        : <ins><Prefix kind="add" />{part.text}</ins>)}
    </p>
  )
}

export function LineDiff({ from, to, max, tag }: { from: string; to: string; max?: number; tag?: string }) {
  const parts = lineDiff(from, to)
  const rows = collapseLines(parts)
  const counts = lineCounts(parts)
  return (
    <>
      <ol class="sug-body dl" aria-label={`Line changes: ${counts.added} added, ${counts.removed} removed`}>
        {rows.map((row) => row.type === "fold" ? (
          <li class="fold"><details><summary>Show {row.lines.length} unchanged lines</summary><ul>{row.lines.map((line) => <li class="ctx">{line}</li>)}</ul></details></li>
        ) : (
          <li class={row.kind === "add" ? "add" : row.kind === "del" ? "del" : "ctx"}>
            <Spn>
              {row.kind === "same" ? null : <Prefix kind={row.kind === "del" ? "del" : "add"} />}
              {row.text}
              {row.kind === "del" && tag ? <Spn class="tag">your {tag} edit</Spn> : null}
            </Spn>
          </li>
        ))}
      </ol>
      <Div class="dl-meta"><Spn>+{counts.added} −{counts.removed} lines</Spn>{max ? <Spn>{to.length.toLocaleString("en")} / {max.toLocaleString("en")}</Spn> : null}</Div>
    </>
  )
}

export function StageDiff({ from, to }: { from: string; to: string }) {
  return <p class="sug-body ba"><Spn class="vh">{PRIOR_LABEL}</Spn><del>{from || "Not set"}</del><Spn {...AH}> → </Spn><Spn class="vh">{TO_LABEL}</Spn><ins>{to || "Not set"}</ins></p>
}

export function NoteDiff({ from, to, title, date }: { from: string; to: string; title?: string; date?: string }) {
  const name = title || from.slice(0, 80)
  return (
    <Div class="sug-body note-rep">
      <p class="note-old">Replaces oldest note <del><Prefix kind="del" />{name}</del>{date ? ` · added ${date}` : ""}</p>
      <Div class="to"><b><Prefix kind="add" />{to.split("\n")[0]}</b>{to.includes("\n") ? <p>{to.slice(to.indexOf("\n") + 1)}</p> : null}</Div>
    </Div>
  )
}

export function SuggestionDiff({ row, current, tag }: { row: Sug; current: string; tag?: string }) {
  const next = row.to ?? ""
  if (row.target === "note" || row.kind === "replace_note") return <NoteDiff from={current} to={next} title={row.title} />
  if (fieldOf(row) === "stage") return <StageDiff from={current} to={next} />
  if (fieldOf(row) === "guidance") return <LineDiff from={current} to={next} max={4000} tag={tag} />
  if (!current && next) return <p class="sug-body dw"><ins><Prefix kind="add" />{next}</ins></p>
  return <WordDiff from={current} to={next} />
}

function fieldOf(row: Sug): string {
  return row.field || row.ref || ""
}
