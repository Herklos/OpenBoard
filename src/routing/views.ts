import { loadConfig } from "../config.ts"
import { loadRoutingConfig } from "./config.ts"
import { applyOpenWork, foldQuestions, openQuestions, type QuestionEvent, type QuestionThread, type WorkBlock } from "./questions.ts"
import { autoEscalateRule } from "./rules.ts"

type Ruled = { id: string; kind: string; fields: Record<string, unknown>; cites: string[]; links: { target: string }[] }
type Face = {
  events: readonly QuestionEvent[]
  config?: { approvals?: { keep?: { kind: string; field: string; equals: string }[] } }
  records?: readonly Ruled[]
  get?(id: string): Ruled
}

export type OwnerQuestion = { ref: number; text: string; askedBy: string; route?: string; why?: string }
export type NeedBlock = { kind: string; cause: string; since: string; ref?: number; route?: string; why?: string }

function ruledBoard(state: Face) {
  return {
    config: state.config,
    events: state.events,
    get(id: string) {
      if (state.get) return state.get(id)
      const found = state.records?.find((item) => item.id === id)
      if (!found) throw new Error(id)
      return found
    },
  }
}

export function ownerSeesQuestion(mode: string, board: ReturnType<typeof ruledBoard>, boardDir: string, record: Ruled, thread: Pick<QuestionThread, "state" | "topic" | "question" | "audience">): boolean {
  if (thread.state === "answered") return false
  if (thread.audience === "owner") return true
  if (thread.audience === "planner" || mode === "planner_first") return thread.state === "escalated" || !!autoEscalateRule(board, boardDir, record, thread)
  return true
}

export function needsQuestionState(state: Face, boardDir: string | undefined, record: Ruled): { blocks: NeedBlock[]; question?: OwnerQuestion; questions: OwnerQuestion[] } {
  const mode = boardDir ? loadRoutingConfig(boardDir).questions : "owner"
  const open: WorkBlock[] = []
  const next = { n: 0 }
  for (const event of state.events) {
    if (event.data.id !== record.id) continue
    applyOpenWork(open, event, next)
  }
  const threads = foldQuestions(state.events, record.id)
  const blocks: NeedBlock[] = []
  const questions: OwnerQuestion[] = []
  for (const block of open) {
    if (block.kind !== "question") {
      blocks.push({ kind: block.kind, cause: block.cause, since: block.since })
      continue
    }
    const thread = threads.find((item) => item.ref === block.ref && item.state !== "answered")
    if (!thread) continue
    const face = ruledBoard(state)
    if (!ownerSeesQuestion(mode, face, boardDir ?? "", record, thread)) continue
    const escalated = thread.state === "escalated" ? thread.escalated : undefined
    const route = escalated ? `asked by ${thread.askedBy || "agent"} › planner passed it on: ${escalated.why} › you` : undefined
    const row: OwnerQuestion = {
      ref: thread.ref, text: thread.question, askedBy: thread.askedBy,
      ...(route ? { route, why: escalated!.why } : {}),
    }
    questions.push(row)
    blocks.push({ kind: block.kind, cause: block.cause, since: block.since, ref: thread.ref, ...(route ? { route, why: escalated!.why } : {}) })
  }
  const question = questions[0]
  return { blocks, questions, ...(question ? { question } : {}) }
}

type Listed = { id: string; kind?: string; status?: string; fields?: Record<string, unknown>; cites?: string[]; links?: { target: string }[]; run: { phase: string } }

export type ListRouting = { mode: string; config?: Face["config"] }

export function routingListContext(boardDir: string): ListRouting {
  let config: Face["config"]
  try { config = loadConfig(boardDir) } catch { config = undefined }
  return { mode: loadRoutingConfig(boardDir).questions, config }
}

export function recordListedForOwner(boardDir: string, events: readonly QuestionEvent[], record: Listed, lookup?: (id: string) => Ruled | undefined, prepared?: ListRouting): boolean {
  if (record.status === "done" || record.status === "cancelled" || record.run.phase === "done" || record.run.phase === "cancelled") return false
  if (record.run.phase === "awaiting_approval" || record.run.phase === "held") return true
  const mode = prepared?.mode ?? loadRoutingConfig(boardDir).questions
  if (mode !== "planner_first") return openQuestions(events, record.id).length > 0
  const threads = foldQuestions(events, record.id).filter((item) => item.state !== "answered")
  if (!threads.length) return false
  const ruled: Ruled = { id: record.id, kind: record.kind ?? "", fields: record.fields ?? {}, cites: record.cites ?? [], links: record.links ?? [] }
  const config = prepared ? prepared.config : (() => { try { return loadConfig(boardDir) } catch { return undefined } })()
  const board = {
    config, events,
    get(id: string) {
      if (id === record.id) return ruled
      const found = lookup?.(id)
      if (!found) throw new Error(id)
      return found
    },
  }
  return threads.some((item) => ownerSeesQuestion(mode, board, boardDir, ruled, item))
}
