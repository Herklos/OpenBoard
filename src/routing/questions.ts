export type QuestionEvent = { seq?: number; ts?: string; type: string; data: Record<string, unknown> }

export type QuestionThread = {
  id: string
  ref: number
  question: string
  askedBy: string
  at: string
  topic?: string
  state: "open" | "answered"
  answer?: string
  answeredBy?: string
  answeredAt?: string
  answerSeq?: number
  routed?: string
  model?: string
  supersedes?: number
}

const textOf = (value: unknown): string | undefined => typeof value === "string" && value ? value : undefined

export function foldQuestions(events: readonly QuestionEvent[], id: string): QuestionThread[] {
  const open: QuestionThread[] = []
  const done: QuestionThread[] = []
  let next = 0
  for (const event of events) {
    if (event.data.id !== id) continue
    const seq = typeof event.seq === "number" ? event.seq : ++next
    if (event.type === "block" && event.data.kind === "question" && typeof event.data.cause === "string") {
      const topic = textOf(event.data.topic)
      const supersedes = typeof event.data.supersedes === "number" ? event.data.supersedes : undefined
      open.push({
        id, ref: seq, question: event.data.cause,
        askedBy: typeof event.data.role === "string" ? event.data.role : "",
        at: event.ts ?? "", state: "open",
        ...(topic ? { topic } : {}),
        ...(supersedes !== undefined ? { supersedes } : {}),
      })
      continue
    }
    if (event.type !== "unblock") continue
    const answer = textOf(event.data.answer) ?? textOf(event.data.note)
    const answeredBy = textOf(event.data.answeredBy) ?? textOf(event.data.role)
    const routed = textOf(event.data.routed)
    const model = textOf(event.data.model)
    const supersedes = typeof event.data.supersedes === "number" ? event.data.supersedes : undefined
    const close = (item: QuestionThread): QuestionThread => ({
      ...item, state: "answered", answeredAt: event.ts ?? "",
      ...(answer ? { answer } : {}),
      ...(answeredBy ? { answeredBy } : {}),
      ...(typeof event.seq === "number" ? { answerSeq: event.seq } : {}),
      ...(routed ? { routed } : {}),
      ...(model ? { model } : {}),
      ...(supersedes !== undefined ? { supersedes } : {}),
    })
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
  return foldQuestions(events, id).filter((item) => item.state === "open")
}

export function hasOpenQuestion(events: readonly QuestionEvent[], id: string): boolean {
  return openQuestions(events, id).length > 0
}

export function openWorkBlocksFor(events: readonly QuestionEvent[], id: string): { kind: string; cause: string; since: string }[] {
  const open: { kind: string; cause: string; since: string; ref?: number }[] = []
  let next = 0
  for (const event of events) {
    if (event.data.id !== id) continue
    if (event.type === "unblock") {
      if (typeof event.data.ref === "number") {
        const at = open.findIndex((item) => item.ref === event.data.ref)
        if (at >= 0) open.splice(at, 1)
      } else open.length = 0
      continue
    }
    if (event.type === "block" && typeof event.data.kind === "string" && typeof event.data.cause === "string") {
      const ref = typeof event.seq === "number" ? event.seq : ++next
      open.push({ kind: event.data.kind, cause: event.data.cause, since: event.ts ?? "", ref })
    }
  }
  return open.map(({ kind, cause, since }) => ({ kind, cause, since }))
}
