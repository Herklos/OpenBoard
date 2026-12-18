import { useEffect, useRef } from "preact/hooks"
import { needs, shellStatus } from "../data.ts"
import { say } from "../ui/use-action.tsx"
import { rankBlockers, stallActive, stallLiveLine } from "./copy.ts"
import { asBlockers } from "./types.ts"

export function useStallNarration(): void {
  const blockers = asBlockers(needs.value.blockers)
  const running = shellStatus.value.running
  const prev = useRef("")
  const lead = rankBlockers(blockers)[0] ?? null
  const active = stallActive(blockers, running)
  const key = active && lead ? `${lead.reason}:${lead.readyBlockedCount}:${typeof lead.roles === "string" ? lead.roles : lead.roles.join(",")}` : ""
  useEffect(() => {
    const before = prev.current
    if (before === key) return
    prev.current = key
    if (!before && !key) return
    if (!key) { say(stallLiveLine("end", null), "polite"); return }
    say(stallLiveLine(before ? "change" : "start", lead), "polite")
  }, [key])
}
