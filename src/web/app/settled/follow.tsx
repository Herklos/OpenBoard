import { useEffect, useRef, useState } from "preact/hooks"
import { inboxItems, inboxRefused, postAction } from "../data.ts"
import { inboxDisposition, postDisposition } from "./copy.ts"
import { say } from "../ui/use-action.tsx"
import { toast } from "../ui/toast.tsx"

const SAVE = "Couldn't save. Try again."
const tell = (message: string) => say(message, "polite")

export function useBoardAction(verb: string) {
  const [phase, setPhase] = useState<"idle" | "sending" | "queued">("idle")
  const [error, setError] = useState("")
  const [requestId, setRequestId] = useState("")
  const applied = useRef<(() => void) | null>(null)
  const items = inboxItems.value
  const refused = inboxRefused.value
  useEffect(() => {
    if (!requestId || phase !== "queued") return
    const hit = items.find((row) => row.requestId === requestId)
    const denied = refused.find((row) => row.id === requestId)
    const next = inboxDisposition(hit?.state, Boolean(denied))
    if (next === "pending") return
    setRequestId("")
    setPhase("idle")
    if (next === "refused") {
      const message = denied?.message || "The board refused it."
      setError(message)
      tell(message)
      return
    }
    applied.current?.()
    applied.current = null
  }, [items, refused, requestId, phase])
  const fail = (message: string) => {
    setPhase("idle")
    applied.current = null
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
      if (postDisposition(result.status, result.requestId) === "failed") return fail(result.sentence || result.outcome || SAVE)
      setRequestId(result.requestId!)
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
