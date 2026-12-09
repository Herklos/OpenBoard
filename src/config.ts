// Config loading. The workflow and role YAML shapes are HBoard's, so definitions can be shared.
import { readdirSync, readFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"

export type Role = {
  class: "manager" | "executor" | "validator"
  description?: string
  skill?: string
  writes: string[]
  independent_of?: string
  check?: string
}
export type FlowEntry =
  | { step: string; requires?: string[]; on_reject?: string; max_loops?: number; on_exhausted?: "human" | "fail" }
  | { gate: string; then?: { status?: string } }
  | { file: { kind: string; into: string } }
export type Workflow = { name: string; applies_to: string; flow: FlowEntry[]; trigger?: string }
export type Config = {
  leaseMinutes: number
  roles: Record<string, Role>
  families: { contains: string; family: string }[]
  workflows: Record<string, Workflow>
}

const DEFAULT_FAMILIES = [
  { contains: "claude", family: "anthropic" },
  { contains: "gpt", family: "openai" },
  { contains: "codex", family: "openai" },
  { contains: "gemini", family: "google" },
  { contains: "grok", family: "xai" },
  { contains: "qwen", family: "qwen" },
  { contains: "llama", family: "llama" },
  { contains: "mistral", family: "mistral" },
]

export function loadConfig(boardDir: string): Config {
  const cfgPath = join(boardDir, "config.yaml")
  const raw = existsSync(cfgPath) ? (parse(readFileSync(cfgPath, "utf8")) ?? {}) : {}
  const roles: Record<string, Role> = {}
  for (const [name, r] of Object.entries<any>(raw.roles ?? {})) {
    roles[name] = { class: r.class, description: r.description, skill: r.skill, writes: r.writes ?? [], independent_of: r.independent_of, check: r.check }
  }
  const workflows: Record<string, Workflow> = {}
  const wfDir = join(boardDir, "workflows")
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir).filter((n) => n.endsWith(".yaml")).sort()) {
      const w = parse(readFileSync(join(wfDir, f), "utf8"))
      workflows[w.name] = { name: w.name, applies_to: w.applies_to, flow: w.flow, trigger: w.trigger }
    }
  }
  return { leaseMinutes: raw.lease_minutes ?? 40, roles, families: raw.families ?? DEFAULT_FAMILIES, workflows }
}

/** "provider/model" -> family. The family is what the independence rule compares, not the model name. */
export function familyOf(model: string, families: Config["families"]): string {
  const m = model.toLowerCase()
  for (const f of families) if (m.includes(f.contains)) return f.family
  return `unknown:${m.split("/")[0] || m}`
}
