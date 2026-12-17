import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { canonical } from "./events.ts"
import { writeAtomic, type Write } from "./install.ts"
import { breakerLine, loginGroups, loginNeededLine, suspensionLine } from "./cause.ts"
import { inboxSummary } from "./inbox.ts"
import { parkLine, projectionFacts, specsWithoutTasks, statusData, statusText } from "./status.ts"
import { runnerStall } from "./stall/status.ts"
import { stepLabel, snapshotSum, type Board, type BoardRecord, type HistoryEntry, type Lease } from "./store.ts"
import { clip } from "./text.ts"

const SNAPSHOT = "state/snapshot.json"
const breaks = /\r\n|[\r\n\u0085\u2028\u2029]/g
const oneLine = (text: string) => text.replace(breaks, " ").replace(/\p{Cc}/gu, "")
const flow = (value: unknown) => canonical(value).replace(/[\u0085\u2028\u2029]/g, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"))
const markdown = (text: string) => oneLine(text).replace(/[\\`*_{}\[\]<>#!|~&]/g, "\\$&")
const bound = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > 240 ? `${clip(flat, 239)}…` : flat
}
const cell = (text: string) => oneLine(text).replace(/[\\|\[\]<>`]/g, "\\$&")
const recordPath = (id: string) => `records/${id.replace(/[^A-Za-z0-9_-]/g, "_")}.md`
const recordLink = (id: string) => `[${cell(id)}](${recordPath(id)})`
const currentStep = (r: BoardRecord) => stepLabel(r.flow[r.run.pos])

function historyLine(entry: HistoryEntry, index: number): string {
  const { ts, event, step, by, reason, summary, commit, evidence } = entry
  const parents = by && by.family !== undefined && by.model !== undefined ? ` (${by.family}, ${by.model})` : ""
  const who = by ? ` by ${by.role}${parents}` : ["approved", "held", "rejected"].includes(event) ? " by owner" : ""
  return oneLine(`${index + 1}. ${ts} **${event}**${step ? ` at ${step}` : ""}${who}`
    + `${reason ? ` — ${reason}` : ""}${summary ? ` — ${summary}` : ""}${commit ? ` commit ${commit}` : ""}`
    + `${evidence === undefined ? "" : ` evidence: ${flow(evidence)}`}`)
}

function recordFile(r: BoardRecord, history: ReturnType<Board["history"]>, lease?: Lease): string {
  const { id, kind, title, status, workflow, domain, cites, links, tags, fields, run } = r
  const { created, updated, entries } = history
  const front = {
    id, kind, title, status, phase: run.phase, step: currentStep(r) ?? null,
    position: `${run.pos + 1}/${r.flow.length}`, workflow, domain: domain ?? null, cites, links, tags, fields,
    lease: lease && { role: lease.role, model: lease.model, family: lease.family, expires: lease.expiresAt },
    reason: run.reason, waiting_for_you: run.pending?.summary, ...(r.repeat ? { repeat: r.repeat } : {}), created, updated,
  }
  const lines = ["---"]
  for (const [key, value] of Object.entries(front)) if (value !== undefined) lines.push(`${key}: ${flow(value)}`)
  lines.push("---", "", `# ${markdown(id)}: ${markdown(title)}`, "")
  if (r.body) lines.push("## Body", "", ...r.body.split(breaks).map((line) => `> ${line}`), "")
  lines.push("## Step history", "", ...entries.map(historyLine))
  return lines.join("\n") + "\n"
}

function boardFile(board: Board, seq: number, hash: string, records: BoardRecord[], logged: Record<string, Lease>, suspended: ReturnType<Board["suspendedRoles"]>, runnerSection: string, attention: string[]): string {
  const lines = ["# Board", "", seq ? `Journal position: seq ${seq}, hash ${hash.slice(0, 12)}` : "empty journal", "", "## Needs you", ""]
  const waiting = records.filter(({ run }) => run.phase === "awaiting_approval" || run.phase === "held")
  const tripped = board.runner.breaker?.tripped?.day === board.utcDay() ? board.runner.breaker.tripped : undefined
  const stall = runnerStall(board, { now: new Date(board.events.at(-1)?.ts ?? 0), stopFile: false })
  const daily = stall.dailyLimit.limit > 0 && stall.dailyLimit.used >= stall.dailyLimit.limit
    ? [`- daily_limit: ${stall.dailyLimit.used}/${stall.dailyLimit.limit} sessions, resets ${stall.dailyLimit.resetsAt}. Set runner.max_sessions_per_day or wait for the next UTC day.`]
    : []
  if (!waiting.length && !suspended.length && !tripped && !daily.length) lines.push("Nothing waits for you.")
  for (const line of daily) lines.push(line)
  const groups = loginGroups(suspended.map(({ role, cause }) => ({ role, cause })))
  const grouped = new Set(groups.flatMap((group) => group.roles))
  for (const group of groups) lines.push(`- ${loginNeededLine(group.provider, group.roles)}`)
  for (const { role, failures, until, cause } of suspended) {
    if (grouped.has(role)) continue
    lines.push(`- ${suspensionLine(markdown(role), failures, until, cause, true)}`)
  }
  if (tripped) lines.push(`- ${breakerLine(markdown(tripped.role), tripped.count, tripped.cause)}`)
  for (const record of waiting) {
    const { id, title, run } = record
    const raw = parkLine(board, record, true) ?? run.pending?.summary ?? run.reason
    const detail = raw ? bound(raw) : undefined
    lines.push(`- ${recordLink(id)} ${run.phase}: ${markdown(title)}${detail ? ` — ${markdown(detail)}` : ""}`)
  }
  const unrecorded = board.records().filter((record) => record.run.leaseExpired).map((record) => `${record.id} lease expired (not yet recorded)`)
  const noted = [...attention, ...unrecorded]
  if (noted.length) {
    lines.push("", "## Needs attention", "")
    for (const line of noted) lines.push(`- ${line}`)
  }
  lines.push("", "## Leases", "")
  const leased = records.filter(({ id }) => Object.hasOwn(logged, id))
  if (!leased.length) lines.push("No active leases.")
  else {
    lines.push("| Record | Role | Model | Expires |", "| --- | --- | --- | --- |")
    for (const { id } of leased) {
      const { role, model, expiresAt } = logged[id]!
      lines.push(`| ${recordLink(id)} | ${[role, model, expiresAt].map(cell).join(" | ")} |`)
    }
  }
  lines.push("", "## Runner: what runs, what failed and why", "", runnerSection, "", "## Records")
  for (const status of ["open", "approved", "held", "failed", "done", "cancelled"]) {
    const group = records.filter((r) => r.status === status)
    if (!group.length) continue
    lines.push("", `### ${status} (${group.length})`, "", "| ID | Kind | Title | Phase | Step | Domain | Tags |", "| --- | --- | --- | --- | --- | --- | --- |")
    for (const r of group) {
      const cells = [r.kind, r.title, r.run.phase, currentStep(r) ?? "", r.domain ?? "", r.tags.join(", ")]
      lines.push(`| ${recordLink(r.id)} | ${cells.map(cell).join(" | ")} |`)
    }
  }
  return lines.join("\n") + "\n"
}

function boardProjection(board: Board, seq: number, hash: string, records: BoardRecord[], logged: Record<string, Lease>): string {
  const inbox = inboxSummary(board)
  const data = statusData(board, { ...projectionFacts(board), inbox, pinnedClock: true })
  const rejected = inbox.rejected.map((item) => `rejected inbox ${item.name}: ${item.message}`)
  return boardFile(board, seq, hash, records, logged, board.suspendedRoles(), statusText({ ...data, attention: [] }), [...specsWithoutTasks(board), ...rejected])
}

export function projectionFiles(board: Board): Record<string, string> {
  const { seq, hash, state } = board.snapshotState()
  const records = state.records.sort((a, b) => a.seq - b.seq)
  return {
    "BOARD.md": boardProjection(board, seq, hash, records, state.logged),
    ...Object.fromEntries(records.map((r) => [recordPath(r.id), recordFile(r, state.history[r.id]!, state.logged[r.id])])),
  }
}

function snapshotText({ seq, hash, state }: ReturnType<Board["snapshotState"]>): string {
  // Bump `format` with any change to `apply` or to the state shape in store.ts (see docs/DESIGN.md).
  return canonical({ format: 4, seq, hash, sum: snapshotSum(state), state }) + "\n"
}

export function snapshotOf(board: Board): string {
  return snapshotText(board.snapshotState())
}

function writeFile(dir: string, path: string, text: string, write: Write) {
  const target = join(dir, path)
  mkdirSync(dirname(target), { recursive: true })
  write(target, text)
}

export class Projections {
  failures = 0
  private dir: string
  private board: Board
  private write: Write
  private queue = new Map<string, string>()
  private last?: { at: string; error: string }

  constructor(boardDir: string, board: Board, write: Write = writeAtomic) {
    this.dir = boardDir
    this.board = board
    this.write = write
  }

  attach() {
    this.regenerate()
    this.board.onCommit = (e) => {
      try {
        const { seq, hash, state } = this.board.snapshotState()
        const id = e.data.id
        const record = typeof id === "string" ? state.records.find((r) => r.id === id) : undefined
        if (record) this.queue.set(recordPath(record.id), recordFile(record, state.history[record.id]!, state.logged[record.id]))
        this.queue.set("BOARD.md", boardProjection(this.board, seq, hash, state.records.sort((a, b) => a.seq - b.seq), state.logged))
        this.queue.set(SNAPSHOT, snapshotText({ seq, hash, state }))
      } catch (e) { this.failed(e) }
      this.flush()
    }
  }

  detach() {
    this.board.onCommit = undefined
  }

  regenerate() {
    try {
      for (const [path, text] of Object.entries(projectionFiles(this.board))) this.queue.set(path, text)
      this.queue.set(SNAPSHOT, snapshotOf(this.board))
    } catch (e) { this.failed(e) }
    this.flush()
  }

  private failed(e: unknown) {
    this.failures++
    this.last = { at: new Date().toISOString(), error: e instanceof Error ? e.message : String(e) }
  }

  private flush() {
    for (const [path, text] of this.queue) {
      try {
        writeFile(this.dir, path, text, this.write)
        this.queue.delete(path)
      } catch (e) { this.failed(e) }
    }
    try {
      writeFile(this.dir, "state/status.json", JSON.stringify({ failures: this.failures, healthy: this.queue.size === 0, last: this.last }) + "\n", writeAtomic)
    } catch {}
  }
}

function recordFiles(dir: string): string[] {
  const records = join(dir, "records")
  if (!existsSync(records)) return []
  return readdirSync(records, { withFileTypes: true })
    .filter((entry) => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".md"))
    .map((entry) => `records/${entry.name}`).sort()
}

export function writeProjections(dir: string, board: Board, { write = writeAtomic, prune = false, snapshot = true }: { write?: Write; prune?: boolean; snapshot?: boolean } = {}): number {
  const files = projectionFiles(board)
  for (const [path, text] of Object.entries(files)) writeFile(dir, path, text, write)
  if (snapshot) writeFile(dir, SNAPSHOT, snapshotOf(board), write)
  if (prune) for (const path of recordFiles(dir)) if (!Object.hasOwn(files, path)) rmSync(join(dir, path))
  return Object.keys(files).length - 1
}

export function compareProjections(dir: string, board: Board): { path: string; problem: "differs" | "unexpected" }[] {
  const expected = projectionFiles(board)
  const problems: ReturnType<typeof compareProjections> = []
  for (const path of [...(existsSync(join(dir, "BOARD.md")) ? ["BOARD.md"] : []), ...recordFiles(dir)]) {
    if (!Object.hasOwn(expected, path)) problems.push({ path, problem: "unexpected" })
    else {
      try {
        if (readFileSync(join(dir, path), "utf8") === expected[path]) continue
      } catch {}
      problems.push({ path, problem: "differs" })
    }
  }
  const snapshot = join(dir, SNAPSHOT)
  if (existsSync(snapshot) && !board.matchesSnapshot(snapshot)) problems.push({ path: SNAPSHOT, problem: "differs" })
  return problems
}
