export type QuestionEvent = { seq?: number; ts?: string; type: string; data: Record<string, unknown> }

export type QuestionThread = {
  id: string
  ref: number
  question: string
  askedBy: string
  at: string
  topic?: string
  state: "open" | "escalated" | "answered"
  answer?: string
  answeredBy?: string
  answeredAt?: string
  answerSeq?: number
  routed?: string
  model?: string
  audience?: "owner" | "planner"
  escalated?: { why: string; rule: string; at: string; role?: string; session?: string }
  supersededBy?: number
  overruledAnswer?: string
  plannerAnswer?: string
}

const textOf = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined

function stampAnswer(item: QuestionThread, event: QuestionEvent, answer: string | undefined, answeredBy: string | undefined, routed: string | undefined, model: string | undefined): QuestionThread {
  return {
    ...item, state: "answered", answeredAt: event.ts ?? "",
    ...(answer ? { answer } : {}),
    ...(answeredBy ? { answeredBy } : {}),
    ...(typeof event.seq === "number" ? { answerSeq: event.seq } : {}),
    ...(routed ? { routed } : {}),
    ...(model ? { model } : {}),
  }
}

export function foldQuestions(events: readonly QuestionEvent[], id: string): QuestionThread[] {
  const open: QuestionThread[] = []
  const done: QuestionThread[] = []
  let next = 0
  for (const event of events) {
    if (event.data.id !== id) continue
    const seq = typeof event.seq === "number" ? event.seq : ++next
    if (event.type === "block" && event.data.kind === "question" && typeof event.data.cause === "string") {
      const topic = textOf(event.data.topic)
      const audience = event.data.audience === "owner" || event.data.audience === "planner" ? event.data.audience : undefined
      open.push({
        id, ref: seq, question: event.data.cause,
        askedBy: typeof event.data.role === "string" ? event.data.role : "",
        at: event.ts ?? "", state: "open",
        ...(topic ? { topic } : {}),
        ...(audience ? { audience } : {}),
      })
      continue
    }
    if (event.type === "escalated" && typeof event.data.ref === "number") {
      const item = open.find((row) => row.ref === event.data.ref && row.state === "open")
      const why = textOf(event.data.why)
      const rule = textOf(event.data.rule)
      if (item && why && rule) {
        const role = textOf(event.data.role)
        const session = textOf(event.data.session)
        item.state = "escalated"
        item.escalated = { why, rule, at: event.ts ?? "", ...(role ? { role } : {}), ...(session ? { session } : {}) }
      }
      continue
    }
    if (event.type !== "unblock") continue
    const answer = textOf(event.data.answer) ?? textOf(event.data.note)
    const answeredBy = textOf(event.data.answeredBy) ?? textOf(event.data.role)
    const routed = textOf(event.data.routed)
    const model = textOf(event.data.model)
    if (typeof event.data.supersedes === "number" && typeof event.seq === "number") {
      const prior = done.find((item) => item.answerSeq === event.data.supersedes && (typeof event.data.ref !== "number" || item.ref === event.data.ref))
      if (prior) {
        prior.supersededBy = event.seq
        if (answer) {
          if (prior.answer && !prior.plannerAnswer) prior.plannerAnswer = prior.answer
          prior.overruledAnswer = answer
          prior.answer = answer
        }
        if (answeredBy) prior.answeredBy = answeredBy
        if (model) prior.model = model
      }
    }
    const close = (item: QuestionThread) => stampAnswer(item, event, answer, answeredBy, routed, model)
    if (typeof event.data.ref === "number") {
      const at = open.findIndex((item) => item.ref === event.data.ref)
      if (at >= 0) done.push(close(open.splice(at, 1)[0]!))
    } else {
      for (const item of open) done.push(close(item))
      open.length = 0
    }
  }
  return [...done, ...open]
}

export function openQuestions(events: readonly QuestionEvent[], id: string): QuestionThread[] {
  return foldQuestions(events, id).filter((item) => item.state === "open" || item.state === "escalated")
}

export function questionAudience(thread: { audience?: string }, mode: string): "owner" | "planner" {
  if (mode === "owner") return "owner"
  if (mode === "planner_first") return thread.audience === "owner" ? "owner" : "planner"
  return thread.audience === "planner" ? "planner" : "owner"
}

export function plannerOpenQuestions(events: readonly QuestionEvent[], id: string): QuestionThread[] {
  return foldQuestions(events, id).filter((item) => item.state === "open")
}

export function escalatedQuestions(events: readonly QuestionEvent[], id: string): QuestionThread[] {
  return foldQuestions(events, id).filter((item) => item.state === "escalated")
}

export function hasOpenQuestion(events: readonly QuestionEvent[], id: string): boolean {
  return openQuestions(events, id).length > 0
}

export function isQuestionSession(events: readonly QuestionEvent[], session: string): boolean {
  return events.some((event) => event.type === "runner_started" && event.data.session === session && event.data.cause === "question_open")
}

export function questionStepPos(events: readonly QuestionEvent[], id: string, ref: number): number | undefined {
  let pos: number | undefined
  for (const event of events) {
    if (typeof event.seq === "number" && event.seq > ref) break
    if (event.data.id !== id) continue
    if (event.type === "filed") pos = 0
    else if ((event.type === "advanced" || event.type === "requeued") && typeof event.data.pos === "number") pos = event.data.pos
  }
  return pos
}

export type WorkBlock = { kind: string; cause: string; since: string; ref?: number }

export function applyOpenWork(open: WorkBlock[], event: QuestionEvent, next: { n: number }): void {
  if (event.type === "unblock") {
    if (typeof event.data.ref === "number") {
      const at = open.findIndex((item) => item.ref === event.data.ref)
      if (at >= 0) open.splice(at, 1)
    } else open.length = 0
    return
  }
  if (event.type === "block" && typeof event.data.kind === "string" && typeof event.data.cause === "string") {
    const ref = typeof event.seq === "number" ? event.seq : ++next.n
    open.push({ kind: event.data.kind, cause: event.data.cause, since: event.ts ?? "", ref })
  }
}

export function workStreakSince(events: readonly QuestionEvent[], id: string): string | undefined {
  const open: WorkBlock[] = []
  const next = { n: 0 }
  let since: string | undefined
  let on = false
  for (const event of events) {
    if (event.data.id !== id) continue
    applyOpenWork(open, event, next)
    const blocked = open.some((block) => block.kind !== "dependency")
    if (blocked && !on) { on = true; since = event.ts || undefined }
    else if (!blocked) { on = false; since = undefined }
  }
  return since
}

export function openWorkBlocksFor(events: readonly QuestionEvent[], id: string): { kind: string; cause: string; since: string }[] {
  const open: WorkBlock[] = []
  const next = { n: 0 }
  for (const event of events) {
    if (event.data.id !== id) continue
    applyOpenWork(open, event, next)
  }
  return open.map(({ kind, cause, since }) => ({ kind, cause, since }))
}


