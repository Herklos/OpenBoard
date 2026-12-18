import { needSection, type NeedRow } from "../model.ts"
import { rankBlockers } from "./copy.ts"
import type { StallBlocker } from "./types.ts"

export type StuckRow = { item: NeedRow; causedBy?: string }

function idOf(item: NeedRow): string {
  return String(item.id ?? "")
}

function runnerIds(blocker: StallBlocker): string[] {
  if (blocker.reason === "daily_limit") return ["runner:daily_limit"]
  if (blocker.reason === "suspended") {
    if (blocker.roles === "all") return []
    return blocker.roles.filter(Boolean).map((role) => `runner:${role}`)
  }
  if (blocker.reason === "paused") return ["runner:paused"]
  if (blocker.reason === "usage_stopped") return ["runner:usage"]
  return []
}

export function stuckOrder(items: NeedRow[], blockers: StallBlocker[]): StuckRow[] {
  const stuck = items.filter((item) => needSection(item) === "stuck")
  const used = new Set<string>()
  const out: StuckRow[] = []
  const take = (item: NeedRow, causedBy?: string) => {
    const id = idOf(item)
    if (id && used.has(id)) return
    if (id) used.add(id)
    out.push({ item, ...(causedBy ? { causedBy } : {}) })
  }
  for (const blocker of rankBlockers(blockers)) {
    const matches = runnerIds(blocker)
    const synthesize = blocker.reason === "paused" || blocker.reason === "usage_stopped" || blocker.reason === "daily_limit" || blocker.reason === "suspended"
    for (const match of matches) {
      const row = stuck.find((item) => idOf(item) === match)
      if (row) take(row)
      else if (synthesize) take({ id: match, kind: "runner", title: "", summary: "" })
    }
    const trigger = blocker.triggerCard
    if (!trigger) continue
    const card = stuck.find((item) => idOf(item) === trigger.id)
    if (card) take(card, blocker.reason)
    else if (!items.some((item) => idOf(item) === trigger.id)) {
      take({ id: trigger.id, title: trigger.title, trigger, reason: blocker.reason }, blocker.reason)
    }
  }
  const rest = stuck.filter((item) => !used.has(idOf(item)))
  rest.sort((a, b) => String(b.sinceUtc ?? "").localeCompare(String(a.sinceUtc ?? "")))
  for (const item of rest) take(item)
  return out
}
