export type DedupeCandidate = { kind: "rule" | "suggestion" | "refused"; ref: string; text: string; reason?: string }

export function normalise(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim()
}

export function tokenSet(text: string): Set<string> {
  const normalised = normalise(text)
  return new Set(normalised ? normalised.split(" ") : [])
}

export function jaccard(left: Set<string>, right: Set<string>): number {
  if (!left.size && !right.size) return 1
  let shared = 0
  for (const token of left) if (right.has(token)) shared++
  const union = left.size + right.size - shared
  return union ? shared / union : 0
}

const RANK = { refused: 0, rule: 1, suggestion: 2 }

export function nearDuplicate(text: string, rows: readonly DedupeCandidate[], threshold = 0.8): DedupeCandidate | undefined {
  const tokens = tokenSet(text)
  if (!tokens.size) return
  let best: { row: DedupeCandidate; score: number } | undefined
  for (const row of rows) {
    const score = jaccard(tokens, tokenSet(row.text))
    if (score < threshold) continue
    if (!best || RANK[row.kind] < RANK[best.row.kind] || (RANK[row.kind] === RANK[best.row.kind] && score > best.score))
      best = { row, score }
  }
  return best?.row
}
