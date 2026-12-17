import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Config } from "../config.ts"
import { openRunnerSessions } from "../status.ts"
import { usageStopReport } from "../stats.ts"
import type { BoardEvent } from "../events.ts"
import type { JournalEvent } from "./shared.ts"

export function roleCap(config: Config, role: string): number {
  const spec = config.roles[role]
  return spec?.class === "executor" && spec.isolation !== "worktree" ? Math.min(config.runner.max_per_role, 1) : config.runner.max_per_role
}

export function runnerGate(config: Config, env: NodeJS.ProcessEnv, boardDir?: string, stopFile?: boolean, events: readonly Pick<BoardEvent, "type" | "ts" | "data">[] = [], now = new Date()): { on: boolean; why: string; usageStopped: boolean } {
  let stop = stopFile === true
  if (boardDir) {
    try {
      readFileSync(join(boardDir, "runner.stop"), "utf8")
      stop = true
    } catch { /* absent stop file */ }
  }
  const usageStopped = usageStopReport(events, config.usage?.stop, now).stopped
  if (usageStopped) return { on: false, why: "usage stop", usageStopped: true }
  if (!config.runner.enabled || env.OPENBOARD_RUNNER === "0") return { on: false, why: "runner off", usageStopped: false }
  if (stop || config.runner.error) return { on: false, why: "runner off", usageStopped: false }
  return { on: true, why: "on", usageStopped: false }
}

export function roleIsBusy(events: readonly JournalEvent[], config: Config, role: string): boolean {
  const open = openRunnerSessions(events)
  if (open.length >= config.runner.max_concurrent) return true
  return open.filter((item) => item.role === role).length >= roleCap(config, role)
}
