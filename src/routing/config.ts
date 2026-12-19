import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"

export type RoutingConfig = { questions: "owner" | "planner_first"; timeout_minutes: number; error?: string }

const QUESTIONS = ["owner", "planner_first"] as const

function defaults(): RoutingConfig {
  return { questions: "planner_first", timeout_minutes: 30 }
}

export const ROUTING_LIVE = ["routing.questions", "routing.timeout_minutes"] as const

export function routingDefaultValues(): Record<string, unknown> {
  const base = defaults()
  return { "routing.questions": base.questions, "routing.timeout_minutes": base.timeout_minutes }
}

export function parseRoutingConfig(raw: unknown): RoutingConfig {
  const config = defaults()
  if (raw === undefined || raw === null) return config
  if (typeof raw !== "object" || Array.isArray(raw)) return { ...config, error: "routing must be an object." }
  const body = raw as Record<string, unknown>
  const errors: string[] = []
  if (body.questions !== undefined) {
    if (typeof body.questions !== "string" || !(QUESTIONS as readonly string[]).includes(body.questions)) errors.push("routing.questions must be owner or planner_first.")
    else config.questions = body.questions as RoutingConfig["questions"]
  }
  if (body.timeout_minutes !== undefined) {
    const timeout = body.timeout_minutes
    if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0) errors.push("routing.timeout_minutes must be a positive number.")
    else config.timeout_minutes = timeout
  }
  if (errors.length) config.error = errors.join(" ")
  return config
}

export function loadRoutingConfig(boardDir: string): RoutingConfig {
  const path = join(boardDir, "config.yaml")
  if (!existsSync(path)) return defaults()
  let doc: unknown
  try { doc = parse(readFileSync(path, "utf8")) }
  catch { return { ...defaults(), error: "routing config could not be read." } }
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || !Object.hasOwn(doc, "routing")) return defaults()
  return parseRoutingConfig((doc as { routing: unknown }).routing)
}
