import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type SessionLife = { created?: string; started?: string; ended?: string; outcome?: string }

const pathOf = (boardDir: string) => join(boardDir, "state", "sessions", ".life")

export function noteLife(boardDir: string, id: string, patch: SessionLife): void {
  if (!id) return
  const prev = lifeOf(boardDir, id) ?? {}
  const next: SessionLife = { ...prev, ...patch }
  if ("ended" in patch && !patch.ended) delete next.ended
  if ("outcome" in patch && !patch.outcome) delete next.outcome
  const dir = join(boardDir, "state", "sessions")
  mkdirSync(dir, { recursive: true })
  const path = pathOf(boardDir)
  const rows = new Map<string, string>()
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line) continue
      try {
        const row = JSON.parse(line) as { id?: string }
        if (row.id) rows.set(row.id, JSON.stringify(row))
      } catch { /* torn */ }
    }
  } catch { /* first note */ }
  rows.set(id, JSON.stringify({ id, ...next }))
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${[...rows.values()].join("\n")}\n`)
  renameSync(tmp, path)
}

export function lifeOf(boardDir: string, id: string): SessionLife | undefined {
  let text = ""
  try { text = readFileSync(pathOf(boardDir), "utf8") } catch { return }
  let hit: SessionLife | undefined
  for (const line of text.split("\n")) {
    if (!line.includes(id)) continue
    try {
      const row = JSON.parse(line) as SessionLife & { id?: string }
      if (row.id === id) hit = row
    } catch { /* torn */ }
  }
  return hit
}
