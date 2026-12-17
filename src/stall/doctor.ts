import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs"
import { join, relative } from "node:path"
import { loadConfig } from "../config.ts"
import { Board } from "../store.ts"
import { runnerStall } from "./status.ts"

const WALK_CAP = 4000

export function brokenSymlinks(root: string): string[] {
  const found: string[] = []
  let seen = 0
  const walk = (dir: string) => {
    if (found.length >= 8 || seen >= WALK_CAP) return
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      if (found.length >= 8 || seen >= WALK_CAP) return
      if (name === ".git" || name === "node_modules") continue
      const path = join(dir, name)
      seen++
      let st
      try { st = lstatSync(path) } catch { continue }
      if (st.isSymbolicLink()) {
        try { realpathSync(path) } catch (err) {
          const code = (err as NodeJS.ErrnoException).code
          if (code === "ENOENT" || code === "ELOOP") found.push(relative(root, path) || name)
        }
        continue
      }
      if (st.isDirectory()) walk(path)
    }
  }
  walk(root)
  return found
}

export function doctorStall(root: string): { level: "warn"; name: string; detail: string }[] {
  const out: { level: "warn"; name: string; detail: string }[] = []
  const boardDir = join(root, ".board")
  const log = join(boardDir, "log", "events.ndjson")
  if (existsSync(log)) {
    try {
      const board = Board.openReadOnly(log, loadConfig(boardDir))
      try {
        const now = new Date()
        const stall = runnerStall(board, { now, stopFile: existsSync(join(boardDir, "runner.stop")) })
        if (stall.readyBlockedCount > 0 && stall.runningCount === 0) {
          const fix = stall.suspended[0] ? `openboard runner resume ${stall.suspended[0].role}`
            : stall.stopFile ? "remove .board/runner.stop"
            : stall.usageStopped ? "openboard runner resume usage"
            : `wait until ${stall.dailyLimit.resetsAt}`
          out.push({ level: "warn", name: "runner stall", detail: `${stall.readyBlockedCount} ready card${stall.readyBlockedCount === 1 ? "" : "s"} blocked, 0 running. ${stall.summary}. Fix: ${fix}` })
        }
      } finally { board.close() }
    } catch { /* the config check already reports a broken board */ }
  }
  const broken = brokenSymlinks(root)
  if (broken.length) {
    out.push({
      level: "warn",
      name: "symlinks",
      detail: `${broken.length} broken symlink${broken.length === 1 ? "" : "s"} (for example ${broken.slice(0, 3).join(", ")}). Remove or retarget the dangling link.`,
    })
  }
  return out
}
