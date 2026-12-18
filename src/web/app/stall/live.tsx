import { useEffect, useRef } from "preact/hooks"
import { needs, shellStatus } from "../data.ts"
import { say } from "../ui/use-action.tsx"
import { rankBlockers, stallActive, stallLiveLine } from "./copy.ts"
import { asBlockers } from "./types.ts"

function loopParked(items: { id?: unknown; parked?: unknown }[] | undefined): { id: string; n: number }[] {
  const out: { id: string; n: number }[] = []
  for (const item of items ?? []) {
    const parked = item.parked
    if (!parked || typeof parked !== "object" || (parked as { reason?: unknown }).reason !== "loop_guard") continue
    const id = String(item.id ?? "")
    if (!id) continue
    const attempts = (parked as { attempts?: unknown }).attempts
    const sessions = (parked as { sessions?: unknown }).sessions
    const n = typeof attempts === "number" ? attempts : Array.isArray(sessions) ? sessions.length : 0
    out.push({ id, n })
  }
  return out
}

export function useStallNarration(): void {
  const blockers = asBlockers(needs.value.blockers)
  const running = shellStatus.value.running
  const prev = useRef("")
  const initialized = useRef(false)
  const parkedBefore = useRef<Set<string> | null>(null)
  const lead = rankBlockers(blockers)[0] ?? null
  const active = stallActive(blockers, running)
  const key = active && lead ? `${lead.reason}:${lead.readyBlockedCount}:${typeof lead.roles === "string" ? lead.roles : lead.roles.join(",")}` : ""
  const loaded = Array.isArray(needs.value.items)
  const parked = loopParked(needs.value.items)
  const parkedKey = `${loaded ? "1" : "0"}:${parked.map((row) => `${row.id}:${row.n}`).join("|")}`
  useEffect(() => {
    if (!loaded) return
    const before = prev.current
    prev.current = key
    if (!initialized.current) {
      initialized.current = true
      return
    }
    if (before === key) return
    if (!key) { say(stallLiveLine("end", null), "polite"); return }
    say(stallLiveLine(before ? "change" : "start", lead), "polite")
  }, [key, loaded])
  useEffect(() => {
    if (!loaded) return
    const ids = new Set(parked.map((row) => row.id))
    const prior = parkedBefore.current
    parkedBefore.current = ids
    if (!prior) return
    const lines = parked.filter((row) => !prior.has(row.id)).map((row) => `${row.id} paused after ${row.n} identical failures.`)
    if (lines.length) say(lines.join(" "), "polite")
  }, [parkedKey])
}
