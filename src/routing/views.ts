import { loadRoutingConfig } from "./config.ts"
import { applyOpenWork, foldQuestions, type QuestionEvent, type WorkBlock } from "./questions.ts"
import { autoEscalateRule } from "./rules.ts"

type Ruled = { id: string; kind: string; fields: Record<string, unknown>; cites: string[]; links: { target: string }[] }
type Face = {
  events: readonly QuestionEvent[]
  config?: { approvals?: { keep?: { kind: string; field: string; equals: string }[] } }
  records?: readonly Ruled[]
  get?(id: string): Ruled
}

export type OwnerQuestion = { ref: number; text: string; askedBy: string; route?: string; why?: string }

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

export function needsQuestionState(state: Face, boardDir: string | undefined, record: Ruled): { blocks: { kind: string; cause: string; since: string }[]; question?: OwnerQuestion } {
  const mode = boardDir ? loadRoutingConfig(boardDir).questions : "owner"
  const open: WorkBlock[] = []
  const next = { n: 0 }
  for (const event of state.events) {
    if (event.data.id !== record.id) continue
    applyOpenWork(open, event, next)
  }
  const threads = foldQuestions(state.events, record.id)
  const blocks: { kind: string; cause: string; since: string }[] = []
  let question: OwnerQuestion | undefined
  for (const block of open) {
    if (block.kind !== "question") {
      blocks.push({ kind: block.kind, cause: block.cause, since: block.since })
      continue
    }
    const thread = threads.find((item) => item.ref === block.ref && item.state !== "answered")
    if (!thread) continue
    const escalated = thread.state === "escalated" ? thread.escalated : undefined
    const rule = mode === "planner_first" && !escalated ? autoEscalateRule(ruledBoard(state), boardDir ?? "", record, thread) : undefined
    if (mode === "planner_first" && !escalated && !rule) continue
    blocks.push({ kind: block.kind, cause: block.cause, since: block.since })
    if (question) continue
    question = {
      ref: thread.ref, text: thread.question, askedBy: thread.askedBy,
      ...(escalated ? { route: `asked by ${thread.askedBy || "agent"} › planner passed it on: ${escalated.why} › you`, why: escalated.why } : {}),
    }
  }
  return { blocks, ...(question ? { question } : {}) }
}
