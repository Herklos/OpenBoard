import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"
import { addPlannerTaskWrite, removeLegacyRunnerLimits, removeLegacyRunnerTrigger, removeMatchingRoles, splitsTasks } from "./config.ts"
import { canonicalDomain, resolveInstalled } from "./domain-alias.ts"
import { installedDomains, planDomain } from "./domain.ts"
import { auditGit, sharedIgnoreLines, sharedPaths } from "./gitaudit.ts"
import { orphanBlobs } from "./attachments/gc.ts"
import { planBackup, planInit, readInstall, type Plan } from "./install.ts"

const FLOW = ".board/workflows/spec-change.yaml"
const CONFIG = ".board/config.yaml"

/** v0.3.4 embedded PM role bodies. doctor --fix removes them only when identical. */
export const V034_PM_ROLES: Record<string, unknown> = {
  roadmapper: {
    class: "manager",
    description: "Drafts and revises phases, epics, milestones, risks and ideas.",
    skill: "plan",
    writes: ["roadmap_phase", "epic", "milestone", "risk", "idea"],
  },
  releaser: {
    class: "manager",
    description: "Assembles a release from finished work and runs the checklist.",
    skill: "plan",
    writes: ["release"],
  },
  challenger: {
    class: "validator",
    description: "Reviews project-management revisions against the frozen bar.",
    skill: "verify",
    writes: [],
    independent_of: "roadmapper",
  },
}

export function embeddedPmRoles(configText: string): string[] {
  try {
    const roles = parse(configText)?.roles
    if (!roles || typeof roles !== "object") return []
    return Object.keys(V034_PM_ROLES).filter((name) => Object.hasOwn(roles, name))
  } catch {
    return []
  }
}

export function planFix(root: string, o: { templates: string; plugin: string; version: string; dryRun?: boolean }): { lines: string[]; plan: Plan } {
  const configPath = join(root, CONFIG)
  const original = existsSync(configPath) ? readFileSync(configPath, "utf8") : undefined
  let config
  try { if (original !== undefined) config = parse(original) } catch {}
  const runner = config?.runner
  const keepConfig = runner && (Object.hasOwn(runner, "max_steps_per_session") || Object.hasOwn(runner, "idle_stop_seconds"))
  const preservedConfig = keepConfig && original !== undefined ? removeLegacyRunnerLimits(original) : undefined
  const { plan, report } = planInit(root, { templates: o.templates, plugin: o.plugin, version: o.version, force: true, migrateDomains: true, preservedConfig })
  const ignore = plan.findIndex((entry) => entry.path === ".gitignore")
  const ignorePath = join(root, ".gitignore")
  if (ignore >= 0 && existsSync(ignorePath))
    plan.splice(ignore, 0, planBackup(root, ".gitignore", readInstall(root)?.version, readFileSync(ignorePath)))
  if (auditGit(root) && existsSync(ignorePath)) {
    const current = ((ignore >= 0 ? plan[ignore + 1]!.data : undefined) ?? readFileSync(ignorePath)).toString("utf8")
    const hidden = new Set(sharedIgnoreLines(current, sharedPaths(root)))
    if (hidden.size) {
      const kept = current.split("\n").filter((_, index) => !hidden.has(index + 1)).join("\n")
      if (ignore >= 0) plan[ignore + 1] = { path: ".gitignore", data: kept }
      else plan.push(planBackup(root, ".gitignore", readInstall(root)?.version, readFileSync(ignorePath)), { path: ".gitignore", data: kept })
    }
  }
  const split = [join(root, FLOW), join(o.templates, "domains/engineering/workflows/spec-change.yaml")].some((f) => existsSync(f) && splitsTasks(readFileSync(f, "utf8")))
  let refreshed = plan.findIndex((e) => e.path === CONFIG)
  let edited = false
  let hand = false
  let pmCustom: string[] = []
  let pmRemoved: string[] = []
  let hadEmbedded = false
  if (original !== undefined) {
    const triggers = runner?.triggers
    if (refreshed >= 0 && Array.isArray(triggers) && triggers.length > 0) {
      plan.splice(refreshed, 1)
      refreshed = -1
    }
    hadEmbedded = embeddedPmRoles(original).length > 0
    let next = preservedConfig ?? original
    const plannerEdit = refreshed < 0 && split ? addPlannerTaskWrite(next) : undefined
    if (plannerEdit !== undefined) next = plannerEdit
    if (hadEmbedded && refreshed < 0) {
      const result = removeMatchingRoles(next, V034_PM_ROLES)
      if (result) {
        pmRemoved = result.removed
        pmCustom = result.custom
        if (result.removed.length) next = result.text
      }
    }
    next = removeLegacyRunnerTrigger(next) ?? next
    const writes: unknown = config?.roles?.planner?.writes
    if (refreshed < 0 && split && plannerEdit === undefined && Array.isArray(writes) && !writes.includes("task")) hand = true
    const changed = next !== original
    if (refreshed >= 0 || changed) {
      const backup = planBackup(root, CONFIG, readInstall(root)?.version, original)
      plan.splice(refreshed >= 0 ? refreshed : plan.length, 0, backup)
      if (changed) { plan.push({ path: CONFIG, data: next }); edited = true }
    }
  }
  const installed = installedDomains(root).map((d) => d.name)
  const projects = resolveInstalled(installed, "projects")
  const needProjects = hadEmbedded && !installed.includes(projects)
  if (needProjects || projects !== "projects") {
    const domain = planDomain(root, "projects", { templates: o.templates, force: needProjects, migrateDomains: true }, plan)
    for (const entry of domain.plan) {
      const prior = plan.findIndex((e) => e.path === entry.path)
      if (prior >= 0) plan.splice(prior, 1)
      plan.push(entry)
    }
    report.skipped.push(...domain.report.skipped)
  }
  const have = new Set(installed.map((name) => canonicalDomain(name)))
  if (!have.has("general")) {
    const domain = planDomain(root, "general", { templates: o.templates, force: true }, plan)
    for (const entry of domain.plan) {
      const prior = plan.findIndex((e) => e.path === entry.path)
      if (prior >= 0) plan.splice(prior, 1)
      plan.push(entry)
    }
    report.skipped.push(...domain.report.skipped)
  }
  for (const path of orphanBlobs(root, new Date())) plan.push({ path })
  const prefix = o.dryRun ? "would fix" : "fix"
  const lines: string[] = []
  if (plan.length === 0 && !pmCustom.length) lines.push("nothing to fix")
  else for (const entry of plan) lines.push(`${prefix} ${entry.path}: ${!entry.directory && entry.data === undefined ? "removed" : existsSync(join(root, entry.path)) ? "updated" : "created"}`)
  for (const s of report.skipped) if (!(edited && s.path === CONFIG)) lines.push(`kept ${s.path}: ${s.reason}`)
  if (hand) lines.push(`kept ${CONFIG}: add task to roles.planner.writes by hand`)
  if (pmCustom.length) lines.push(`kept ${CONFIG}: customised PM roles (${pmCustom.join(", ")}); not overwritten`)
  if (pmRemoved.length) lines.push(`${prefix} ${CONFIG}: removed embedded PM roles (${pmRemoved.join(", ")})`)
  if (needProjects) lines.push(`${prefix} projects domain: installed`)
  return { lines, plan }
}
