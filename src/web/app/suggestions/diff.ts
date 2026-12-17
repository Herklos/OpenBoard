export type DiffPart = { kind: "same" | "del" | "add"; text: string }
export type LineRow = { type: "line"; kind: "same" | "del" | "add"; text: string } | { type: "fold"; lines: string[] }

function tokens<T>(a: T[], b: T[]): DiffPart[] {
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
  }
  const out: DiffPart[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ kind: "same", text: String(a[i]) }); i++; j++ }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { out.push({ kind: "del", text: String(a[i]) }); i++ }
    else { out.push({ kind: "add", text: String(b[j]) }); j++ }
  }
  while (i < n) out.push({ kind: "del", text: String(a[i++]) })
  while (j < m) out.push({ kind: "add", text: String(b[j++]) })
  return out.filter((part) => part.text !== "")
}

function merge(parts: DiffPart[]): DiffPart[] {
  const out: DiffPart[] = []
  for (const part of parts) {
    const last = out[out.length - 1]
    if (last && last.kind === part.kind) last.text += part.text
    else out.push({ ...part })
  }
  return out
}

export function wordDiff(from: string, to: string): DiffPart[] {
  return merge(tokens(from.split(/(\s+)/), to.split(/(\s+)/)))
}

export function lineDiff(from: string, to: string): DiffPart[] {
  return tokens(from.split("\n"), to.split("\n"))
}

export function collapseLines(parts: DiffPart[]): LineRow[] {
  const rows: LineRow[] = []
  let same: string[] = []
  const flush = () => {
    if (same.length > 2) rows.push({ type: "fold", lines: same })
    else for (const text of same) rows.push({ type: "line", kind: "same", text })
    same = []
  }
  for (const part of parts) {
    if (part.kind === "same") {
      for (const text of part.text.split("\n")) same.push(text)
      continue
    }
    flush()
    for (const text of part.text.split("\n")) rows.push({ type: "line", kind: part.kind, text })
  }
  flush()
  return rows
}

export function lineCounts(parts: DiffPart[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const part of parts) {
    const n = part.text === "" ? 0 : part.text.split("\n").length
    if (part.kind === "add") added += n
    if (part.kind === "del") removed += n
  }
  return { added, removed }
}
