import { createHash } from "node:crypto"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { isMap, isSeq, parse, parseDocument, type YAMLMap } from "yaml"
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

function oneLine(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string" || /\p{Cc}/u.test(value) || value.includes("\n") || value.length > LINE)
    throw new BoardError("invalid", `${label} is one line of at most ${LINE} characters.`, "Shorten it.")
  const text = value.trim()
  if (!text) return undefined
  return text
}

function repoRows(boardDir: string): RepoRow[] {
  const path = rulesPath(boardDir)
  if (!existsSync(path)) return []
  let value: unknown
  try { value = parse(readFileSync(path, "utf8")) } catch { return [] }
  if (!Array.isArray(value)) return []
  const rows: RepoRow[] = []
  for (const item of value) {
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
  if (version !== rulesVersion(boardDir))
    throw new BoardError("stale_rules", "The rules file changed.", "Reload the rules and send the version you read.")
  const text = oneLine(shaped.args.text, "text")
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
  const current = existsSync(path) ? readFileSync(path, "utf8") : ""
  const doc = parseDocument(current.trim() ? current : "[]\n")
  if (doc.errors.length) throw new BoardError("invalid", ".board/rules.yaml is not valid YAML.", "Fix the file.")
  if (doc.contents == null) (doc as { contents: unknown }).contents = doc.createNode([])
  const list = doc.contents
  if (!isSeq(list)) throw new BoardError("invalid", ".board/rules.yaml must be a list.", "Use a list of rules.")
  const items = list.items as unknown[]
  let found = items.find((item): item is YAMLMap => isMap(item) && item.get("id") === id)
  if (!found) {
    found = doc.createNode({ id, status }) as YAMLMap
    items.push(found)
  }
  found.set("status", status)
  if (text) found.set("text", text)
  if (note) found.set("note", note)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, String(doc))
  renameSync(tmp, path)
}
