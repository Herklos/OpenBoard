import { existsSync } from "node:fs"
import { basename, dirname } from "node:path"
import { readAgentModels } from "./agent-models.ts"
import { isQuotaStop, modelProvider } from "./cause.ts"
import { familyOf } from "./config.ts"
import { dependencies, openClaimGuard, published } from "./guards.ts"
import { runnerNextSessions } from "./runner.ts"
import { openRunnerSessions } from "./status.ts"
import { claimOrder, type Board, type BoardRecord } from "./store.ts"
import { runnerStall, type RunnerStall } from "./stall/status.ts"

const DAY = 86_400_000
const STALL_MS = 15 * 60_000
const READY_MS = 7 * DAY

export type HealthState = "ok" | "warn" | "fail" | "na"
export type HealthCheck = { id: string; label: string; state: HealthState; sentence: string; ids?: string[] }
export type BoardHealth = { tag: "Unhealthy" | "At risk" | "Healthy"; checks: HealthCheck[]; stall: RunnerStall; blockers: RunnerStall["blockers"] }
export type NextItem = { id: string; title: string; role: string | null; reason: string }

const tagOf = (checks: HealthCheck[]): BoardHealth["tag"] =>
  checks.some((item) => item.state === "fail") ? "Unhealthy" : checks.some((item) => item.state === "warn") ? "At risk" : "Healthy"

function withIds(check: HealthCheck, ids: string[]): HealthCheck {
  return ids.length ? { ...check, ids } : check
}

function blockedIds(board: Board, now: Date): string[] {
  const records = board.records()
  const byId = new Map(records.map((record) => [record.id, record]))
  return records
    .filter((record) => !record.archivedAt && (record.run.phase === "held"
      || (record.kind === "task" && board.blockedBy(record.id).length > 0)
      || (record.run.phase === "queued" && openClaimGuard(record, (id) => byId.get(id), () => records, now))))
    .sort((a, b) => a.seq - b.seq)
    .map((record) => record.id)
}

function lastTouch(board: Board, session: string): number {
  let ts = 0
  for (const event of board.events) {
    const lease = event.data.lease
    const leased = lease && typeof lease === "object" && (lease as { session?: unknown }).session === session
    if (event.data.session === session || leased) ts = Date.parse(event.ts)
  }
  return ts
}

function queuedSince(board: Board, id: string): number | undefined {
  let since: number | undefined
  for (const event of board.events) {
    if (event.data.id !== id) continue
    if (event.type === "filed" || event.type === "released" || event.type === "requeued") since = Date.parse(event.ts)
    else if (event.type === "advanced" && event.data.phase === "queued") since = Date.parse(event.ts)
    else if (event.type === "claimed" || event.type === "held" || event.type === "submitted") since = undefined
  }
  return since
}

function activeReleases(board: Board): BoardRecord[] {
  return board.records().filter((record) => record.kind === "release" && record.run.phase !== "done" && record.run.phase !== "failed" && record.status !== "done" && record.status !== "failed")
    .sort((a, b) => a.seq - b.seq)
}

function paceOf(board: Board, release: BoardRecord, now: Date): { state: HealthState; sentence: string } {
  const date = typeof release.fields.date === "string" ? release.fields.date : ""
  const today = now.toISOString().slice(0, 10)
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date < today)
    return { state: "fail", sentence: `Release ${release.title} is overdue.` }
  const content = board.records().filter((record) => record.links.some((link) => link.type === "ships_in" && link.target === release.id))
  const done = content.filter((record) => record.status === "done" || record.run.phase === "done").length
  let start = NaN
  for (const event of board.events) {
    if (event.type === "filed" && event.data.id === release.id) { start = Date.parse(event.ts); break }
  }
  const due = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T23:59:59.999Z`) : NaN
  const elapsed = content.length && Number.isFinite(start) && Number.isFinite(due) && due > start ? Math.min(1, (now.getTime() - start) / (due - start)) : 0
  if (content.length && done / content.length + 0.05 < elapsed)
    return { state: "warn", sentence: `Release ${release.title} is behind.` }
  return { state: "ok", sentence: `Release ${release.title} is on track.` }
}

export function boardHealth(board: Board, now: Date): BoardHealth {
  const blocked = blockedIds(board, now)
  const stalledIds: string[] = []
  for (const session of openRunnerSessions(board.events)) {
    const touched = lastTouch(board, session.session)
    if (!touched || now.getTime() - touched >= STALL_MS) stalledIds.push(session.session)
  }
  for (const record of readyCards(board)) {
    const since = queuedSince(board, record.id)
    if (since !== undefined && now.getTime() - since >= READY_MS) stalledIds.push(record.id)
  }
  const day = now.toISOString().slice(0, 10)
  const failed: string[] = []
  for (const event of board.events) {
    if (event.type !== "runner_stopped" || event.data.outcome !== "failed" || !event.ts.startsWith(day) || isQuotaStop(event)) continue
    if (typeof event.data.session === "string") failed.push(event.data.session)
  }
  const first = board.events[0] ? Date.parse(board.events[0].ts) : NaN
  let release: HealthCheck
  if (!board.events.length || !Number.isFinite(first) || now.getTime() - first < 7 * DAY) {
    release = { id: "release", label: "Release pace", state: "na", sentence: "Not enough history yet" }
  } else {
    const active = activeReleases(board)
    if (!active.length) release = { id: "release", label: "Release pace", state: "na", sentence: "No active release" }
    else {
      const ranked = active.map((record) => ({ record, pace: paceOf(board, record, now) }))
      const worst = ranked.reduce((best, item) => {
        const score = (state: HealthState) => state === "fail" ? 2 : state === "warn" ? 1 : 0
        return score(item.pace.state) > score(best.pace.state) ? item : best
      })
      release = withIds({ id: "release", label: "Release pace", ...worst.pace }, [worst.record.id])
    }
  }
  const pauses = quotaPauses(board)
  const pauseSentence = pauses.length ? `Paused on quota: ${pauses.join(", ")}.` : ""
  const heldSentence = blocked.length ? `Blocked or held: ${blocked.join(", ")}.` : "No blocked or held cards."
  const checks: HealthCheck[] = [
    withIds({
      id: "blocked", label: "Blocked", state: blocked.length || pauses.length ? "warn" : "ok",
      sentence: pauseSentence ? (blocked.length ? `${heldSentence} ${pauseSentence}` : pauseSentence) : heldSentence,
    }, blocked),
    withIds({
      id: "stalled", label: "Stalled", state: stalledIds.length ? "warn" : "ok",
      sentence: stalledIds.length ? `Stalled: ${stalledIds.join(", ")}.` : "No stalled sessions or ready cards.",
    }, stalledIds),
    withIds({
      id: "failures", label: "Failures", state: failed.length >= 3 ? "fail" : failed.length ? "warn" : "ok",
      sentence: failed.length ? `${failed.length} failed session${failed.length === 1 ? "" : "s"} today.` : "No failed sessions today.",
    }, failed),
    release,
  ]
  const stall = runnerStall(board, { now })
  return { tag: tagOf(checks), checks, stall, blockers: stall.blockers }
}

function quotaPauses(board: Board): string[] {
  const project = projectOf(board)
  const models = project ? readAgentModels(project, Object.keys(board.config.roles)) : {}
  return Object.entries(board.runner.suspended)
    .filter(([, held]) => held.cause?.kind === "quota" && !held.reason?.startsWith("Needs you:"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([role, held]) => {
      const provider = held.cause?.provider || modelProvider(held.fingerprint?.model) || modelProvider(models[role]) || "provider"
      return `${role} (${provider})`
    })
}

function readyCards(board: Board): BoardRecord[] {
  const triggers = board.config.runner.triggers
  const seen = new Set<string>()
  const rows: BoardRecord[] = []
  for (const role of Object.keys(board.config.roles)) {
    for (const record of claimOrder(board, role, triggers, { readonly: true })) {
      if (seen.has(record.id)) continue
      seen.add(record.id)
      rows.push(record)
    }
  }
  return rows
}

function projectOf(board: Board): string | undefined {
  const boardDir = dirname(dirname(board.logPath))
  if (basename(boardDir) !== ".board" || !existsSync(boardDir)) return
  return dirname(boardDir)
}

function roleOf(record: BoardRecord): string | null {
  const entry = record.flow[record.run.pos]
  return entry && "step" in entry ? entry.step.split(".")[0] ?? null : null
}

function reasonOf(record: BoardRecord, byId: Map<string, BoardRecord>): string {
  const parts: string[] = []
  const done = dependencies(record).filter((id) => published(byId.get(id)))
  if (done.length) parts.push(`unblocked when ${done.join(" and ")} merges`)
  const release = record.links.map((link) => link.type === "ships_in" ? byId.get(link.target) : undefined).find((item) => item)
  if (release) parts.push(`in release ${release.title}`)
  const priority = record.fields.priority
  if (priority === "high" || priority === 1) parts.push("high priority")
  else if (typeof priority === "string" && priority.trim()) parts.push(`${priority.trim()} priority`)
  else if (typeof priority === "number" && Number.isFinite(priority)) parts.push(`priority ${priority}`)
  return parts.join(" · ") || "next in claim order"
}

export type ChatSuggestion = { title: string; action: string; fields: Record<string, unknown> }

export function chatSuggestions(board: Board, now: Date): ChatSuggestion[] {
  const out: ChatSuggestion[] = []
  const seen = new Set<string>()
  const take = (id: string, title: string, action: string, fields: Record<string, unknown>) => {
    if (seen.has(id) || out.length >= 3) return
    seen.add(id)
    out.push({ title, action, fields })
  }
  for (const check of boardHealth(board, now).checks) {
    if (check.state !== "warn" && check.state !== "fail") continue
    for (const id of check.ids ?? []) {
      if (out.length >= 3) return out
      let record: BoardRecord
      try { record = board.get(id) } catch { continue }
      const role = roleOf(record)
      if (record.run.phase === "queued" && role) take(id, record.title, "start", { id, role })
      else take(id, record.title, "requeue", { id })
    }
  }
  for (const item of boardNext(board, now)) {
    if (out.length >= 3) break
    take(item.id, item.title, "start", item.role ? { id: item.id, role: item.role } : { id: item.id })
  }
  return out
}

export function boardNext(board: Board, now: Date): NextItem[] {
  const byId = new Map(board.records().map((record) => [record.id, record]))
  const project = projectOf(board)
  const models = project ? readAgentModels(project, Object.keys(board.config.roles)) : {}
  const families: Record<string, string | undefined> = {}
  for (const [role, spec] of Object.entries(board.config.roles)) {
    if (!spec.independent_of) continue
    const model = models[role]
    families[role] = model ? familyOf(model, board.config.families) : undefined
  }
  return runnerNextSessions(board, now, { families, project }).next.slice(0, 5).map(({ record }) => ({
    id: record.id,
    title: record.title,
    role: roleOf(record),
    reason: reasonOf(record, byId),
  }))
}
