import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parse, stringify } from "yaml"
import { BoardError } from "./store.ts"
import { VIEW_CAP, parseViewName, parseViewQuery, type ViewFailure } from "./view-query.ts"

export type SavedView = { name: string; query: string }

function viewsPath(boardDir: string): string {
  return join(boardDir, "views.yaml")
}

export function readSavedViews(boardDir: string): SavedView[] {
  let text = ""
  try { text = readFileSync(viewsPath(boardDir), "utf8") } catch { return [] }
  let value: unknown
  try { value = parse(text) } catch { return [] }
  if (!Array.isArray(value)) return []
  const out: SavedView[] = []
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue
    const name = parseViewName((row as { name?: unknown }).name)
    const query = parseViewQuery((row as { query?: unknown }).query)
    if (!name.ok || !query.ok) continue
    out.push({ name: name.name, query: query.query })
  }
  return out
}

function writeViews(boardDir: string, views: SavedView[]): void {
  mkdirSync(boardDir, { recursive: true })
  const path = viewsPath(boardDir)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, stringify(views))
  renameSync(tmp, path)
}

function reject(parsed: ViewFailure): never {
  throw new BoardError(parsed.error, `${parsed.error}: ${parsed.message}`)
}

export function applySaveView(boardDir: string, args: Record<string, unknown>): void {
  const name = parseViewName(args.name)
  if (!name.ok) reject(name)
  const query = parseViewQuery(args.query)
  if (!query.ok) reject(query)
  const views = existsSync(viewsPath(boardDir)) ? readSavedViews(boardDir) : []
  const index = views.findIndex((row) => row.name.toLowerCase() === name.name.toLowerCase())
  if (index < 0 && views.length >= VIEW_CAP) throw new BoardError("too_many", "too_many: a board keeps at most 50 saved views.", "Delete a saved view, then save again.")
  const next = { name: name.name, query: query.query }
  if (index >= 0) views[index] = next
  else views.push(next)
  writeViews(boardDir, views)
}

export function applyDeleteView(boardDir: string, args: Record<string, unknown>): void {
  const name = parseViewName(args.name)
  if (!name.ok) reject(name)
  const views = readSavedViews(boardDir)
  const index = views.findIndex((row) => row.name.toLowerCase() === name.name.toLowerCase())
  if (index < 0) throw new BoardError("not_found", "not_found: no saved view with that name.", "Save the view first.")
  views.splice(index, 1)
  writeViews(boardDir, views)
}
