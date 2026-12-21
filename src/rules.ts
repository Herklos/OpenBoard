import { createHash } from "node:crypto"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { isMap, isSeq, parse, parseDocument, type Document, type YAMLMap, type YAMLSeq } from "yaml"
import { BoardError } from "./store.ts"

declare const OPENBOARD_STANDARD_RULES: string

const RULE_ID = /^[A-Z][A-Z0-9]{0,15}$/
const LINE = 200
const STATUSES = ["changed", "declined", "added"] as const

export type RuleStatus = "standard" | "changed" | "declined" | "added"
export type RuleRow = { id: string; text: string; source: "standard" | "repo"; status: RuleStatus; note?: string }
export type RuleList = { version: string; rules: RuleRow[] }

type RepoRow = { id: string; status: "changed" | "declined" | "added"; text?: string; note?: string }

function standardText(): string {
  if (typeof OPENBOARD_STANDARD_RULES === "string") return OPENBOARD_STANDARD_RULES
  return readFileSync(fileURLToPath(new URL("../templates/rules/standard.yaml", import.meta.url)), "utf8")
}

function standardRules(): { id: string; text: string }[] {
  const value = parse(standardText())
  if (!Array.isArray(value)) return []
  const rows: { id: string; text: string }[] = []
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    if (typeof row.id !== "string" || typeof row.text !== "string") continue
    rows.push({ id: row.id, text: row.text })
  }
  return rows
}

function rulesPath(boardDir: string): string {
  return join(boardDir, "rules.yaml")
}

export function rulesVersion(boardDir: string): string {
  const path = rulesPath(boardDir)
  if (!existsSync(path)) return "0"
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16)
}

function parsedRules(boardDir: string): unknown {
  const path = rulesPath(boardDir)
  if (!existsSync(path)) return undefined
  try { return parse(readFileSync(path, "utf8")) } catch { return undefined }
}

export function rulesVersionNum(boardDir: string): number {
  const value = parsedRules(boardDir)
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0
  const version = (value as { version?: unknown }).version
  return typeof version === "number" && Number.isInteger(version) && version >= 0 ? version : 0
}

export function nextLocalRuleId(boardDir: string): string {
  let next = 1
  for (const rule of readRules(boardDir).rules) {
    const match = /^L(\d+)$/.exec(rule.id)
    if (match) next = Math.max(next, Number(match[1]) + 1)
  }
  return `L${next}`
}

function versionMatches(boardDir: string, version: string): boolean {
  if (version === rulesVersion(boardDir)) return true
  const value = parsedRules(boardDir)
  const explicit = !!value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, "version")
  return explicit && /^\d+$/.test(version) && Number(version) === rulesVersionNum(boardDir)
}

function oneLine(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string" || /\p{Cc}/u.test(value) || value.includes("\n") || value.length > LINE)
    throw new BoardError("invalid", `${label} is one line of at most ${LINE} characters.`, "Shorten it.")
  const text = value.trim()
  if (!text) return undefined
  return text
}

function repoRows(boardDir: string): RepoRow[] {
  const value = parsedRules(boardDir)
  const list = Array.isArray(value) ? value : value && typeof value === "object" && Array.isArray((value as { rules?: unknown }).rules) ? (value as { rules: unknown[] }).rules : undefined
  if (!list) return []
  const rows: RepoRow[] = []
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    if (typeof row.id !== "string" || !RULE_ID.test(row.id)) continue
    if (row.status !== "changed" && row.status !== "declined" && row.status !== "added") continue
    const text = typeof row.text === "string" ? row.text : undefined
    const note = typeof row.note === "string" ? row.note : undefined
    rows.push({ id: row.id, status: row.status, ...(text ? { text } : {}), ...(note ? { note } : {}) })
  }
  return rows
}

export function readRules(boardDir: string): RuleList {
  const standard = new Map(standardRules().map((rule) => [rule.id, rule]))
  const rules: RuleRow[] = standardRules().map((rule) => ({ id: rule.id, text: rule.text, source: "standard", status: "standard" }))
  const extra: RuleRow[] = []
  for (const row of repoRows(boardDir)) {
    const base = standard.get(row.id)
    if (row.status === "added" || !base) {
      extra.push({ id: row.id, text: row.text ?? "", source: "repo", status: row.status === "declined" ? "declined" : "added", ...(row.note ? { note: row.note } : {}) })
      continue
    }
    const current = rules.find((rule) => rule.id === row.id)
    if (!current) continue
    current.status = row.status
    if (row.status === "changed" && row.text) current.text = row.text
    if (row.note) current.note = row.note
  }
  return { version: rulesVersion(boardDir), rules: [...rules, ...extra] }
}

export function activeRules(boardDir: string): { id: string; text: string }[] {
  return readRules(boardDir).rules.filter((rule) => rule.status !== "declined" && rule.text).map(({ id, text }) => ({ id, text }))
}

function knownIds(boardDir: string): { standard: Set<string>; repo: Set<string> } {
  return {
    standard: new Set(standardRules().map((rule) => rule.id)),
    repo: new Set(repoRows(boardDir).map((rule) => rule.id)),
  }
}

export function ruleChangeArgs(raw: Record<string, unknown>): { error: string; field?: string; message?: string } | { args: Record<string, unknown> } {
  const id = raw.id
  const status = raw.status
  const version = raw.version
  if (typeof id !== "string" || !RULE_ID.test(id)) return { error: "invalid", field: "id" }
  if (typeof status !== "string" || !(STATUSES as readonly string[]).includes(status)) return { error: "invalid", field: "status" }
  if (typeof version !== "string" || !version) return { error: "invalid", field: "version" }
  if (raw.text !== undefined && (typeof raw.text !== "string" || raw.text.length > LINE)) return { error: "invalid", field: "text" }
  if (raw.note !== undefined && (typeof raw.note !== "string" || raw.note.length > LINE)) return { error: "invalid", field: "note" }
  const args: Record<string, unknown> = { id, status, version }
  if (typeof raw.text === "string") args.text = raw.text
  if (typeof raw.note === "string") args.note = raw.note
  return { args }
}

export function applyRuleChange(boardDir: string, args: Record<string, unknown>): void {
  const shaped = ruleChangeArgs(args)
  if ("error" in shaped) throw new BoardError(shaped.error, "Invalid rule change.", "Pass id, status and version.")
  const { id, status, version } = shaped.args as { id: string; status: RepoRow["status"]; version: string }
  if (!versionMatches(boardDir, version))
    throw new BoardError("stale_rules", "The rules file changed.", "Reload the rules and send the version you read.")
  const text = oneLine(shaped.args.text, "text")
  const noteKey = Object.hasOwn(shaped.args, "note")
  const note = oneLine(shaped.args.note, "note")
  const known = knownIds(boardDir)
  if (status === "added") {
    if (known.standard.has(id)) throw new BoardError("invalid", `${id} is a standard rule.`, "Change or decline it.")
    if (!text) throw new BoardError("invalid", "An added rule needs text.", "Write the statement.")
  } else if (!known.standard.has(id) && !known.repo.has(id)) {
    throw new BoardError("not_found", `${id} is not a rule.`, "Use a standard id, or add the rule.")
  }
  if (status === "changed" && !known.standard.has(id)) throw new BoardError("invalid", `${id} is not a standard rule.`, "Use status added.")
  if (status === "changed" && !text) throw new BoardError("invalid", "A changed rule needs text.", "Write the statement.")
  if (status === "declined" && !note) throw new BoardError("invalid", "A declined rule needs a note.", "Say why.")
  const path = rulesPath(boardDir)
  const { doc, list } = rulesDocument(boardDir)
  const items = list.items as unknown[]
  let found = items.find((item): item is YAMLMap => isMap(item) && item.get("id") === id)
  if (!found) {
    found = doc.createNode({ id, status }) as YAMLMap
    items.push(found)
  }
  found.set("status", status)
  if (text) found.set("text", text)
  if (note) found.set("note", note)
  else if (noteKey) found.delete("note")
  saveRulesDocument(path, doc)
}

function rulesDocument(boardDir: string): { doc: Document; list: YAMLSeq } {
  const path = rulesPath(boardDir)
  const current = existsSync(path) ? readFileSync(path, "utf8") : ""
  const doc = parseDocument(current.trim() ? current : "[]\n")
  if (doc.errors.length) throw new BoardError("invalid", ".board/rules.yaml is not valid YAML.", "Fix the file.")
  if (isMap(doc.contents)) {
    const rules = doc.get("rules")
    if (!isSeq(rules)) throw new BoardError("invalid", ".board/rules.yaml rules must be a list.", "Use a list of rules.")
    return { doc, list: rules }
  }
  if (doc.contents != null && !isSeq(doc.contents)) throw new BoardError("invalid", ".board/rules.yaml must be a list or a versioned mapping.", "Fix the file.")
  const list = (isSeq(doc.contents) ? doc.contents : doc.createNode([])) as YAMLSeq
  const map = doc.createNode({}) as YAMLMap
  map.set("rules", list)
  ;(doc as { contents: unknown }).contents = map
  return { doc, list }
}

function saveRulesDocument(path: string, doc: Document): void {
  if (!isMap(doc.contents)) throw new BoardError("invalid", ".board/rules.yaml must be a versioned mapping.", "Fix the file.")
  const current = doc.contents.get("version")
  const prev = typeof current === "number" && Number.isInteger(current) && current >= 0 ? current : 0
  doc.contents.set("version", prev + 1)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, String(doc))
  renameSync(tmp, path)
}
