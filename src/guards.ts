// Workflow guard evaluation.
import type { FlowEntry } from "./config.ts"
import type { BoardRecord } from "./store.ts"

export const GUARD_NAMES = ["spec_rows_approved", "tests_pass", "links_resolve", "no_dependency_cycle", "dates_ordered", "epic_has_acceptance", "release_content_done", "schema_valid", "tasks_cite_spec"] as const
export type GuardName = typeof GUARD_NAMES[number]
export type Refusal = { code: string; message: string; next: string }
type Lookup = (id: string) => BoardRecord | undefined
type Context = {
  record: BoardRecord
  get: Lookup
  all: () => Iterable<BoardRecord>
  check?: string
  evidence?: unknown
  now: Date
  /** Role submitting the step. Set for submit-time guards. */
  role?: string
  /** Role recorded on the filed event, when the journal has one. */
  filedBy?: (id: string) => string | undefined
}

export const published = (record?: BoardRecord) => record?.status === "approved" || record?.status === "done"
export const validDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.length !== 10) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** Commands named by `evidence check \`command\``. Other backticked commands are not declarations. */
function evidenceCheckDeclarations(text: string): string[] {
  return [...text.matchAll(/evidence check\s*`([^`]*)`/gi)].map((match) => match[1] ?? "")
}

/** Refusal when a declared evidence check is not the resolved role check. No check and no declaration are not a mismatch. */
export function acceptanceCheckRefusal(texts: readonly string[], check: string | undefined): Refusal | null {
  if (!check) return null
  const declared = texts.flatMap(evidenceCheckDeclarations)
  if (!declared.length || declared.every((command) => command === check)) return null
  return {
    code: "check_mismatch",
    message: `Acceptance must name the role's check: \`${check}\`.`,
    next: "Quote that exact command after evidence check, or remove the declaration.",
  }
}

export function acceptanceText(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : []
  return Array.isArray(value) ? value.map((item) => item?.text).filter((text) => typeof text === "string") : []
}

export function checkFieldTypes(fields: Record<string, unknown>, id: string): Refusal | null {
  for (const [field, valid, expected] of [
    ["acceptance", (value: unknown) => typeof value === "string" || Array.isArray(value), "a string or a list"],
    ["date", validDate, "a real YYYY-MM-DD date"],
  ] as const) {
    if (Object.hasOwn(fields, field) && !valid(fields[field]))
      return { code: "schema_invalid", message: `${id}: field ${field} must be ${expected}.`, next: `Provide ${expected} for ${field}.` }
  }
  return null
}

export const dependencies = (record?: BoardRecord) => record?.links.filter((l) => l.type === "depends_on").map((l) => l.target) ?? []

export function reaches(starts: string[], goal: string, get: Lookup, type = "depends_on"): boolean {
  const pending = [...starts]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (id === goal) return true
    if (seen.has(id)) continue
    seen.add(id)
    for (const link of get(id)?.links ?? []) if (link.type === type) pending.push(link.target)
  }
  return false
}

export function guardAt(at: "claim" | "submit", record: BoardRecord, entry: FlowEntry, ctx: Omit<Context, "record">): Refusal | null {
  if (!("step" in entry)) return null
  for (const name of entry.requires ?? []) {
    if (!Object.hasOwn(EVALUATORS, name)) continue
    const guard = EVALUATORS[name as GuardName]
    if (guard.at !== at) continue
    const error = guard.evaluate({ ...ctx, record })
    if (error) return error
  }
  return null
}

/** Claim-time refusal for a queued record a role could otherwise claim. Read-only. */
export function openClaimGuard(record: BoardRecord, get: Lookup, all: () => Iterable<BoardRecord>, now: Date, filedBy?: Context["filedBy"]): Refusal | null {
  if (record.run.phase !== "queued") return null
  const entry = record.flow[record.run.pos]
  if (!entry) return null
  if (record.kind === "task" && dependencies(record).some((id) => !published(get(id)))) return null
  return guardAt("claim", record, entry, { get, all, now, filedBy })
}

export function guardBlockedSentence(id: string, refusal: Refusal): string {
  if (refusal.code === "spec_rows_not_approved") return `${id} can't start: needs an approved spec (cite S-n, or file it as a spec)`
  const detail = refusal.message.replace(/\s+/g, " ").replace(/\.$/, "")
  return `${id} can't start: ${detail}. ${refusal.next}`
}

export function taskWithoutSpecWarning(id: string): string {
  return `${id} has no approved spec: the builder will not start it until it cites an approved spec row (S-n) or you file it as a spec`
}

export function bareTaskWarning(record: { id: string; kind: string; cites?: string[]; flow?: readonly object[] }): string | undefined {
  if (record.kind !== "task" || (record.cites?.length ?? 0) > 0) return
  const first = record.flow?.[0] as { requires?: string[] } | undefined
  if (!first?.requires?.includes("spec_rows_approved")) return
  return taskWithoutSpecWarning(record.id)
}

export const EVALUATORS: Record<GuardName, { at: "claim" | "submit"; evaluate(ctx: Context): Refusal | null }> = {
  spec_rows_approved: {
    at: "claim",
    evaluate({ record, get }) {
      const unapproved = record.cites.filter((id) => get(id)?.status !== "approved")
      if (record.cites.length && !unapproved.length) return null
      return { code: "spec_rows_not_approved", message: `${record.id} needs approved spec rows${unapproved.length ? `: ${unapproved.join(", ")}` : ""}.`, next: "Cite approved spec rows before claiming." }
    },
  },
  tests_pass: {
    at: "submit",
    evaluate({ evidence, check }) {
      const ev = evidence as { exit_code?: unknown; check?: unknown } | undefined
      if (!ev || typeof ev !== "object" || ev.exit_code !== 0)
        return { code: "tests_not_passing", message: "This step requires evidence {check, exit_code: 0}.", next: "Run the check, then submit its real exit code." }
      if (check && ev.check !== check)
        return { code: "wrong_check", message: `Evidence must name the role's check: ${check}.`, next: "Run that exact command." }
      return null
    },
  },
  links_resolve: {
    at: "submit",
    evaluate({ record, get }) {
      const missing = record.links.filter((l) => !get(l.target)).map((l) => l.target)
      if (!missing.length) return null
      return { code: "link_target_missing", message: `${record.id} links to missing records: ${missing.join(", ")}.`, next: "Remove links to missing records with board_link." }
    },
  },
  no_dependency_cycle: {
    at: "submit",
    evaluate({ record, get }) {
      const cyclic = dependencies(record).find((target) => reaches([target], record.id, get))
      if (!cyclic) return null
      return { code: "dependency_cycle", message: `${record.id} has a dependency cycle through ${cyclic}.`, next: "Remove a dependency in the cycle with board_link." }
    },
  },
  dates_ordered: {
    at: "submit",
    evaluate({ record, get, all }) {
      const date = record.fields.date
      if (!validDate(date)) return null
      const early = (dependent: string, dependency: string): Refusal => ({
        code: "dates_out_of_order", message: `${dependent} is dated before its dependency ${dependency}.`, next: "Adjust the dates so the dependent is on or after the dependency.",
      })
      for (const id of dependencies(record)) {
        const other = get(id)?.fields.date
        if (validDate(other) && date < other) return early(record.id, id)
      }
      for (const other of all()) {
        const otherDate = other.fields.date
        if (validDate(otherDate) && otherDate < date && dependencies(other).includes(record.id)) return early(other.id, record.id)
      }
      return null
    },
  },
  epic_has_acceptance: {
    at: "submit",
    evaluate({ record }) {
      const acceptance = record.fields.acceptance
      if (record.kind !== "epic" || acceptanceText(acceptance).some((text) => text.trim())) return null
      return { code: "epic_acceptance_missing", message: `${record.id} needs acceptance criteria.`, next: "Submit a non-blank acceptance field." }
    },
  },
  release_content_done: {
    at: "submit",
    evaluate({ record, all }) {
      if (record.kind !== "release") return null
      const records = [...all()]
      const tasks = records.filter((r) => r.kind === "task")
      const rows = records.filter((r) => r.kind === "spec_row")
      const linksTo = (r: BoardRecord, type: string, id: string) => r.links.some((l) => l.type === type && l.target === id)
      const shipping = tasks.filter((r) => linksTo(r, "ships_in", record.id))
      let hasContent = shipping.length > 0
      const offending = new Set(shipping.filter((r) => !published(r)).map((r) => r.id))
      for (const epic of records) {
        if (epic.kind !== "epic" || !linksTo(epic, "targets", record.id)) continue
        hasContent = true
        const epicRows = rows.filter((row) => row.refs?.includes(epic.id) || linksTo(row, "part_of", epic.id))
        const parts = tasks.filter((task) => linksTo(task, "part_of", epic.id) || epicRows.some((row) =>
          task.cites.includes(row.id) || linksTo(task, "part_of", row.id) || task.refs?.includes(row.id)))
        const unfinished = parts.filter((task) => !published(task))
        if (!published(epic) || !parts.length || unfinished.length) offending.add(epic.id)
        for (const task of unfinished) offending.add(task.id)
      }
      if (!hasContent) return { code: "release_content_empty", message: `${record.id} has no content.`, next: "Link the tasks or epics this release ships, then submit again." }
      if (!offending.size) return null
      return { code: "release_content_not_done", message: `${record.id} has unfinished content: ${[...offending].join(", ")}.`, next: "Accept the release content and its tasks, or remove their release links." }
    },
  },
  tasks_cite_spec: {
    at: "submit",
    evaluate({ record, all, role, filedBy }) {
      const cited = [...all()].some((other) => other.kind === "task" && other.cites.includes(record.id) && filedBy?.(other.id) === role)
      if (cited) return null
      return {
        code: "tasks_cite_spec",
        message: `${record.id}: no task filed by this role cites it.`,
        next: "File one task per unit of work with board_file kind=task and cites=[S-n], then submit again.",
      }
    },
  },
  schema_valid: {
    at: "submit",
    evaluate({ record }) {
      const field = record.kind === "epic" ? "acceptance" : ["release", "milestone", "roadmap_phase"].includes(record.kind) ? "date" : undefined
      if (field && !Object.hasOwn(record.fields, field))
        return { code: "schema_invalid", message: `${record.id} requires field ${field}.`, next: `Submit the ${field} field.` }
      return checkFieldTypes(record.fields, record.id)
    },
  },
}
