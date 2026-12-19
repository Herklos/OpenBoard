import { useEffect, useRef, useState } from "preact/hooks"
import { inboxItems, inboxRefused, postAction } from "../data.ts"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"

const SAVE = "Couldn't save. Try again."
const CANCELLED = "Cancelled."
export const tell = (message: string) => say(message, "polite")

type Watch = { seen: boolean; onApplied: () => void; onRefused: (message: string) => void; onCancelled: () => void }
const watches = new Map<string, Watch>()

export function trackBoardRequest(id: string, hooks: Omit<Watch, "seen">): void {
  watches.set(id, { seen: false, ...hooks })
}

export function useActionWatch(): void {
  const items = inboxItems.value
  const refused = inboxRefused.value
  useEffect(() => {
    for (const [id, watch] of [...watches]) {
      const hit = items.find((row) => row.requestId === id)
      const denied = refused.find((row) => row.id === id)
      if (denied) { watches.delete(id); watch.onRefused(denied.message || "The board refused it."); continue }
      if (hit?.state === "done" || hit?.state === "applied") { watches.delete(id); watch.onApplied(); continue }
      if (hit) { watch.seen = true; continue }
      if (watch.seen) { watches.delete(id); watch.onCancelled() }
    }
  }, [items, refused])
}

export function useBoardAction(verb: string) {
  const [phase, setPhase] = useState<"idle" | "sending" | "queued">("idle")
  const [error, setError] = useState("")
  const applied = useRef<(() => void) | null>(null)
  const finish = () => { setPhase("idle"); applied.current = null }
  const fail = (message: string) => {
    finish()
    setError(message)
    tell(message)
  }
  const send = async (payload: Record<string, unknown>, onApplied: () => void) => {
    if (phase !== "idle") return
    setError("")
    setPhase("sending")
    applied.current = onApplied
    try {
      const result = await postAction(payload)
      if (result.status !== 202 || !result.requestId) return fail(result.sentence || result.outcome || SAVE)
      const requestId = result.requestId
      trackBoardRequest(requestId, {
        onApplied: () => { const fn = applied.current; finish(); fn?.() },
        onRefused: (message) => fail(message),
        onCancelled: () => fail(CANCELLED),
      })
      setPhase("queued")
      const line = `${verb} queued.`
      toast(line)
      tell(line)
    } catch {
      fail(SAVE)
    }
  }
  return { phase, error, setError, send, busy: phase !== "idle" }
}
