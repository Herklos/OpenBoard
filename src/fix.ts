import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"
import { addPlannerTaskWrite, enableRunnerInConfig, splitsTasks } from "./config.ts"
import { InitError, planInit, readInstall, type Plan } from "./install.ts"

const FLOW = ".board/workflows/spec-change.yaml"
const CONFIG = ".board/config.yaml"

export function planFix(root: string, o: { templates: string; plugin: string; version: string; dryRun?: boolean }): { lines: string[]; plan: Plan } {
  const { plan, report } = planInit(root, { templates: o.templates, plugin: o.plugin, version: o.version, force: true })
  const split = [join(root, FLOW), join(o.templates, "domains/code/workflows/spec-change.yaml")].some((f) => existsSync(f) && splitsTasks(readFileSync(f, "utf8")))
  const configPath = join(root, CONFIG)
  const refreshed = plan.findIndex((e) => e.path === CONFIG)
  let edited = false
  let hand = false
  if (existsSync(configPath)) {
    const original = readFileSync(configPath, "utf8")
    let next = original
    const plannerEdit = refreshed < 0 && split ? addPlannerTaskWrite(original) : undefined
    if (plannerEdit !== undefined) next = plannerEdit
    const runnerEdit = refreshed < 0 ? enableRunnerInConfig(next) : undefined
    if (runnerEdit !== undefined) next = runnerEdit
    let writes: unknown
    try { writes = parse(original)?.roles?.planner?.writes } catch {}
    if (refreshed < 0 && split && plannerEdit === undefined && Array.isArray(writes) && !writes.includes("task")) hand = true
    const changed = next !== original
    if (refreshed >= 0 || changed) {
      const version = readInstall(root)?.version
      const bak = `${CONFIG}.bak-${version && /^[\w.+-]+$/.test(version) ? version : "unknown"}`
      if (existsSync(join(root, bak))) throw new InitError("backup_exists", `${bak} already exists. Move it away so ${CONFIG} can be backed up before it changes.`)
      plan.splice(refreshed >= 0 ? refreshed : plan.length, 0, { path: bak, data: original })
      if (changed) { plan.push({ path: CONFIG, data: next }); edited = true }
    }
  }
  const prefix = o.dryRun ? "would fix" : "fix"
  const lines: string[] = []
  if (plan.length === 0) lines.push("nothing to fix")
  else for (const entry of plan) lines.push(`${prefix} ${entry.path}: ${existsSync(join(root, entry.path)) ? "updated" : "created"}`)
  for (const s of report.skipped) if (!(edited && s.path === CONFIG)) lines.push(`kept ${s.path}: ${s.reason}`)
  if (hand) lines.push(`kept ${CONFIG}: add task to roles.planner.writes by hand`)
  return { lines, plan }
}
