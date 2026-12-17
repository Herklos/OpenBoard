import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs"
import { join, relative } from "node:path"
import { loadConfig } from "../config.ts"
import { Board } from "../store.ts"
import { runnerStall } from "./status.ts"

const WALK_CAP = 4000

export function brokenSymlinks(root: string): { total: number; samples: string[] } {
  const samples: string[] = []
  let total = 0
  let seen = 0
  const walk = (dir: string) => {
    if (seen >= WALK_CAP) return
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const name of names) {
      if (seen >= WALK_CAP) return
      if (name === ".git" || name === "node_modules") continue
      const path = join(dir, name)
      seen++
      let st
      try { st = lstatSync(path) } catch { continue }
      if (st.isSymbolicLink()) {
        try { realpathSync(path) } catch (err) {
          const code = (err as NodeJS.ErrnoException).code
          if (code === "ENOENT" || code === "ELOOP") {
            total++
            if (samples.length < 8) samples.push(relative(root, path) || name)
          }
        }
        continue
      }
      if (st.isDirectory()) walk(path)
    }
  }
  walk(root)
  return { total, samples }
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
            : stall.paused ? "set runner.enabled: true"
            : stall.usageStopped ? "openboard runner resume usage"
            : `wait until ${stall.dailyLimit.resetsAt}`
          out.push({ level: "warn", name: "runner stall", detail: `${stall.readyBlockedCount} ready card${stall.readyBlockedCount === 1 ? "" : "s"} blocked, 0 running. ${stall.summary}. Fix: ${fix}` })
        }
      } finally { board.close() }
    } catch { /* the config check already reports a broken board */ }
  }
  const broken = brokenSymlinks(root)
  if (broken.total) {
    const list = broken.samples.join(", ")
    const detail = broken.total > broken.samples.length
      ? `${broken.total} broken symlinks (first ${broken.samples.length}: ${list}). Remove or retarget the dangling link.`
      : `${broken.total} broken symlink${broken.total === 1 ? "" : "s"} (for example ${broken.samples.slice(0, 3).join(", ")}). Remove or retarget the dangling link.`
    out.push({ level: "warn", name: "symlinks", detail })
  }
  return out
}
