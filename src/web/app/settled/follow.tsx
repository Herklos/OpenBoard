import { useEffect, useRef, useState } from "preact/hooks"
import { inboxItems, inboxRefused, needs, postAction } from "../data.ts"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"
import { stepWatches, type LiveWatch } from "./copy.ts"

const SAVE = "Couldn't save. Try again."
const CANCELLED = "Cancelled."
const UNAVAILABLE = "Action status unavailable — reload to check."
export const tell = (message: string) => say(message, "polite")

const watches = new Map<string, LiveWatch>()

export function trackBoardRequest(id: string, hooks: Omit<LiveWatch, "seen" | "polls">): void {
  watches.set(id, { seen: false, polls: 0, ...hooks })
}

export function useActionWatch(): void {
  const items = inboxItems.value
  const refused = inboxRefused.value
  const snap = needs.value
  useEffect(() => { stepWatches(watches, items, refused) }, [items, refused, snap])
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
