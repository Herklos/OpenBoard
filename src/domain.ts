import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { parse } from "yaml"
import { loadConfig, parseDomain, parseWorkflow, type Domain, type Role } from "./config.ts"
import { canonicalDomain, resolveInstalled } from "./domain-alias.ts"
import { applyPlan, InitError, planBackup, planFiles, sha, type DomainReport, type Plan, type Write } from "./install.ts"
import { Board } from "./store.ts"

export class DomainError extends Error {
  readonly code: "unknown_domain" | "invalid_domain" | "not_installed" | "domain_in_use" | "usage" | "owns_conflict" | "general_required"
  readonly next?: string
  constructor(code: DomainError["code"], message: string, next?: string) {
    super(message)
    this.code = code
    this.next = next
  }
}

/** Kind -> domain name that owns it among installed domains (and an optional candidate). */
export function ownershipMap(domains: Iterable<Pick<Domain, "name" | "owns">>): Map<string, string> {
  const map = new Map<string, string>()
  for (const domain of domains) {
    for (const kind of domain.owns ?? []) {
      const prior = map.get(kind)
      if (prior && prior !== domain.name)
        throw new DomainError("owns_conflict", `Kind ${kind} is owned by both ${prior} and ${domain.name}.`)
      map.set(kind, domain.name)
    }
  }
  return map
}

type InstalledDomain = Pick<Domain, "version" | "content"> & { files: Record<string, string> }
type Manifest = { format: 1; domains: Record<string, InstalledDomain> }
type Options = { templates: string; force?: boolean; write?: Write; migrateDomains?: boolean; replaceForeign?: boolean }
type AuditData = Pick<Domain, "name" | "version"> & Partial<Pick<Domain, "content">>
type Audit = { type: "domain_installed" | "domain_removed"; data: { name: string; version?: number; content?: Domain["content"] } }
  | { type: "domain_renamed"; data: { from: string; to: string } }

const MANIFEST = ".board/domains/installed.json"
const descriptor = (name: string) => `.board/domains/${name}.yaml`
const skillPath = (name: string) => `.opencode/skills/${name}/SKILL.md`
const names = (templates: string) => {
  const dir = join(templates, "domains")
  return existsSync(dir) ? readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "domain.yaml"))).map((e) => e.name).sort() : []
}
const invalid = (name: string, e: unknown) =>
  new DomainError("invalid_domain", `Invalid domain ${name}: ${String(e instanceof Error ? e.message : e).split("\n")[0]}`)

function templateDomain(templates: string, name: string) {
  name = canonicalDomain(name)
  if (!names(templates).includes(name)) throw new DomainError("unknown_domain", `Unknown domain ${name}.`)
  try { return parseDomain(name, readFileSync(join(templates, "domains", name, "domain.yaml"), "utf8")) }
  catch (e) { throw invalid(name, e) }
}

export function availableDomains(templates: string): Domain[] {
  return names(templates).map((name) => templateDomain(templates, name))
}

function readManifest(root: string, plan: Plan = []): Manifest {
  const planned = plan.findLast((entry) => entry.path === MANIFEST)?.data
  if (planned !== undefined) return JSON.parse(planned.toString())
  const path = join(root, MANIFEST)
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { format: 1, domains: {} }
}

export function installedDomains(root: string): AuditData[] {
  return Object.entries(readManifest(root).domains).map(([name, { version, content }]) => ({ name, version, content }))
}

const sorted = <T>(record: Record<string, T>) =>
  Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]!]))

function manifestPlan(root: string, manifest: Manifest): Plan {
  const data = JSON.stringify({ format: 1, domains: sorted(manifest.domains) }, null, 2) + "\n"
  const path = join(root, MANIFEST)
  return existsSync(path) && readFileSync(path, "utf8") === data ? [] : [{ path: MANIFEST, data }]
}

function fileState(root: string, path: string, hash: string) {
  const full = join(root, path)
  if (!existsSync(full)) return "missing"
  return statSync(full).isFile() && sha(readFileSync(full)) === hash ? "ok" : "modified"
}

export type DomainFileCheck = { path: string; state: "ok" | "missing" | "modified" }

/** Read-only check of files recorded in `.board/domains/installed.json`. Nothing is written.
 *  `absent` when the manifest is not there; `invalid` when it cannot be read as one. */
export function checkDomainFiles(root: string):
  | { status: "absent" }
  | { status: "invalid" }
  | { status: "checked"; files: DomainFileCheck[] } {
  const path = join(root, MANIFEST)
  if (!existsSync(path)) return { status: "absent" }
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { status: "invalid" }
    const domains = (raw as { domains?: unknown }).domains
    if (!domains || typeof domains !== "object" || Array.isArray(domains)) return { status: "invalid" }
    const files: DomainFileCheck[] = []
    for (const installed of Object.values(domains as Record<string, unknown>)) {
      if (!installed || typeof installed !== "object" || Array.isArray(installed)) return { status: "invalid" }
      const map = (installed as { files?: unknown }).files
      if (!map || typeof map !== "object" || Array.isArray(map)) return { status: "invalid" }
      for (const [file, hash] of Object.entries(map as Record<string, unknown>)) {
        if (typeof hash !== "string") return { status: "invalid" }
        files.push({ path: file, state: fileState(root, file, hash) })
      }
    }
    return { status: "checked", files }
  } catch {
    return { status: "invalid" }
  }
}

export function listDomains(root: string, templates: string) {
  const { domains } = readManifest(root)
  const available = new Set(names(templates))
  return [...new Set([...available, ...Object.keys(domains).map(canonicalDomain)])].sort().map((name) => {
    const key = resolveInstalled(Object.keys(domains), name)
    const entry = Object.hasOwn(domains, key) ? domains[key] : undefined
    const path = descriptor(key)
    const { title, summary, content } = available.has(name)
      ? templateDomain(templates, name)
      : { title: name, summary: "", content: entry!.content }
    const modified: string[] = [], missing: string[] = []
    for (const [file, hash] of Object.entries(entry?.files ?? {})) {
      const state = fileState(root, file, hash)
      if (state === "missing") missing.push(file)
      if (state === "modified") modified.push(file)
    }
    return { name, title, summary, path, content: entry?.content ?? content, installed: entry !== undefined, modified, missing }
  })
}

function templateFiles(templates: string, name: string): Record<string, Buffer> {
  const dir = join(templates, "domains", name)
  const files: Record<string, Buffer> = { [descriptor(name)]: readFileSync(join(dir, "domain.yaml")) }
  for (const [folder, target, pattern] of [
    ["workflows", ".board/workflows", /^[^/]+\.yaml$/],
    ["skills", ".opencode/skills", /^[^/]+\/SKILL\.md$/],
    ["agents", ".opencode/agents", /^[^/]+\.md$/],
  ] as const) {
    const base = join(dir, folder)
    if (!existsSync(base)) continue
    for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
      const source = join(entry.parentPath, entry.name)
      const path = relative(base, source)
      if (entry.isFile() && pattern.test(path)) files[`${target}/${path}`] = readFileSync(source)
    }
  }
  return files
}

function validate(root: string, domain: Domain, plan: Plan) {
  const boardDir = join(root, ".board")
  const hadBoard = existsSync(boardDir)
  mkdirSync(boardDir, { recursive: true })
  let staged: string | undefined
  try {
    staged = mkdtempSync(join(boardDir, ".domain-"))
    for (const path of ["config.yaml", "domains", "workflows"]) {
      const source = join(boardDir, path)
      if (existsSync(source)) cpSync(source, join(staged, path), { recursive: true, dereference: true })
    }
    const planned = new Map(plan.map(({ path, data }) => [path, data]))
    for (const [path, data] of planned) {
      if (!path.startsWith(".board/")) continue
      const dest = join(staged, path.slice(".board/".length))
      if (data === undefined) { rmSync(dest, { force: true }); continue }
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, data)
    }
    const cfg = loadConfig(staged)
    const result = cfg.domains[domain.name]!
    ownershipMap(Object.values(cfg.domains))
    const roles = new Map<string, Role>()
    for (const d of [domain, ...Object.values(cfg.domains).filter((d) => d.name !== domain.name)]) {
      for (const [name, role] of Object.entries(d.roles ?? {})) {
        if (roles.has(name) && !isDeepStrictEqual(roles.get(name), role))
          throw new Error(`Role ${name} has conflicting domain definitions.`)
        roles.set(name, role)
      }
    }
    const skills = new Set([...Object.values(domain.skills), ...Object.values(result.skills)])
    for (const role of [...Object.values(domain.roles ?? {}), ...Object.values(result.roles ?? {})]) {
      if (role.skill) skills.add(role.skill)
    }
    for (const name of new Set([...domain.workflows, ...result.workflows])) {
      const workflow = cfg.workflows[name]
      if (!workflow || typeof workflow.applies_to !== "string" || !Array.isArray(workflow.flow) || !workflow.flow.length)
        throw new Error(`Missing or invalid workflow ${name}.`)
      const workflowFile = join(staged, "workflows", `${name}.yaml`)
      if (existsSync(workflowFile)) parseWorkflow(parse(readFileSync(workflowFile, "utf8"), { prettyErrors: false }), `${name}.yaml`)
      for (const entry of workflow.flow) {
        if (entry && "gate" in entry && typeof entry.gate === "string") continue
        if (entry && "file" in entry) continue // a filing entry (OB4); the engine refuses it until the runner exists
        if (!entry || !("step" in entry) || typeof entry.step !== "string" || !/^[^.]+\..+$/.test(entry.step))
          throw new Error(`Invalid step in ${name}.`)
        const role = entry.step.split(".")[0]!
        if (!cfg.roles[role]) throw new Error(`Unknown role ${role} in ${name}.`)
        if (cfg.roles[role].skill) skills.add(cfg.roles[role].skill!)
      }
    }
    for (const skill of skills) {
      if (!/^[\w-]+$/.test(skill) || (!planned.has(skillPath(skill)) && !existsSync(join(root, skillPath(skill)))))
        throw new Error(`Missing skill ${skill}.`)
    }
    return result
  } finally {
    if (staged) rmSync(staged, { recursive: true, force: true })
    if (!hadBoard) rmdirSync(boardDir)
  }
}

export function planDomain(root: string, name: string, o: Options, base: Plan = [], legacy?: Record<string, string>) {
  const domain = templateDomain(o.templates, name)
  try {
    name = domain.name
    const manifest = readManifest(root, base)
    const key = resolveInstalled(Object.keys(manifest.domains), name)
    const previous = Object.hasOwn(manifest.domains, key) ? manifest.domains[key] : undefined
    const path = descriptor(key)
    const target = descriptor(name)
    const migrate = key !== name && o.migrateDomains === true
    if (key !== name && existsSync(join(root, target))) {
      throw new Error(`domain ${name} is defined twice (${key}.yaml, ${name}.yaml)`)
    }
    const installed = Object.entries(manifest.domains)
      .filter(([other]) => other !== key)
      .map(([other]) => {
        const path = join(root, descriptor(other))
        return existsSync(path) ? parseDomain(canonicalDomain(other), readFileSync(path, "utf8")) : { name: canonicalDomain(other), owns: [] as string[] }
      })
    ownershipMap([...installed, domain])
    const wanted = templateFiles(o.templates, name)
    if (key !== name) { wanted[path] = wanted[target]!; delete wanted[target] }
    const shared: Record<string, { name: string; hash: string }> = Object.create(null)
    for (const [other, installed] of Object.entries(manifest.domains)) {
      if (other === key) continue
      for (const [path, hash] of Object.entries(installed.files)) shared[path] ??= { name: canonicalDomain(other), hash }
    }
    for (const skill of [...Object.values(domain.skills), ...Object.values(domain.roles ?? {}).map((role) => role.skill)]) {
      if (!skill || !/^[\w-]+$/.test(skill)) continue
      const path = skillPath(skill)
      const fallback = join(o.templates, "domains", "engineering", path.replace(".opencode/", ""))
      if (Object.hasOwn(wanted, path)) continue
      if (shared[path] && fileState(root, path, shared[path].hash) === "ok") wanted[path] = readFileSync(join(root, path))
      else if (existsSync(fallback)) wanted[path] = readFileSync(fallback)
    }
    const originals = { ...previous?.files }
    for (const path of Object.keys(wanted)) {
      if (legacy && Object.hasOwn(legacy, path)) originals[path] ??= legacy[path]!
    }
    const { plan, report, files } = planFiles(root, wanted, originals, migrate ? false : o.force, shared, true, migrate ? path : undefined, !migrate && o.replaceForeign === true)
    if (migrate) {
      const full = join(root, path)
      const current = existsSync(full) ? readFileSync(full) : undefined
      const update = plan.find((entry) => entry.path === path)
      if (current) {
        plan.unshift(planBackup(root, path, String(previous!.version), current))
        plan.push({ path })
      }
      if (update) update.path = target
      else if (current) plan.push({ path: target, data: current })
      const skipped = report.skipped.find((entry) => entry.path === path)
      if (skipped?.reason === "modified since install") {
        skipped.path = target
        skipped.reason = "modified (yours)"
      }
      files[target] = files[path]!
      delete files[path]
      delete manifest.domains[key]
    }
    const result = validate(root, domain, [...base, ...plan])
    for (const path of Object.keys(files)) {
      if (legacy) delete legacy[path]
    }
    manifest.domains[migrate ? name : key] = { version: result.version, content: result.content, files: sorted(files) }
    return { plan: [...plan, ...manifestPlan(root, manifest)], report }
  } catch (e) {
    if (e instanceof DomainError || e instanceof InitError) throw e
    throw invalid(name, e)
  }
}

export function installDomain(root: string, name: string, options: Options): DomainReport {
  const { plan, report } = planDomain(root, name, options)
  applyPlan(root, plan, options.write)
  return report
}

export function removeDomain(root: string, name: string) {
  const manifest = readManifest(root)
  const key = resolveInstalled(Object.keys(manifest.domains), name)
  name = canonicalDomain(name)
  if (name === "general") throw new DomainError("general_required", "Domain general is always installed.", "Leave general installed.")
  if (!Object.hasOwn(manifest.domains, key)) throw new DomainError("not_installed", `Domain ${name} is not installed.`)
  const installed = manifest.domains[key]!
  delete manifest.domains[key]
  const removed: string[] = [], kept: DomainReport["skipped"] = []
  const workflows = new Set<string>()
  const cfg = loadConfig(join(root, ".board"))
  for (const workflow of cfg.domains[name]?.workflows ?? []) workflows.add(workflow)
  for (const [path, hash] of Object.entries(installed.files)) {
    if (!/^(?:\.board\/(?:domains|workflows)\/[^/]+\.yaml|\.opencode\/(?:agents\/[^/]+\.md|skills\/[^/]+\/SKILL\.md))$/.test(path)
      || path.split("/").includes(".."))
      throw invalid(name, `Invalid manifest path ${path}.`)
    const other = Object.entries(manifest.domains).find(([, d]) => Object.hasOwn(d.files, path))
    const state = fileState(root, path, hash)
    if (other) kept.push({ path, reason: `used by domain ${other[0]}` })
    else if (state === "modified") kept.push({ path, reason: "modified" })
    else if (state === "ok") removed.push(path)
    if (path.startsWith(".board/workflows/")) workflows.add(path.slice(".board/workflows/".length, -5))
  }
  const board = Board.openReadOnly(join(root, ".board/log/events.ndjson"), cfg)
  try {
    const busy = board.list().filter((r) => workflows.has(r.workflow) && r.run.phase !== "done" && r.run.phase !== "failed")
    if (busy.length) throw new DomainError("domain_in_use", `Domain ${name} is in use by ${busy.map((r) => r.id).join(", ")}.`)
  } finally { board.close() }
  const dropped = new Set(removed.filter((path) => path.startsWith(".board/workflows/") && path.endsWith(".yaml")).map((path) => path.slice(".board/workflows/".length, -5)))
  const lost: string[] = []
  for (const name of dropped) {
    const workflow = cfg.workflows[name]
    if (!workflow) continue
    for (const kind of workflow.applies_to.split(",").map((k) => k.trim()).filter(Boolean)) {
      const still = Object.values(cfg.workflows).some((other) => other.name !== name && !dropped.has(other.name) && other.applies_to.split(",").some((k) => k.trim() === kind))
      if (!still && !lost.includes(kind)) lost.push(kind)
    }
  }
  applyPlan(root, [...removed.map((path) => ({ path })), ...manifestPlan(root, manifest)])
  for (const path of removed) {
    for (let dir = dirname(path); dir !== "." && existsSync(join(root, dir)); dir = dirname(dir)) {
      if (readdirSync(join(root, dir)).length) break
      rmdirSync(join(root, dir))
    }
  }
  const warn = lost.length ? `warn: ${lost.join(", ")} lose their workflow. Reinstall with \`openboard domain install ${name}\`.` : undefined
  return { removed, kept, warn }
}

export function reconcileAudit(installed: AuditData[], events: readonly { type: string; data: Record<string, unknown> }[]): Audit[] {
  const seen = new Map<string, Map<number, AuditData> | undefined>()
  for (const { type, data } of events) {
    if (type === "domain_renamed" && typeof data.from === "string" && typeof data.to === "string") {
      seen.delete(data.from)
      seen.set(data.to, undefined)
    }
    if (typeof data.name !== "string") continue
    if (type === "domain_removed") seen.delete(data.name)
    if (type === "domain_installed" && typeof data.version === "number") {
      const versions = seen.get(data.name) ?? new Map<number, AuditData>()
      versions.delete(data.version)
      versions.set(data.version, { name: data.name, version: data.version })
      seen.set(data.name, versions)
    }
  }
  const audit: Audit[] = []
  const names = new Set(installed.map((d) => d.name))
  for (const data of installed) {
    const { name, version } = data
    const alias = !seen.has(name) && [...seen.keys()].find((key) => !names.has(key) && canonicalDomain(key) === name)
    if (alias) {
      audit.push({ type: "domain_renamed", data: { from: alias, to: name } })
      seen.delete(alias)
    } else if (!seen.has(name) || seen.get(name)?.has(version) === false) {
      audit.push({ type: "domain_installed", data })
    }
  }
  for (const [name, versions] of seen) {
    if (!names.has(name)) audit.push({ type: "domain_removed", data: [...(versions?.values() ?? [])].at(-1) ?? { name } })
  }
  return audit
}

export function domainCommand(args: string[], root: string, templates: string, out: (s: string) => void): number {
  const [cmd, requested, force] = args
  const name = requested && canonicalDomain(requested)
  if (name && name !== requested && ["show", "install", "remove"].includes(cmd!)) out(`${requested} is now ${name}`)
  const lines = (entries: DomainReport["skipped"], label: string) => {
    for (const { path, reason } of entries) out(`  ${label}  ${path}: ${reason}`)
  }
  if (cmd === "list" && args.length === 1) {
    out("name  content  status  title")
    for (const d of listDomains(root, templates)) {
      const changes = [d.modified.length && "modified", d.missing.length && "missing"].filter(Boolean)
      const status = d.name === "general" && d.installed ? "always" : d.installed ? "installed" : "available"
      out(`${d.name}  ${d.content}  ${status}  ${d.title}${changes.length ? ` (${changes.join(", ")})` : ""}`)
      const path = join(root, d.path)
      let detail: ReturnType<typeof parseDomain> | undefined
      try {
        detail = d.installed && existsSync(path)
          ? parseDomain(d.name, readFileSync(path, "utf8"))
          : templateDomain(templates, d.name)
      } catch { /* unavailable or invalid */ }
      if (detail) {
        out(`  roles: ${Object.keys(detail.roles ?? {}).join(", ") || "none"}`)
        out(`  owns: ${(detail.owns ?? []).join(", ") || "none"}`)
        out(`  screens: ${(detail.screens ?? []).map((s) => s.title).join(", ") || "none"}`)
        out(`  handoffs: ${(detail.handoffs ?? []).map((h) => `${h.kind} on ${h.on} → ${h.to}`).join(", ") || "none"}`)
      }
    }
  } else if (cmd === "show" && name && args.length === 2) {
    const state = listDomains(root, templates).find((d) => d.name === name)
    const path = join(root, state?.path ?? descriptor(name))
    const d = state?.installed && existsSync(path)
      ? parseDomain(name, readFileSync(path, "utf8")) : templateDomain(templates, name)
    out(`${d.title}\n${d.summary}\nContent: ${d.content}\nWorkflows: ${d.workflows.join(", ")}`)
    out(`Roles: ${Object.keys(d.roles ?? {}).join(", ") || "none"}\nSkills: ${Object.entries(d.skills).map(([role, skill]) => `${role}=${skill}`).join(", ")}`)
    out(`Owns: ${(d.owns ?? []).join(", ") || "none"}`)
    out(`Screens: ${(d.screens ?? []).map((s) => s.title).join(", ") || "none"}`)
    out(`Handoffs: ${(d.handoffs ?? []).map((h) => `${h.kind} on ${h.on} → ${h.to}`).join(", ") || "none"}`)
    out(`Ready: ${d.ready}\nDone: ${d.done}\nFiles: ${state?.installed ? "installed" : "available"}`)
    const manifest = readManifest(root)
    const files = manifest.domains[resolveInstalled(Object.keys(manifest.domains), name)]?.files
    for (const [path, hash] of Object.entries(files ?? {})) out(`  ${fileState(root, path, hash)}  ${path}`)
  } else if (cmd === "install" && name && (args.length === 2 || (args.length === 3 && force === "--force"))) {
    const r = installDomain(root, name, { templates, force: force === "--force", replaceForeign: force === "--force" })
    out(`${name}: ${r.created.length} created, ${r.updated.length} updated, ${r.unchanged.length} unchanged, ${r.skipped.length} left alone`)
    for (const { path, domain } of r.sharedUnchanged) out(`  unchanged  ${path}: shared with ${domain}, unchanged`)
    lines(r.skipped, "left alone")
  } else if (cmd === "remove" && name && args.length === 2) {
    const r = removeDomain(root, name)
    out(`${name}: ${r.removed.length} removed, ${r.kept.length} kept`)
    if (r.warn) out(r.warn)
    lines(r.kept, "kept")
  } else {
    throw new DomainError("usage", "Usage: openboard domain list | show <name> | install <name> [--force] | remove <name>")
  }
  return 0
}
