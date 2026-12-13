import type { Runner } from "./runner.ts"
import type { Board } from "./store.ts"

const KEY = Symbol.for("openboard.boards")

export type ProcessBoard = { principal: string; board?: Board; runner?: Runner; claim?: () => Promise<Board> }

type Bag = { boards?: Map<string, ProcessBoard> }

function bag(): Bag {
  const g = globalThis as typeof globalThis & { [KEY]?: Bag }
  g[KEY] ??= {}
  return g[KEY]
}

/** One writer Board per process, keyed by the real path of the main checkout. */
export function processBoards(): Map<string, ProcessBoard> {
  const held = bag()
  held.boards ??= new Map()
  return held.boards
}

export function publishWriter(principal: string, board: Board, runner?: Runner): void {
  const slot = processBoards().get(principal) ?? { principal }
  slot.board = board
  slot.runner = runner
  slot.principal = principal
  processBoards().set(principal, slot)
}

export function publishPrincipal(principal: string, claim: () => Promise<Board>): void {
  const slot = processBoards().get(principal) ?? { principal }
  slot.claim = claim
  slot.principal = principal
  processBoards().set(principal, slot)
}

export function writerFor(principal: string): ProcessBoard | undefined {
  const slot = processBoards().get(principal)
  if (slot?.board?.writable) return slot
  if (slot?.claim) return slot
}

/** A worktree plugin with no writer in this process must not start a second journal. */
export function worktreeWriteBlock(principal: string): { message: string; remedy: string } | undefined {
  if (writerFor(principal)) return
  return {
    message: `the board lives in ${principal}`,
    remedy: "Start opencode in the main checkout. This worktree only reads that journal.",
  }
}

export function forgetWriter(principal: string, board: Board): void {
  const slot = processBoards().get(principal)
  if (slot?.board === board) {
    slot.board = undefined
    slot.runner = undefined
  }
}
