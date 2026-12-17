import type { Config } from "../config.ts"
import { contextFieldValue, contextVersion, readNotes } from "../context.ts"
import type { BoardEvent } from "../events.ts"
import { readRules, nextLocalRuleId, rulesVersionNum } from "../rules.ts"
import { Board } from "../store.ts"
import { otherScanBusy, scanStatus } from "./scan.ts"
import { projectSuggestions } from "./store.ts"
import type { SuggestionRecord } from "./types.ts"

const CONTEXT_FIELDS = new Set(["pitch", "stage", "focus", "guidance"])

function currentValue(boardDir: string, ref: string | null): string | null {
  if (ref === "note") return readNotes(boardDir)[0]?.text ?? ""
  if (ref && CONTEXT_FIELDS.has(ref)) return contextFieldValue(boardDir, ref as "pitch" | "stage" | "focus" | "guidance")
  return null
}

export type ContextSuggestionView = SuggestionRecord & { field: string | null; stale: boolean; title?: string }

/** Pending context and note suggestions for GET /api/context, with the live field value in `from`. */
export function contextSuggestionViews(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[], boardDir: string): ContextSuggestionView[] {
  const titles = new Map<string, string>()
  for (const event of events) {
    if (event.type === "context_suggested" && typeof event.data.id === "string" && typeof event.data.title === "string") titles.set(event.data.id, event.data.title)
  }
  const version = contextVersion(boardDir).version
  return projectSuggestions(events)
    .filter((row) => (row.target === "context" || row.target === "note") && (row.status === "pending" || row.status === "revising"))
    .map((row) => {
      const current = currentValue(boardDir, row.ref)
      return {
        ...row,
        from: current ?? row.from,
        field: row.ref,
        stale: row.baseVersion !== version,
        ...(row.target === "note" ? { title: titles.get(row.id) ?? "" } : {}),
      }
    })
}

export function rulesApi(boardDir: string, logPath: string, config: Config) {
  const board = Board.openReadOnly(logPath, config)
  try {
    const rows = projectSuggestions(board.events, board).filter((row) => row.target === "rule")
    return {
      ...readRules(boardDir),
      versionNum: rulesVersionNum(boardDir),
      nextRuleId: nextLocalRuleId(boardDir),
      suggestions: rows.filter((row) => row.status === "pending" || row.status === "revising"),
      refused: rows.filter((row) => row.status === "refused"),
      scan: scanStatus(board, "rules"),
      otherScanBusy: otherScanBusy(board, "rules"),
    }
  } finally { board.close() }
}
