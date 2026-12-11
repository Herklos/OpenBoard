import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { addPlannerTaskWrite } from "./config.ts"
import { planInit, readInstall, type Plan } from "./install.ts"

const FLOW = ".board/workflows/spec-change.yaml"
const CONFIG = ".board/config.yaml"

export function planFix(root: string, o: { templates: string; plugin: string; version: string; dryRun?: boolean }): { lines: string[]; plan: Plan } {
  const { plan, report } = planInit(root, { templates: o.templates, plugin: o.plugin, version: o.version, force: true })
  const kept = [...report.skipped]
  const installedFlow = join(root, FLOW)
  const templateFlow = join(o.templates, "domains/code/workflows/spec-change.yaml")
  const split = [installedFlow, templateFlow].some((f) => existsSync(f) && readFileSync(f, "utf8").includes("planner.split_tasks"))
  const configPath = join(root, CONFIG)
  if (split && existsSync(configPath)) {
    const original = readFileSync(configPath, "utf8")
    const next = addPlannerTaskWrite(original)
    if (next !== undefined) {
      const version = readInstall(root)?.version
      const bak = `${CONFIG}.bak-${version && /^[\w.+-]+$/.test(version) ? version : "unknown"}`
      if (existsSync(join(root, bak))) kept.push({ path: CONFIG, reason: "backup already exists" })
      else {
        plan.push({ path: bak, data: original })
        plan.push({ path: CONFIG, data: next })
      }
    }
  }
  const prefix = o.dryRun ? "would fix" : "fix"
  const lines: string[] = []
  if (plan.length === 0) lines.push("nothing to fix")
  else for (const entry of plan) lines.push(`${prefix} ${entry.path}: ${existsSync(join(root, entry.path)) ? "updated" : "created"}`)
  for (const s of kept) lines.push(`kept ${s.path}: ${s.reason}`)
  return { lines, plan }
}
