import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Board } from "../store.ts"
import { limits } from "../store/types.ts"
import { sanitizeAnswerNote } from "./answer.ts"
import { loadRoutingConfig } from "./config.ts"
import { foldQuestions, questionStepPos } from "./questions.ts"

export function readSettledAcks(boardDir: string): Set<number> {
  const path = join(boardDir, "state", "settled.json")
  if (!existsSync(path)) return new Set()
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { acked?: unknown }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.acked)) return new Set()
    return new Set(parsed.acked.filter((item): item is number => typeof item === "number" && Number.isInteger(item)))
  } catch {
    return new Set()
  }
}

export function ackSettled(boardDir: string, seq: number): { acked: number[] } {
  const acked = [...readSettledAcks(boardDir)]
  if (!acked.includes(seq)) acked.push(seq)
  const dir = join(boardDir, "state")
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.settled.json.${process.pid}.tmp`)
  writeFileSync(tmp, JSON.stringify({ acked }) + "\n")
  renameSync(tmp, join(dir, "settled.json"))
  return { acked }
}

export type SettledRow = {
  seq: number
  id: string
  title: string
  ref: number
  question: string
  answer: string
  model?: string
  at: string
  state: "open" | "fine" | "overruled"
  askedBy?: string
  overruledText?: string
  overruledAt?: string
  canSendBack: boolean
  cardPhase: string
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

export function inSettledWeek(at: string, now: Date): boolean {
  const t = Date.parse(at)
  const end = now.getTime()
  return Number.isFinite(t) && t <= end && end - t <= WEEK_MS
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined
}

function plannerEvent(data: Record<string, unknown>): boolean {
  const answeredBy = textOf(data.answeredBy)
  const routed = textOf(data.routed)
  if (answeredBy === "planner" || routed === "planner") return true
  return answeredBy === undefined && routed === undefined && textOf(data.role) === "planner"
}

const plain = (value: string) => sanitizeAnswerNote(value, limits.SUMMARY_MAX)

type SettledRecord = { id: string; title?: string; status?: string; run: { phase: string; pos?: number; pending?: { gate?: boolean } } }
type SettledInput = {
  events: readonly { seq?: number; ts?: string; type: string; data: Record<string, unknown> }[]
  records: (() => readonly SettledRecord[]) | readonly SettledRecord[]
}

function settledRecords(board: SettledInput): readonly SettledRecord[] {
  return typeof board.records === "function" ? board.records() : board.records
}

export function settledView(board: Board | SettledInput, boardDir: string, now = new Date()): { rows: SettledRow[]; stats: { asked: number; settled: number; escalated: number; overruled: number; overruleRate: number }; week: { settled: number; overruled: number; overruleRate: number }; unacked: number; mode: "owner" | "planner_first" } {
  const source = board as SettledInput
  const records = settledRecords(source)
  const acked = readSettledAcks(boardDir)
  const questions = records.flatMap((record) => foldQuestions(source.events, record.id))
  const rows: SettledRow[] = []
  for (const event of board.events) {
    if (event.type !== "unblock" || !plannerEvent(event.data)) continue
    const id = typeof event.data.id === "string" ? event.data.id : ""
    const record = records.find((item) => item.id === id)
    const matched = questions.filter((item) => item.id === id && (item.ref === event.data.ref || item.answerSeq === event.seq))
    for (const thread of matched.length ? matched : [undefined]) {
      const ref = typeof event.data.ref === "number" ? event.data.ref : thread?.ref ?? 0
      const over = source.events.find((item) => item.type === "unblock" && item.data.supersedes === event.seq && (typeof item.data.ref !== "number" || item.data.ref === ref))
      const phase = record?.run.phase
      const gate = phase === "awaiting_approval" && record?.run.pending?.gate === true
      const qPos = questionStepPos(source.events, id, ref)
      const terminal = record?.status === "done" || record?.status === "cancelled" || phase === "done" || phase === "cancelled"
      const cardPhase = record?.status === "cancelled" || phase === "cancelled" ? "cancelled" : record?.status === "done" || phase === "done" ? "done" : phase ?? "unknown"
      const moved = typeof record?.run.pos === "number" && typeof qPos === "number" && record.run.pos > qPos
      const model = textOf(event.data.model)
      const overruledText = textOf(over?.data.note) ?? textOf(over?.data.answer)
      const question = plain(thread?.question ?? "")
      const answer = plain(textOf(event.data.note) ?? textOf(event.data.answer) ?? "")
      rows.push({
        seq: event.seq ?? 0, id, title: record?.title ?? id, ref,
        question, answer, ...(thread?.askedBy ? { askedBy: thread.askedBy } : { askedBy: "" }),
        ...(model ? { model } : {}),
        at: event.ts ?? "",
        state: over ? "overruled" : event.seq !== undefined && acked.has(event.seq) ? "fine" : "open",
        ...(overruledText ? { overruledText: plain(overruledText), overruledAt: over?.ts } : {}),
        canSendBack: !!record && !terminal && (moved || phase === "held" || (phase === "awaiting_approval" && !gate)),
        cardPhase,
      })
    }
  }
  const settled = rows.length
  const overruled = rows.filter((row) => row.state === "overruled").length
  const weekRows = rows.filter((row) => inSettledWeek(row.at, now))
  const weekOver = weekRows.filter((row) => row.state === "overruled").length
  return {
    rows,
    stats: {
      asked: questions.length,
      settled,
      escalated: questions.filter((item) => item.escalated).length,
      overruled,
      overruleRate: settled > 0 ? overruled / settled : 0,
    },
    week: { settled: weekRows.length, overruled: weekOver, overruleRate: weekRows.length > 0 ? weekOver / weekRows.length : 0 },
    unacked: rows.filter((row) => row.state === "open").length,
    mode: loadRoutingConfig(boardDir).questions,
  }
}

export function plannerAnswerSeqs(board: Board): Set<number> {
  const seqs = new Set<number>()
  for (const event of board.events) {
    if (event.type !== "unblock") continue
    if (event.data.answeredBy === "planner" || event.data.routed === "planner" || (event.data.answeredBy === undefined && event.data.routed === undefined && event.data.role === "planner")) seqs.add(event.seq)
  }
  return seqs
}
