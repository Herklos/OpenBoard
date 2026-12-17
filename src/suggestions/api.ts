import type { Config } from "../config.ts"
import { readRules, nextLocalRuleId, rulesVersionNum } from "../rules.ts"
import { Board } from "../store.ts"
import { otherScanBusy, scanStatus } from "./scan.ts"
import { projectSuggestions } from "./store.ts"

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
