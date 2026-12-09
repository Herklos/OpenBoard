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
export type Domain = {
  name: string
  version: number
  content: "full" | "skeleton"
  title: string
  summary: string
  icon: string
  workflows: string[]
  ready: string
  done: string
  skills: Record<Role["class"], string>
  grants: Record<"tools" | "reads" | "writes", string[]>
  roles?: Record<string, Role>
}
export type Config = {
  push: { enabled: boolean }
  domains: Record<string, Domain>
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

export function parseDomain(name: string, text: string): Domain {
  const d = parse(text)
  const version = d?.version === undefined ? 1 : d.version
  const content = d?.content === undefined ? "skeleton" : d.content
  const strings = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string")
  if (!d || (!Number.isInteger(version) || version < 1) || !["full", "skeleton"].includes(content)
    || !["title", "summary", "icon", "ready", "done"].every((key) => typeof d[key] === "string")
    || !strings(d.workflows) || !d.workflows.length
    || !["manager", "executor", "validator"].every((key) => typeof d.skills?.[key] === "string")
    || !["tools", "reads", "writes"].every((key) => strings(d.grants?.[key])))
    throw new Error(`Invalid domain metadata for ${name}.`)
  if (d.roles !== undefined && (!d.roles || typeof d.roles !== "object" || Array.isArray(d.roles)))
    throw new Error(`Invalid roles for ${name}.`)
  for (const [role, r] of Object.entries<Role>(d.roles ?? {})) {
    if (!r || !["manager", "executor", "validator"].includes(r.class)
      || (r.writes !== undefined && !strings(r.writes))
      || !["description", "skill", "independent_of", "check"].every((key) => r[key as keyof Role] === undefined || typeof r[key as keyof Role] === "string"))
      throw new Error(`Invalid role ${role} in ${name}.`)
    r.writes ??= []
  }
  return { ...d, name, version, content }
}

export function loadConfig(boardDir: string): Config {
  const cfgPath = join(boardDir, "config.yaml")
  const raw = existsSync(cfgPath) ? (parse(readFileSync(cfgPath, "utf8")) ?? {}) : {}
  const enabled = raw.push?.enabled === undefined ? true : raw.push.enabled
  if (typeof enabled !== "boolean") throw new Error("push.enabled must be a boolean.")
  const domains: Record<string, Domain> = Object.create(null)
  const domainsDir = join(boardDir, "domains")
  if (existsSync(domainsDir)) {
    for (const f of readdirSync(domainsDir).filter((n) => n.endsWith(".yaml")).sort()) {
      const name = f.slice(0, -5)
      domains[name] = parseDomain(name, readFileSync(join(domainsDir, f), "utf8"))
    }
  }
  const roles: Record<string, Role> = Object.assign(Object.create(null), ...Object.values(domains).map((d) => d.roles))
  for (const [name, r] of Object.entries<any>(raw.roles ?? {})) {
    roles[name] = { class: r.class, description: r.description, skill: r.skill, writes: r.writes ?? [], independent_of: r.independent_of, check: r.check }
  }
  const workflows: Record<string, Workflow> = Object.create(null)
  const wfDir = join(boardDir, "workflows")
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir).filter((n) => n.endsWith(".yaml")).sort()) {
      const w = parse(readFileSync(join(wfDir, f), "utf8"))
      workflows[w.name] = { name: w.name, applies_to: w.applies_to, flow: w.flow, trigger: w.trigger }
    }
  }
  return { push: { enabled }, leaseMinutes: raw.lease_minutes ?? 40, roles, families: raw.families ?? DEFAULT_FAMILIES, workflows, domains }
}

/** "provider/model" -> family. The family is what the independence rule compares, not the model name. */
export function familyOf(model: string, families: Config["families"]): string {
  const m = model.toLowerCase()
  for (const f of families) if (m.includes(f.contains)) return f.family
  return `unknown:${m.split("/")[0] || m}`
}
