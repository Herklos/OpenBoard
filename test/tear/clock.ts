import { rmSync } from "node:fs"
import { tmpBoard } from "../helpers.ts"

export const T0 = Date.UTC(2026, 0, 1)

export function clockBoard() {
  let at = T0
  const t = tmpBoard(() => new Date(at))
  return {
    ...t,
    now: () => at,
    tick: (ms: number) => { at += ms },
    dispose() { t.board.close(); rmSync(t.dir, { recursive: true, force: true }) },
  }
}
