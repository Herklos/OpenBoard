// Sends one attention notification per waiting record phase and escalated question.
import type { BoardRecord } from "./store.ts"
import { escalatedQuestions, type QuestionEvent } from "./routing/questions.ts"
import { clip } from "./text.ts"

type WaitingRecord = Pick<BoardRecord, "id" | "title"> & { run: { phase: string; pos: number } }
type PushBoard = { events: readonly QuestionEvent[]; records(): { id: string; title: string; status?: string; run: { phase: string } }[] }
type Notification = { id: string; sessionID: string; title?: string; body: string; attention?: boolean }

const waitingPhase = (phase: string) => phase === "awaiting_approval" || phase === "held"

export function createPush({ send, enabled, session }: {
  send?: (notification: Notification) => Promise<void>
  enabled: boolean | (() => boolean)
  session: () => string | Promise<string>
}) {
  const announced = new Set<string>()
  const sending = new Set<string>()
  const keyOf = ({ id, run }: WaitingRecord) => `${id}|${run.phase}|${run.pos}`
  const questions = (board?: PushBoard) => {
    if (!board) return []
    const rows: { key: string; id: string; title: string; question: string }[] = []
    for (const record of board.records()) {
      if (record.status === "done" || record.status === "cancelled" || record.run.phase === "done" || record.run.phase === "cancelled") continue
      for (const q of escalatedQuestions(board.events, record.id))
        rows.push({ key: `${record.id}|question|${q.ref}`, id: record.id, title: record.title, question: q.question })
    }
    return rows
  }
  const deliver = async (key: string, body: string) => {
    if (!send || announced.has(key) || sending.has(key)) return
    sending.add(key)
    try {
      const sessionID = await session()
      await send({ id: "openboard:" + key, sessionID, title: "OpenBoard: needs you", body, attention: true })
      announced.add(key)
    } catch {} finally { sending.delete(key) }
  }

  return {
    seed(records: readonly WaitingRecord[], board?: PushBoard) {
      for (const record of records) if (waitingPhase(record.run.phase)) announced.add(keyOf(record))
      for (const row of questions(board)) announced.add(row.key)
    },
    async notify(records: readonly WaitingRecord[], board?: PushBoard) {
      if (!send || !(typeof enabled === "function" ? enabled() : enabled)) return
      for (const record of records) {
        if (!waitingPhase(record.run.phase)) continue
        const label = record.run.phase === "awaiting_approval" ? "approval requested" : "held"
        await deliver(keyOf(record), clip(`${record.id} ${record.title} (${label})`, 160))
      }
      for (const row of questions(board)) await deliver(row.key, clip(`${row.id} ${row.title} (question: ${row.question})`, 160))
    },
  }
}
