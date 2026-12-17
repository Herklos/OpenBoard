import type { Config } from "../config.ts"
import { contextUpdatedAt, contextVersion, readContext, readNotes } from "../context.ts"
import { suggestionRows } from "../context-suggestions.ts"
import { Board } from "../store.ts"
import { contextDraftView } from "./draft.ts"

export function contextPayload(boardDir: string, logPath: string, config: Config) {
  const context = readContext(boardDir)
  const meta = contextVersion(boardDir)
  const board = Board.openReadOnly(logPath, config)
  let suggestions: ReturnType<typeof suggestionRows> = []
  let draft: ReturnType<typeof contextDraftView> = null
  try {
    suggestions = suggestionRows(board.events, boardDir)
    draft = contextDraftView(board, boardDir)
  } finally { board.close() }
  return {
    version: meta.version,
    savedBy: meta.savedBy,
    savedAt: meta.savedAt,
    pitch: context.pitch ?? null,
    stage: context.stage ?? null,
    focus: context.focus ?? null,
    guidance: context.guidance ?? null,
    notes: readNotes(boardDir).map(({ id, title, author, date, text }) => ({ id, title, author, date, text })),
    suggestions,
    draft,
    updatedAt: contextUpdatedAt(boardDir),
  }
}
