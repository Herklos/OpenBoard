// Sends one attention notification per waiting record phase and step.
import type { BoardRecord } from "./store.ts"
import { clip } from "./text.ts"

type WaitingRecord = Pick<BoardRecord, "id" | "title"> & { run: { phase: string; pos: number } }
type Notification = { id: string; sessionID: string; title?: string; body: string; attention?: boolean }

export function createPush({ send, enabled, session }: {
  send?: (notification: Notification) => Promise<void>
  enabled: boolean | (() => boolean)
  session: () => string | Promise<string>
}) {
  const announced = new Set<string>()
  const sending = new Set<string>()
  const keyOf = ({ id, run }: WaitingRecord) => `${id}|${run.phase}|${run.pos}`

  return {
    seed(records: readonly WaitingRecord[]) {
      for (const record of records) announced.add(keyOf(record))
    },
    async notify(records: readonly WaitingRecord[]) {
      if (!send || !(typeof enabled === "function" ? enabled() : enabled)) return
      for (const record of records) {
        const key = keyOf(record)
        if (announced.has(key) || sending.has(key)) continue
        sending.add(key)
        try {
          const sessionID = await session()
          const label = record.run.phase === "awaiting_approval" ? "approval requested" : "held"
          await send({
            id: "openboard:" + key,
            sessionID,
            title: "OpenBoard: needs you",
            body: clip(`${record.id} ${record.title} (${label})`, 160),
            attention: true,
          })
          announced.add(key)
        } catch {} finally {
          sending.delete(key)
        }
      }
    },
  }
}
