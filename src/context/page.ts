import type { Config } from "../config.ts"
import { contextUpdatedAt, contextVersion, readContext, readNotes } from "../context.ts"
import { Board } from "../store.ts"
import { contextSuggestionViews } from "../suggestions/api.ts"
import { otherScanBusy, scanStatus } from "../suggestions/scan.ts"
import { projectSuggestions } from "../suggestions/store.ts"
import { contextDraftView, contextEmpty, SCAN_WORKFLOW } from "./draft.ts"
import { contextStale } from "./stale.ts"

export function contextPayload(boardDir: string, logPath: string, config: Config) {
  const context = readContext(boardDir)
  const meta = contextVersion(boardDir)
  const board = Board.openReadOnly(logPath, config)
  let suggestions: ReturnType<typeof contextSuggestionViews> = []
  let refused: ReturnType<typeof projectSuggestions> = []
  let scan: ReturnType<typeof scanStatus> = { state: "idle" }
  let busy = false
  let draft: ReturnType<typeof contextDraftView> = null
  const doneAt: string[] = []
  try {
    suggestions = contextSuggestionViews(board.events, boardDir)
    refused = projectSuggestions(board.events, board).filter((row) => (row.target === "context" || row.target === "note") && row.status === "refused")
    scan = scanStatus(board, "context")
    busy = otherScanBusy(board, "context")
    draft = contextDraftView(board, boardDir)
    for (const record of board.list()) {
      if (record.workflow === SCAN_WORKFLOW) continue
      if (record.run.phase === "done" || record.status === "done") doneAt.push(board.history(record.id).updated)
    }
  } finally { board.close() }
  const updatedAt = contextUpdatedAt(boardDir)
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
    refused,
    scan,
    otherScanBusy: busy,
    draft,
    stale: contextStale({ empty: contextEmpty(boardDir), draft: draft !== null, savedAt: meta.savedAt ?? updatedAt, doneAt, now: new Date() }),
    updatedAt,
  }
}
