import { sanitizeProviderText } from "../cause.ts"
import { checkFieldTypes } from "../guards.ts"
import type { FlowEntry } from "../config.ts"
import { LINK_TYPES, BoardError, limits, hasNew, isObject, type FieldExists, type Fields, type Link } from "./types.ts"

export function fieldError(subject: string, path: string, rule: string, next: string): never {
  throw new BoardError("schema_invalid", `${subject}: ${path} ${rule}`, next)
}

export function plainObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function unknownField(subject: string, value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fieldError(subject, path, `has unknown key ${key}.`, `Remove ${key}.`)
  }
}

export function listed(allowed: readonly string[]): string {
  return allowed.join(", ").replace(/, ([^,]*)$/, " or $1")
}

export function asList(value: unknown, max: number, subject: string, path: string): unknown[] {
  if (!Array.isArray(value) || value.length > max)
    fieldError(subject, path, `must be a list of ${max} items or fewer.`, `Remove items until ${path} has at most ${max}.`)
  return value
}

export function asText(value: unknown, max: number, subject: string, path: string): string {
  if (typeof value !== "string" || value.length > max)
    fieldError(subject, path, `must be a string of ${max} characters or fewer.`, `Shorten ${path} to ${max} characters or fewer.`)
  return value
}

export function oneOf(value: unknown, allowed: readonly string[], subject: string, path: string, next: string): string {
  if (typeof value !== "string" || !allowed.includes(value)) fieldError(subject, path, `must be ${listed(allowed)}.`, next)
  return value
}

/** ISO-8601 timestamp with a time and Z or a numeric offset. Date-only values are refused. */
export function isIsoTimestamp(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return false
  const frac = match[7]
  const ms = frac ? Number(frac.slice(1).padEnd(3, "0").slice(0, 3)) : 0
  let expected = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  const offset = match[8] ?? ""
  if (offset !== "Z") {
    const oh = Number(match[9])
    const om = Number(match[10])
    if (oh > 23 || om > 59) return false
    const sign = offset.startsWith("-") ? -1 : 1
    expected -= sign * ((oh * 60) + om) * 60_000
  }
  return Date.parse(value) === expected
}

export function httpUrl(value: unknown, subject: string, path: string): string {
  const rule = "must be an http or https url."
  const next = "Use an http or https url, or an existing record id instead."
  if (typeof value === "string") {
    try {
      const url = new URL(value)
      if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname) return value
    } catch { /* refused below */ }
  }
  fieldError(subject, path, rule, next)
}

export function checkedCriteria(value: unknown): { id: string; state: "pass" | "fail" | "na" }[] | undefined {
  if (value === undefined) return
  const next = "Pass one {id, state} per acceptance item, with state pass, fail or na, each id once."
  if (!Array.isArray(value)) throw new BoardError("schema_invalid", "criteria must be a list of {id, state}.", next)
  const seen = new Set<string>()
  return value.map((item, index) => {
    if (!plainObject(item)) throw new BoardError("schema_invalid", `criteria[${index}] must be an object with id and state.`, next)
    for (const key of Object.keys(item)) {
      if (key !== "id" && key !== "state") throw new BoardError("schema_invalid", `criteria[${index}] has unknown key ${key}.`, next)
    }
    if (typeof item.id !== "string" || item.id.length < 1)
      throw new BoardError("schema_invalid", `criteria[${index}].id must be an acceptance id.`, "Use an id from the record's acceptance list.")
    if (item.state !== "pass" && item.state !== "fail" && item.state !== "na")
      throw new BoardError("schema_invalid", `criteria[${index}].state must be pass, fail or na.`, "Use pass, fail or na.")
    if (seen.has(item.id)) throw new BoardError("schema_invalid", `criteria lists ${item.id} more than once.`, "Pass each acceptance id once.")
    seen.add(item.id)
    return { id: item.id, state: item.state }
  })
}

export function acceptanceWithStates(acceptance: unknown, criteria: { id: string; state: string }[]): unknown {
  if (criteria.length === 0) return acceptance
  if (!Array.isArray(acceptance))
    throw new BoardError("schema_invalid", "criteria names acceptance ids, and this record has no acceptance list.", "Omit criteria, or file acceptance items with ids first.")
  const known = new Set(acceptance.flatMap((item) => plainObject(item) && typeof item.id === "string" ? [item.id] : []))
  for (const item of criteria) {
    if (!known.has(item.id))
      throw new BoardError("schema_invalid", `Unknown acceptance id ${item.id}.`, known.size ? `Use an id from the acceptance list: ${[...known].join(", ")}.` : "Use an id from the record's acceptance list.")
  }
  const byId = new Map(criteria.map((item) => [item.id, item.state]))
  return acceptance.map((item) => plainObject(item) && typeof item.id === "string" && byId.has(item.id) ? { ...item, state: byId.get(item.id) } : item)
}

export function acceptanceItem(value: unknown, index: number, subject: string): { id: string; text: string; state?: string; gate?: string; check?: string } {
  const path = `fields.acceptance[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must be an object with id and text.", "Provide id (1 to 16 characters) and text (at most 140).")
  unknownField(subject, value, ["id", "text", "state", "gate", "check"], path)
  if (typeof value.id !== "string" || value.id.length < 1 || value.id.length > 16)
    fieldError(subject, `${path}.id`, "must be a string of 1 to 16 characters.", "Use an id of 1 to 16 characters.")
  const text = asText(value.text, 140, subject, `${path}.text`)
  const state = value.state === undefined ? undefined : oneOf(value.state, ["todo", "pass", "fail", "na"], subject, `${path}.state`, "Use todo, pass, fail or na, or omit state.")
  const gate = value.gate === undefined ? undefined : oneOf(value.gate, ["test", "review"], subject, `${path}.gate`, "Use test or review, or omit gate.")
  if (value.check !== undefined && gate !== "test")
    fieldError(subject, `${path}.check`, "is only for a test gate.", "Set gate to test, or omit check.")
  const check = value.check === undefined ? undefined : asText(value.check, 80, subject, `${path}.check`)
  return {
    id: value.id, text,
    ...(state === undefined ? {} : { state }),
    ...(gate === undefined ? {} : { gate }),
    ...(check === undefined ? {} : { check }),
  }
}

export const RULE_ID = /^[A-Z]{1,3}[0-9]{1,2}$/

export function checkedRule(value: unknown, known: readonly string[] | undefined): string | undefined {
  if (value === undefined) return
  if (typeof value !== "string" || !RULE_ID.test(value))
    throw new BoardError("schema_invalid", "rule must look like OB4.", "Use 1 to 3 letters and 1 to 2 digits, such as OB4.")
  if (known && !known.includes(value))
    throw new BoardError("schema_invalid", `Unknown rule ${value}.`, known.length ? `Use one of ${known.join(", ")}.` : "Add the rule id to .board/rules.yaml.")
  return value
}

export function stringList(value: unknown, max: number, subject: string, path: string): string[] {
  return asList(value, max, subject, path).map((item, index) => asText(item, 100, subject, `${path}[${index}]`))
}

export function scopeField(value: unknown, subject: string): { in?: string[]; out?: string[] } {
  if (!plainObject(value)) fieldError(subject, "fields.scope", "must be an object with in and out lists.", "Provide {in?, out?}, at most 8 strings of 100 characters each.")
  unknownField(subject, value, ["in", "out"], "fields.scope")
  const inn = value.in === undefined ? undefined : stringList(value.in, 8, subject, "fields.scope.in")
  const out = value.out === undefined ? undefined : stringList(value.out, 8, subject, "fields.scope.out")
  return { ...(inn === undefined ? {} : { in: inn }), ...(out === undefined ? {} : { out }) }
}

export function riskItem(value: unknown, index: number, subject: string): { text: string; level?: string } {
  const path = `fields.risks[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must be an object with text.", "Provide text of at most 140 characters.")
  unknownField(subject, value, ["text", "level"], path)
  const text = asText(value.text, 140, subject, `${path}.text`)
  if (value.level === undefined) return { text }
  return { text, level: oneOf(value.level, ["low", "med", "high"], subject, `${path}.level`, "Use low, med or high, or omit level.") }
}

export function checkItem(value: unknown, index: number, subject: string): { name: string; result: string; summary?: string; at?: string } {
  const path = `fields.evidence.checks[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must have a name and a result of pass, fail or skipped.", "Provide name and result.")
  unknownField(subject, value, ["name", "result", "summary", "at"], path)
  if (typeof value.name !== "string") fieldError(subject, `${path}.name`, "must be a string.", "Provide the check name.")
  const result = oneOf(value.result, ["pass", "fail", "skipped"], subject, `${path}.result`, "Use pass, fail or skipped.")
  const summary = value.summary === undefined ? undefined : asText(value.summary, 140, subject, `${path}.summary`)
  if (value.at !== undefined && (typeof value.at !== "string" || !isIsoTimestamp(value.at)))
    fieldError(subject, `${path}.at`, "must be an ISO-8601 timestamp.", "Use a timestamp like 2026-12-14T16:45:20.030Z.")
  return { name: value.name, result, ...(summary === undefined ? {} : { summary }), ...(value.at === undefined ? {} : { at: value.at }) }
}

export function testsField(value: unknown, subject: string): { passed: number; failed: number; total: number } {
  const path = "fields.evidence.tests"
  if (!plainObject(value)) fieldError(subject, path, "must be passed, failed and total as non-negative integers.", "Provide {passed, failed, total}.")
  unknownField(subject, value, ["passed", "failed", "total"], path)
  const num = (key: "passed" | "failed" | "total") => {
    const n = value[key]
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
      fieldError(subject, `${path}.${key}`, "must be a non-negative integer.", `Provide a non-negative integer for ${path}.${key}.`)
    return n
  }
  return { passed: num("passed"), failed: num("failed"), total: num("total") }
}

export function fileItem(value: unknown, index: number, subject: string): { path: string; change: string } {
  const path = `fields.evidence.files[${index}]`
  if (!plainObject(value)) fieldError(subject, path, "must have a path and a change of add, mod or del.", "Provide path and change.")
  unknownField(subject, value, ["path", "change"], path)
  if (typeof value.path !== "string") fieldError(subject, `${path}.path`, "must be a string.", "Provide the file path.")
  return { path: value.path, change: oneOf(value.change, ["add", "mod", "del"], subject, `${path}.change`, "Use add, mod or del.") }
}

export function linkItem(value: unknown, index: number, subject: string, exists: FieldExists): { label: string; url: string } | { label: string; record: string } {
  const path = `fields.evidence.links[${index}]`
  const xor = "must have an http(s) url or an existing record id, not both."
  if (!plainObject(value)) fieldError(subject, path, xor, "Provide label and exactly one of url or record.")
  unknownField(subject, value, ["label", "url", "record"], path)
  const label = asText(value.label, 40, subject, `${path}.label`)
  const hasUrl = Object.hasOwn(value, "url")
  const hasRecord = Object.hasOwn(value, "record")
  if (hasUrl === hasRecord) fieldError(subject, path, xor, "Provide exactly one of url or record.")
  if (hasUrl) return { label, url: httpUrl(value.url, subject, `${path}.url`) }
  if (typeof value.record !== "string" || !exists(value.record))
    fieldError(subject, `${path}.record`, "must be an existing record id.", "Use board_list to find a record id, or pass an http(s) url instead.")
  return { label, record: value.record }
}

export function evidenceField(value: unknown, subject: string, exists: FieldExists): Record<string, unknown> {
  if (!plainObject(value)) fieldError(subject, "fields.evidence", "must be an object.", "Provide checks, tests, files or links.")
  unknownField(subject, value, ["checks", "tests", "files", "links"], "fields.evidence")
  const checks = value.checks === undefined ? undefined : asList(value.checks, 10, subject, "fields.evidence.checks").map((item, index) => checkItem(item, index, subject))
  const tests = value.tests === undefined ? undefined : testsField(value.tests, subject)
  const files = value.files === undefined ? undefined : asList(value.files, 200, subject, "fields.evidence.files").map((item, index) => fileItem(item, index, subject))
  const links = value.links === undefined ? undefined : asList(value.links, 10, subject, "fields.evidence.links").map((item, index) => linkItem(item, index, subject, exists))
  return {
    ...(checks === undefined ? {} : { checks }),
    ...(tests === undefined ? {} : { tests }),
    ...(files === undefined ? {} : { files }),
    ...(links === undefined ? {} : { links }),
  }
}

/** Optional structured record.fields. Other top-level keys are kept. Caps and unknown nested keys are refused. */
export function structuredFields(fields: Record<string, unknown>, subject: string, exists: FieldExists): Fields {
  const out: Fields = { ...fields }
  if (Object.hasOwn(fields, "goal")) out.goal = asText(fields.goal, 280, subject, "fields.goal")
  if (Array.isArray(fields.acceptance))
    out.acceptance = asList(fields.acceptance, 12, subject, "fields.acceptance").map((item, index) => acceptanceItem(item, index, subject))
  if (Object.hasOwn(fields, "scope")) out.scope = scopeField(fields.scope, subject)
  if (Object.hasOwn(fields, "risks")) out.risks = asList(fields.risks, 5, subject, "fields.risks").map((item, index) => riskItem(item, index, subject))
  if (Object.hasOwn(fields, "evidence")) out.evidence = evidenceField(fields.evidence, subject, exists)
  return out
}

export function checkedFields(fields: unknown, subject: string, exists: FieldExists): Fields {
  if (!isObject(fields)) throw new BoardError("schema_invalid", `${subject}: fields must be an object.`, "Provide a fields object.")
  if (Object.hasOwn(fields, "tags")) throw new BoardError("tags_owner_only", "Tags are managed by the owner.", "Ask the owner to use board_tag.")
  for (const key of ["usage", "branch", "owner_role", "schema", "evidence.verdict", "repeat"]) {
    if (key === "evidence.verdict" ? isObject(fields.evidence) && Object.hasOwn(fields.evidence, "verdict") : Object.hasOwn(fields, key))
      throw new BoardError("schema_invalid", `${key} is computed by OpenBoard; do not write it`)
  }
  const error = checkFieldTypes(fields, subject)
  if (error) throw new BoardError(error.code, error.message, error.next)
  return structuredFields(fields, subject, exists)
}

export function normalizeTag(label: string): string {
  const tag = typeof label === "string" ? label.trim().toLowerCase() : ""
  if (!/^[a-z0-9._-]{1,32}$/.test(tag))
    throw new BoardError("invalid_tag", `Invalid tag ${JSON.stringify(label)}.`, "Use 1–32 letters, digits, periods, underscores or hyphens.")
  return tag
}

export function invalidLink(): BoardError {
  return new BoardError("invalid_link", "Malformed link.", "Provide a type and target, or a depends_on or related_to link with a new record title.")
}

export function linkType(value: unknown): Link["type"] {
  const type = String(value).trim().toLowerCase() as Link["type"]
  if (!LINK_TYPES.includes(type)) throw new BoardError("invalid_link_type", `Unknown link type ${type}.`, `Use ${LINK_TYPES.join(", ")}.`)
  return type
}

export function duplicateLink(id: string, link: Link): BoardError {
  return new BoardError("duplicate_link", `${id} already has a ${link.type} relationship with ${link.target}.`, "For a reverse related_to link, unlink the reverse or reject the proposal.")
}

export const roleOfEntry = (e: FlowEntry): string | undefined => ("step" in e ? e.step.split(".")[0] : undefined)

export const OWNER_VIAS = new Set(["owner_agent", "form", "cli", "web"])
/** Approve notes are stored on the transition. Empty and control-only text is omitted. */
export function decisionNote(note?: string): string | undefined {
  if (typeof note !== "string" || note.length === 0) return
  if (note.length > limits.DECISION_NOTE_MAX)
    throw new BoardError("too_large", `A decision note is at most ${limits.DECISION_NOTE_MAX} characters.`, "Shorten the note.")
  const text = sanitizeProviderText(note, limits.DECISION_NOTE_MAX)
  return text.length > 0 ? text : undefined
}
