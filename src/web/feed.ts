import type { ActivityLine } from "../activity.ts"
import type { BoardEvent } from "../events.ts"
import { formatEvent, logText } from "../tail.ts"

export const ACTIVITY_LIMIT = 200

const TOKEN_KEYS = ["input", "output", "reasoning", "cache_read", "cache_write"] as const

export function visibleActivity(lines: ActivityLine[], showText: boolean): ActivityLine[] {
  const secrets = [process.env.OPENCODE_SERVER_PASSWORD ?? ""]
  const out: ActivityLine[] = []
  for (const line of lines) {
    if (line.type === "text" && !showText) continue
    const next: ActivityLine = { ts: line.ts, session: logText(line.session, 300, secrets), role: logText(line.role, 300, secrets), type: line.type }
    const put = (key: "model" | "card" | "step" | "tool" | "target" | "text" | "outcome", max: number) => {
      const text = logText(line[key], max, secrets)
      if (text) next[key] = text
    }
    put("model", 300)
    put("card", 300)
    put("step", 300)
    put("tool", 80)
    put("target", 80)
    put("outcome", 300)
    if (showText) put("text", 200)
    if (typeof line.ok === "boolean") next.ok = line.ok
    if (typeof line.ms === "number") next.ms = line.ms
    if (typeof line.steps === "number") next.steps = line.steps
    if (typeof line.duration_ms === "number") next.duration_ms = line.duration_ms
    if (typeof line.cost === "number") next.cost = line.cost
    if (line.tokens) {
      const tokens: NonNullable<ActivityLine["tokens"]> = {}
      for (const key of TOKEN_KEYS) if (typeof line.tokens[key] === "number") tokens[key] = line.tokens[key]
      if (Object.keys(tokens).length) next.tokens = tokens
    }
    out.push(next)
  }
  return out.slice(-ACTIVITY_LIMIT)
}

export function journalSentence(row: { ts: string; verb: string; actor?: string; record?: string | null; detail?: string; title?: string }): string {
  const type = row.verb === "lease_released" || row.verb === "lease_expired" ? "released" : row.verb
  const event = {
    ts: row.ts || "2000-01-01T00:00:00.000Z",
    seq: 0,
    prev: "",
    hash: "",
    type,
    data: {
      id: row.record ?? undefined,
      role: row.actor,
      title: row.title,
      reason: row.detail || undefined,
      message: row.detail || undefined,
      summary: row.detail || undefined,
    },
  } as BoardEvent
  const formatted = formatEvent(event, {
    level: "verbose",
    show: ["sessions", "tools", "flow", "config", "text"],
    domainTitle: () => "",
    secrets: [],
    card: typeof row.record === "string" ? row.record : undefined,
    title: row.title,
  })
  const message = formatted && typeof formatted !== "string" ? formatted.message.replace(/\s+\((?:undefined)?\)/g, "") : ""
  if (message && !message.includes(row.verb)) return message
  return [row.record, row.actor, row.detail].filter(Boolean).join(" ")
}
