import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { isMap, isPair, isScalar, parse, parseDocument, type Document, type Node, type Pair, type YAMLMap } from "yaml"
import { familyOf, loadConfig, parseRole, type Config, type RoleClass } from "./config.ts"
import { parseRoutingConfig, ROUTING_LIVE, routingDefaultValues } from "./routing/config.ts"
import { listDomains } from "./domain.ts"
import { unified } from "./fallback/diff.ts"
import { providerProblem } from "./fallback/providers.ts"
import { withConfigLock, writeAtomic } from "./install.ts"

export type Apply = "live" | "restart" | "next_session"

const CONFIG_FILE = ".board/config.yaml"
const ROLE_FIELDS = ["check", "independent_of", "isolation", "description", "skill", "writes"] as const
const LIMIT_CLASSES = ["manager", "executor", "validator"] as const
const LIVE = [
  "runner.enabled", "runner.max_concurrent", "runner.max_per_role", "runner.max_sessions_per_day",
  "runner.require_configured_model", "runner.breaker.max_failures_per_day", "lease_minutes", "avatar_seed",
  "runner.base_branch", "runner.worktrees_dir", "approvals.delegate", "approvals.keep",
  "observability.terminal", "observability.show", "observability.keep_days", "observability.log_file",
  "usage.warn", "usage.stop", "usage.warn.tokens", "usage.warn.cost", "usage.stop.tokens", "usage.stop.cost",
  "families", "attachments.commit", "remote.allow_http_decisions", ...ROUTING_LIVE,
  ...LIMIT_CLASSES.flatMap((name) => [
    `runner.limits.${name}.max_steps_per_session`,
    `runner.limits.${name}.idle_stop_seconds`,
  ]),
]
const RESTART = new Set(["server.lock_retry_seconds"])

export class SettingsError extends Error {
  readonly code: "settings_stale" | "settings_invalid" | "settings_readonly" | "settings_unreadable"
  readonly file?: string
  readonly version?: string
  readonly key?: string
  constructor(code: SettingsError["code"], message: string, extra: { file?: string; version?: string; key?: string } = {}) {
    super(message)
    this.name = "SettingsError"
    this.code = code
    this.file = extra.file
    this.version = extra.version
    this.key = extra.key
  }
}

export type SettingsChange = { key: string; value?: unknown; reset?: boolean }

export type SettingsWrite = {
  files?: Record<string, string>
  changes: SettingsChange[]
  dryRun?: boolean
}

export type SettingsFileResult = {
  path: string
  version: string
  diff: string
  lines: { key: string; apply: Apply }[]
}

const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex")

const readBytes = (path: string) => {
  try { return readFileSync(path) } catch { return Buffer.alloc(0) }
}

export function applyOf(key: string): Apply | undefined {
  if (RESTART.has(key)) return "restart"
  if (key === "providers" || /^roles\.[a-z][a-z0-9_-]*\.providers$/.test(key)) return "next_session"
  if (/^models\.[a-z][a-z0-9_-]*$/.test(key)) return "next_session"
  if (/^roles\.[a-z][a-z0-9_-]*\.(check|independent_of|isolation|description|skill|writes)$/.test(key)) return "next_session"
  if (LIVE.includes(key)) return "live"
  return undefined
}

let cachedDefaults: Config | undefined
function defaultConfig(): Config {
  if (cachedDefaults) return cachedDefaults
  const dir = mkdtempSync(join(tmpdir(), "ob-settings-defaults-"))
  try { cachedDefaults = loadConfig(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
  return cachedDefaults
}

function absent<T>(value: T | undefined): T | null {
  return value === undefined ? null : value
}

function flatDefaults(cfg: Config): Record<string, unknown> {
  const warn = cfg.usage?.warn
  const stop = cfg.usage?.stop
  const out: Record<string, unknown> = {
    "runner.enabled": cfg.runner.enabled,
    "runner.max_concurrent": cfg.runner.max_concurrent,
    "runner.max_per_role": cfg.runner.max_per_role,
    "runner.max_sessions_per_day": cfg.runner.max_sessions_per_day,
    "runner.require_configured_model": cfg.runner.require_configured_model,
    "runner.breaker.max_failures_per_day": cfg.runner.breaker.max_failures_per_day,
    "runner.base_branch": absent(cfg.runner.base_branch),
    "runner.worktrees_dir": absent(cfg.runner.worktrees_dir),
    "lease_minutes": cfg.leaseMinutes, "avatar_seed": null,
    "approvals.delegate": cfg.approvals.delegate,
    "approvals.keep": cfg.approvals.keep,
    "observability.terminal": cfg.observability.terminal,
    "observability.show": cfg.observability.show,
    "observability.keep_days": cfg.observability.keep_days,
    "observability.log_file": cfg.observability.log_file,
    "usage.warn": warn ?? {},
    "usage.stop": absent(stop),
    "usage.warn.tokens": absent(warn?.tokens),
    "usage.warn.cost": absent(warn?.cost),
    "usage.stop.tokens": absent(stop?.tokens),
    "usage.stop.cost": absent(stop?.cost),
    "families": cfg.families, "attachments.commit": false, ...routingDefaultValues(), "providers": absent(cfg.providers),
    "server.lock_retry_seconds": cfg.lockRetrySeconds, "remote.allow_http_decisions": cfg.remote.allow_http_decisions,
  }
  for (const name of LIMIT_CLASSES) {
    out[`runner.limits.${name}.max_steps_per_session`] = cfg.runner.class_limits[name].max_steps_per_session
    out[`runner.limits.${name}.idle_stop_seconds`] = cfg.runner.class_limits[name].idle_stop_seconds
  }
  return out
}

function roleFieldDefaults(name: string, className: RoleClass): Record<string, unknown> {
  const parsed = parseRole(name, { class: className }) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const field of ROLE_FIELDS) out[`roles.${name}.${field}`] = absent(parsed[field])
  out[`roles.${name}.providers`] = null
  return out
}

function agentFiles(root: string): string[] {
  const dir = join(root, ".opencode", "agents")
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((name) => name.endsWith(".md")).sort().map((name) => `.opencode/agents/${name}`)
}

function modelOfFile(text: string): string | undefined {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const found = front && /^model:[ \t]*(.*)$/m.exec(front[1])
  const model = found?.[1]?.trim()
  return model && model.includes("/") ? model : undefined
}

function syntaxProblem(text: string): string | undefined {
  if (!text.trim()) return
  const doc = parseDocument(text, { prettyErrors: false })
  const err = doc.errors[0]
  if (!err) return
  const line = err.linePos?.[0]?.line ?? (typeof err.pos === "number" && err.pos >= 0 ? text.slice(0, err.pos).split("\n").length : undefined)
  return line ? `${err.message} (line ${line})` : `${err.message} (line 1)`
}

function dig(raw: unknown, parts: string[]): { found: boolean; value: unknown } {
  let cur = raw
  for (const part of parts) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur) || !Object.hasOwn(cur as object, part)) return { found: false, value: undefined }
    cur = (cur as Record<string, unknown>)[part]
  }
  return { found: true, value: cur }
}

export function readSettings(root: string, opts: { templates?: string; offered?: Iterable<string> } = {}) {
  const configPath = join(root, CONFIG_FILE)
  const bytes = readBytes(configPath)
  const text = bytes.toString("utf8")
  const version = sha(bytes)
  const problem = syntaxProblem(text)
  const defaults = flatDefaults(defaultConfig())
  const versions: Record<string, string> = { [CONFIG_FILE]: version }
  for (const file of agentFiles(root)) versions[file] = sha(readBytes(join(root, file)))
  const rules = problem ? defaultConfig().families : familiesOf(text)
  const models: Record<string, { model?: string; family?: string; version: string }> = {}
  for (const file of agentFiles(root)) {
    const role = file.slice(".opencode/agents/".length, -".md".length)
    const body = readBytes(join(root, file)).toString("utf8")
    const model = modelOfFile(body)
    models[role] = {
      ...(model ? { model, family: familyOf(model, rules) } : {}),
      version: versions[file]!,
    }
  }
  const offered = opts.offered ? [...opts.offered].filter((model) => model.includes("/")).sort().map((model) => ({ model, family: familyOf(model, rules) })) : undefined
  const packs = opts.templates ? listDomains(root, opts.templates).map((domain) => ({
    name: domain.name,
    title: domain.title,
    installed: domain.installed,
    installable: existsSync(join(opts.templates!, "domains", domain.name, "domain.yaml")),
  })) : []
  const apply: Record<string, Apply> = {}
  for (const key of [...LIVE, ...RESTART, "providers"]) apply[key] = applyOf(key)!
  const values: Record<string, unknown> = {}
  if (!problem && text.trim()) {
    const raw = parse(text) ?? {}
    const consider = [...LIVE, ...RESTART, "providers"]
    const roles = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>).roles : undefined
    if (roles && typeof roles === "object" && !Array.isArray(roles)) {
      for (const name of Object.keys(roles)) {
        if (!/^[a-z][a-z0-9_-]*$/.test(name)) continue
        const rawRole = (roles as Record<string, unknown>)[name]
        const className = rawRole && typeof rawRole === "object" && !Array.isArray(rawRole) && LIMIT_CLASSES.includes((rawRole as { class?: RoleClass }).class as RoleClass)
          ? (rawRole as { class: RoleClass }).class
          : "executor"
        Object.assign(defaults, roleFieldDefaults(name, className))
        for (const field of ROLE_FIELDS) consider.push(`roles.${name}.${field}`)
        consider.push(`roles.${name}.providers`)
      }
    }
    for (const key of consider) {
      apply[key] = applyOf(key)!
      const hit = dig(raw, key.split("."))
      if (hit.found) values[key] = hit.value
    }
  }
  return {
    version,
    path: CONFIG_FILE,
    versions,
    values,
    defaults,
    apply,
    errors: problem ? [problem] : [],
    models,
    families: { rules, ...(offered ? { offered } : {}) },
    packs,
    stop: { paused: existsSync(join(root, ".board", "runner.stop")) },
    ...(problem ? { readonly: { reason: problem } } : {}),
  }
}

function familiesOf(text: string): Config["families"] {
  try {
    const raw = text.trim() ? parse(text) : undefined
    const families = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { families?: unknown }).families : undefined
    if (Array.isArray(families) && families.every((entry) => typeof entry?.contains === "string" && typeof entry?.family === "string")) return families
  } catch { /* defaults */ }
  return defaultConfig().families
}

function roleOfModelKey(key: string): string | undefined {
  const match = /^models\.([a-z][a-z0-9_-]*)$/.exec(key)
  return match?.[1]
}

function fileFor(key: string): string {
  const role = roleOfModelKey(key)
  return role ? `.opencode/agents/${role}.md` : CONFIG_FILE
}

function formatInline(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "string") {
    if (/^[A-Za-z0-9_./@+-]+$/.test(value) && !/^(true|false|null|yes|no)$/i.test(value)) return value
    return JSON.stringify(value)
  }
  if (Array.isArray(value) && value.every((item) => ["string", "number", "boolean"].includes(typeof item)))
    return `[${value.map((item) => typeof item === "string" ? /^[A-Za-z0-9_./@+-]+$/.test(item) && !/^(true|false|null|yes|no)$/i.test(item) ? item : JSON.stringify(item) : String(item)).join(", ")}]`
  throw new SettingsError("settings_invalid", "that value must be a scalar or a list of scalars")
}
function pairIn(map: YAMLMap | null | undefined, name: string): Pair | undefined {
  if (!map || !isMap(map)) return
  for (const item of map.items) if (isPair(item) && isScalar(item.key) && item.key.value === name) return item
}

function nodeAt(doc: Document, parts: string[]): { parent: YAMLMap | null; pair?: Pair; missing: string[]; blocked?: boolean } {
  let parent = isMap(doc.contents) ? doc.contents : null
  for (let i = 0; i < parts.length; i++) {
    const pair = pairIn(parent, parts[i]!)
    if (!pair) return { parent, missing: parts.slice(i) }
    if (i === parts.length - 1) return { parent, pair, missing: [] }
    if (!isMap(pair.value)) return { parent: null, pair, missing: parts.slice(i + 1), blocked: true }
    parent = pair.value as YAMLMap
  }
  return { parent, missing: [] }
}
function directIndent(text: string, parent: YAMLMap | null): string {
  const pair = parent?.items.find((item) => isPair(item))
  const start = pair && isPair(pair) ? (pair.key as Node | undefined)?.range?.[0] : undefined
  if (start === undefined) return parent ? "  " : ""
  let at = start; while (at > 0 && text[at - 1] !== "\n") at--; return text.slice(at, start)
}

function render(parts: string[], value: unknown, indent: string): string {
  if (parts.length === 1) return `${indent}${parts[0]}: ${formatInline(value)}\n`
  return `${indent}${parts[0]}:\n${render(parts.slice(1), value, `${indent}  `)}`
}

function editConfig(text: string, change: SettingsChange): string {
  const doc = parseDocument(text.length ? text : "")
  const parts = change.key.split(".")
  const found = nodeAt(doc, parts)
  if (change.reset || change.value === null) {
    const key0 = found.pair?.key as Node | undefined
    const at = key0?.range?.[0]
    let line = at ?? 0; if (at !== undefined) while (line > 0 && text[line - 1] !== "\n") line--
    if (at !== undefined && (found.pair?.value as Node | undefined)?.range && (found.parent?.flow || text.slice(line, at).trim())) {
      doc.deleteIn(parts)
      for (let n = parts.length - 1; n > 0; n--) { const node = doc.getIn(parts.slice(0, n), true); if (!(isMap(node) && node.items.length === 0)) break; doc.deleteIn(parts.slice(0, n)) }
      return doc.toString()
    }
    let out = text
    for (let n = parts.length; n > 0; n--) {
      const pair = nodeAt(parseDocument(out), parts.slice(0, n)).pair
      const value = pair?.value as Node | null | undefined
      const key = pair?.key as Node | undefined
      if (n < parts.length && !(value == null || (isMap(value) && value.items.length === 0) || (isScalar(value) && value.value == null))) break
      if (!key?.range || (n === parts.length && !value?.range)) return n === parts.length ? text : out
      let start = key.range[0]; while (start > 0 && out[start - 1] !== "\n") start--
      let end = value?.range?.[2] ?? key.range[2]; if (out[end - 1] !== "\n" && out[end] === "\n") end++
      out = out.slice(0, start) + out.slice(end)
    }
    return out
  }
  if (found.blocked) { doc.deleteIn(parts.slice(0, parts.length - found.missing.length)); doc.setIn(parts, change.value); return doc.toString() }
  if (found.parent?.flow) { doc.setIn(parts, change.value); return doc.toString() }
  const valueNode = found.pair?.value as Node | undefined
  if (valueNode?.range && !formatInline(change.value).includes("\n")) {
    const start = valueNode.range[0], end = valueNode.range[1], inline = formatInline(change.value)
    const needsBreak = text.slice(start, end).includes("\n") && text[end] !== "\n"
    return text.slice(0, start) + inline + (needsBreak ? "\n" : "") + text.slice(end)
  }
  if (!found.missing.length) throw new SettingsError("settings_invalid", `${change.key} cannot be replaced in place`, { key: change.key })
  const parent = found.parent, indent = directIndent(text, parent), block = render(found.missing, change.value, indent)
  const at = parent?.range ? parent.range[2] : text.length
  const pad = at > 0 && text[at - 1] !== "\n" ? "\n" : ""
  return text.slice(0, at) + pad + block + text.slice(at)
}

function editModel(text: string, model: string, key: string): string {
  if (!/^[^/\s]+\/\S+$/.test(model)) throw new SettingsError("settings_invalid", "model must be provider/model", { key })
  const fence = /^---\r?\n[\s\S]*?\r?\n---/.exec(text)
  if (!fence) throw new SettingsError("settings_invalid", "agent file has no frontmatter", { key })
  const line = /^model:[^\n]*/m.exec(fence[0])
  if (!line) throw new SettingsError("settings_invalid", "agent file has no model line", { key })
  const block = fence[0].slice(0, line.index) + `model: ${model}` + fence[0].slice(line.index + line[0].length)
  return text.slice(0, fence.index) + block + text.slice(fence.index + fence[0].length)
}

const keyFrom = (message: string, keys: string[]) => [...keys].sort((a, b) => b.length - a.length).find((key) => message.includes(key)) ?? keys[0] ?? "config"

function checkConfig(root: string, text: string, keys: string[]): Config {
  const staged = mkdtempSync(join(tmpdir(), "ob-settings-"))
  try {
    const board = join(root, ".board")
    for (const name of ["domains", "workflows"]) {
      const source = join(board, name)
      if (existsSync(source)) cpSync(source, join(staged, name), { recursive: true })
    }
    writeFileSync(join(staged, "config.yaml"), text)
    try {
      const cfg = loadConfig(staged)
      if (cfg.runner.error) throw new SettingsError("settings_invalid", cfg.runner.error, { key: keyFrom(cfg.runner.error, keys) })
      const raw = parse(text) as { routing?: unknown } | null
      const routingError = raw && typeof raw === "object" ? parseRoutingConfig(raw.routing).error : undefined
      if (routingError) throw new SettingsError("settings_invalid", routingError, { key: keyFrom(routingError, keys) })
      return cfg
    } catch (error) {
      if (error instanceof SettingsError) throw error
      const message = error instanceof Error ? error.message : String(error)
      throw new SettingsError("settings_invalid", message, { key: keyFrom(message, keys) })
    }
  } finally { rmSync(staged, { recursive: true, force: true }) }
}

function assertIndependent(cfg: Config, models: Record<string, string | undefined>) {
  for (const [role, spec] of Object.entries(cfg.roles)) {
    const other = spec.independent_of
    if (!other) continue
    const left = models[role]
    const right = models[other]
    if (!left || !right) continue
    const family = familyOf(left, cfg.families)
    if (family === familyOf(right, cfg.families))
      throw new SettingsError("settings_invalid", `The work was produced by the ${family} family; its verifier must be a different family.`, { key: `models.${role}` })
  }
}

export function writeSettings(root: string, input: SettingsWrite): { files: SettingsFileResult[] } { return withConfigLock(root, () => writeSettingsBody(root, input)) }
function writeSettingsBody(root: string, input: SettingsWrite): { files: SettingsFileResult[] } {
  const currentPath = join(root, CONFIG_FILE)
  const currentText = readBytes(currentPath).toString("utf8")
  const problem = syntaxProblem(currentText)
  if (problem) throw new SettingsError("settings_unreadable", problem, { file: CONFIG_FILE })
  const changes = input.changes ?? []
  for (const change of changes) {
    if (!applyOf(change.key)) throw new SettingsError("settings_readonly", `${change.key} is read-only`, { key: change.key })
    const problem = change.key === "avatar_seed" && !change.reset && !/^v1-[0-9a-f]{16}$/.test(String(change.value)) ? "avatar_seed must look like v1- and 16 hex digits." : providerProblem(change)
    if (problem) throw new SettingsError("settings_invalid", problem, { key: change.key })
  }
  const touched = new Map<string, SettingsChange[]>()
  for (const change of changes) {
    const path = fileFor(change.key)
    const list = touched.get(path) ?? []
    list.push(change)
    touched.set(path, list)
  }
  const versions = input.files ?? {}
  for (const path of touched.keys()) {
    const version = sha(readBytes(join(root, path)))
    if (versions[path] !== version) throw new SettingsError("settings_stale", `${path} changed`, { file: path, version })
  }
  const next = new Map<string, string>()
  for (const [path, list] of touched) {
    let text = readBytes(join(root, path)).toString("utf8")
    for (const change of list) {
      text = roleOfModelKey(change.key)
        ? editModel(text, String(change.value ?? ""), change.key)
        : editConfig(text, change)
    }
    if (path === CONFIG_FILE) {
      const broken = syntaxProblem(text)
      if (broken) throw new SettingsError("settings_invalid", broken, { key: list[0]!.key })
    }
    next.set(path, text)
  }
  const configKeys = (touched.get(CONFIG_FILE) ?? []).map((change) => change.key)
  const configText = next.get(CONFIG_FILE) ?? currentText
  const cfg = checkConfig(root, configText, configKeys.length ? configKeys : ["config"])
  const models: Record<string, string | undefined> = {}
  for (const file of agentFiles(root)) {
    const role = file.slice(".opencode/agents/".length, -3)
    const text = next.get(file) ?? readBytes(join(root, file)).toString("utf8")
    models[role] = modelOfFile(text)
  }
  for (const [path, text] of next) {
    const role = path.startsWith(".opencode/agents/") ? path.slice(".opencode/agents/".length, -3) : ""
    if (role) models[role] = modelOfFile(text)
  }
  assertIndependent(cfg, models)
  const files: SettingsFileResult[] = [...next.entries()].map(([path, text]) => ({
    path,
    version: sha(text),
    diff: unified(path, readBytes(join(root, path)).toString("utf8"), text),
    lines: (touched.get(path) ?? []).map((change) => ({ key: change.key, apply: applyOf(change.key)! })),
  }))
  if (!input.dryRun) {
    for (const [path, text] of next) {
      const dest = join(root, path)
      mkdirSync(dirname(dest), { recursive: true })
      writeAtomic(dest, text)
    }
  }
  return { files }
}
export function setPaused(root: string, paused: boolean): { paused: boolean } {
  const path = join(root, ".board", "runner.stop")
  mkdirSync(dirname(path), { recursive: true })
  if (paused) writeAtomic(path, ""); else rmSync(path, { force: true })
  return { paused: existsSync(path) }
}
