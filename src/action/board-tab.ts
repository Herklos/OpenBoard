import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { cardVersions } from "../card-version.ts"
import { boardTab as staged } from "../board-stage.ts"
import { decisionSeen, pendingHash } from "../inbox.ts"
import { loopGuardInfo, runnerStall, type LoopGuard } from "../stall/status.ts"
import type { Board } from "../store.ts"

type TapAction = {
  verb: string
  label: string
  oneTap: boolean
  option?: string
  hash?: string
  seen?: { phase: string; step: string; pendingHash: string }
}

function stampTap(board: Board, cards: { id: string; attention?: { action?: TapAction } }[]) {
  for (const card of cards) {
    const action = card.attention?.action
    if (!action?.oneTap || action.verb === "open") continue
    let record: ReturnType<Board["get"]>
    try { record = board.get(card.id) } catch { continue }
    if (action.verb === "approve" || action.verb === "reject" || action.verb === "requeue" || action.verb === "cancel") action.seen = decisionSeen(record)
    if (action.verb === "choose") {
      const options = record.run.pending?.reason?.options ?? []
      const pick = options.find((option) => option.label === action.label) ?? options[0]
      if (pick) action.option = pick.id
      action.hash = pendingHash(record)
    }
  }
}

type Opts = { now: Date; scope?: string; q?: string; epic?: string; agent?: string; type?: string; blocked?: boolean; done?: string; archived?: boolean }

export function boardTab(board: Board, opts: Opts) {
  const tab = staged(board, opts)
  const versions = cardVersions(board.events)
  const stamp = (cards: { id: string; version?: number }[]) => {
    for (const card of cards) card.version = versions.get(card.id) ?? 0
  }
  const stampParked = (cards: { id: string; parked?: LoopGuard }[]) => {
    for (const card of cards) {
      const parked = loopGuardInfo(board, card.id)
      if (parked) card.parked = parked
    }
  }
  for (const column of tab.columns) { stamp(column.cards); stampTap(board, column.cards); stampParked(column.cards) }
  for (const column of tab.offscreen.columns) { stamp(column.cards); stampTap(board, column.cards); stampParked(column.cards) }
  const boardDir = dirname(dirname(board.logPath))
  const stall = runnerStall(board, { now: opts.now, stopFile: existsSync(join(boardDir, "runner.stop")) })
  return { ...tab, stall, blockers: stall.blockers }
}
