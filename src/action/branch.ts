import { BoardError, type Board } from "../store.ts"
import type { InboxItem } from "../inbox.ts"

export function applyBranchAction(board: Board, item: InboxItem): unknown {
  if (item.action === "undone") {
    board.note("undone", { id: item.args.id, of: item.args.of })
    return { undone: item.args.id }
  }
  throw new BoardError("unknown_action", `Unknown action ${item.action}.`, "Use a known gesture.")
}
