import { useEffect, useRef, useState } from "preact/hooks"
import { inboxItems, inboxRefused, needs, postAction } from "../data.ts"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"

const SAVE = "Couldn't save. Try again."
const CANCELLED = "Cancelled."
const UNAVAILABLE = "Action status unavailable — reload to check."
export const tell = (message: string) => say(message, "polite")

type Watch = { seen: boolean; polls: number; onApplied: (sentBack?: boolean) => void; onRefused: (message: string) => void; onCancelled: () => void; onUnconfirmed: () => void }

const watches = new Map<string, Watch>()

export function trackBoardRequest(id: string, hooks: Omit<Watch, "seen" | "polls">): void {
  watches.set(id, { seen: false, polls: 0, ...hooks })
}

export function useActionWatch(): void {
  const items = inboxItems.value
  const refused = inboxRefused.value
  const snap = needs.value
  useEffect(() => {
    for (const [id, watch] of [...watches]) {
      const hit = items.find((row) => row.requestId === id)
      const denied = refused.find((row) => row.id === id)
      if (denied) { watches.delete(id); watch.onRefused(denied.message || "Refused."); continue }
      if (hit?.state === "done" || hit?.state === "applied") { watches.delete(id); watch.onApplied(hit.sentBack); continue }
      if (hit?.state === "cancelled") { watches.delete(id); watch.onCancelled(); continue }
      if (hit) { watch.seen = true; watch.polls = 0; continue }
      const polls = watch.polls + 1
      if (watch.seen || polls >= 3) { watches.delete(id); watch.onUnconfirmed(); continue }
      watch.polls = polls
    }
  }, [items, refused, snap])
}

export function useBoardAction(verb: string) {
  const [phase, setPhase] = useState<"idle" | "sending" | "queued">("idle")
  const [error, setError] = useState("")
  const applied = useRef<((sentBack?: boolean) => void) | null>(null)
  const finish = () => { setPhase("idle"); applied.current = null }
  const fail = (message: string) => { finish(); setError(message); tell(message) }
  const send = async (payload: Record<string, unknown>, onApplied: (sentBack?: boolean) => void) => {
    if (phase !== "idle") return
    setError("")
    setPhase("sending")
    applied.current = onApplied
    try {
      const result = await postAction(payload)
      if (result.status !== 202 || !result.requestId) return fail(result.sentence || result.outcome || SAVE)
      trackBoardRequest(result.requestId, {
        onApplied: (sentBack) => { const fn = applied.current; finish(); fn?.(sentBack) },
        onRefused: (message) => fail(message),
        onCancelled: () => fail(CANCELLED),
        onUnconfirmed: () => fail(UNAVAILABLE),
      })
      setPhase("queued")
      const line = `${verb} queued.`
      toast(line)
      tell(line)
    } catch { fail(SAVE) }
  }
  return { phase, error, setError, send, busy: phase !== "idle" }
}
