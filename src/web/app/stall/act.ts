import { go, offline, openId, postAction, refresh, token } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { resumeRoleBodies } from "./copy.ts"
import type { StallBlocker } from "./types.ts"

type StallBody = Record<string, unknown>
const stallQueue: StallBody[] = []
let flushing = false

async function resumePausedRunner(): Promise<{ status: number; outcome: string }> {
  const headers = new Headers({ "Content-Type": "application/json" })
  if (token) headers.set("Authorization", `Bearer ${token}`)
  const fail = async (res: Response) => {
    const body = await res.json().catch(() => null) as { message?: string; error?: string } | null
    return { status: res.status, outcome: body?.message || body?.error || "" }
  }
  const pause = await fetch("/api/settings/pause", { method: "POST", headers, body: JSON.stringify({ paused: false }) })
  if (!pause.ok) return fail(pause)
  const read = await fetch("/api/settings", { headers })
  if (!read.ok) return fail(read)
  const body = await read.json() as { version?: string; path?: string; values?: Record<string, unknown> }
  if (body.values?.["runner.enabled"] !== false) return { status: 200, outcome: "" }
  const put = await fetch("/api/settings", { method: "PUT", headers, body: JSON.stringify({ files: { [body.path ?? ""]: body.version }, changes: [{ key: "runner.enabled", value: true }] }) })
  return put.ok ? { status: 200, outcome: "" } : fail(put)
}

export function stallQueueLength(): number {
  return stallQueue.length
}

async function replayStall(body: StallBody): Promise<{ status: number }> {
  if (body.action === "resume_runner") return resumePausedRunner()
  return postAction(body)
}

async function flushStallQueue(): Promise<void> {
  if (flushing || offline.value) return
  flushing = true
  try {
    while (stallQueue.length && !offline.value) {
      const body = stallQueue[0]!
      try {
        const result = await replayStall(body)
        if (result.status !== 202 && result.status !== 200) break
        stallQueue.shift()
      } catch {
        break
      }
    }
  } finally {
    flushing = false
  }
}

offline.subscribe((down) => { if (!down) void flushStallQueue() })

/** Post a stall or parked gesture. When the board is offline or the server does not answer, keep the body and replay it on the next successful connection. */
export async function deliverStall(body: StallBody): Promise<{ status: number; outcome: string; queued: boolean; code?: string; requestId?: string }> {
  if (offline.value || browserOffline()) {
    stallQueue.push(body)
    return { status: 202, outcome: "queued", queued: true }
  }
  try {
    const result = await postAction(body)
    return { ...result, queued: false }
  } catch {
    stallQueue.push(body)
    return { status: 202, outcome: "queued", queued: true }
  }
}

const FOCUS_KEY = "openboard-settings-focus"

export function raiseLimitFocus(reason: StallBlocker["reason"] | undefined): string {
  return reason === "usage_stopped" ? "usage.stop.cost" : "max_sessions_per_day"
}

export function rememberFocus(focus: string): void {
  try { sessionStorage.setItem(FOCUS_KEY, focus) } catch { /* private mode */ }
  go(`#/settings?focus=${encodeURIComponent(focus)}`)
}

export function takeFocus(): string {
  let stored = ""
  try {
    stored = sessionStorage.getItem(FOCUS_KEY) ?? ""
    if (stored) sessionStorage.removeItem(FOCUS_KEY)
  } catch { /* private mode */ }
  const query = location.hash.replace(/^#/, "")
  const cut = query.search(/[?&]/)
  const params = new URLSearchParams(cut < 0 ? "" : query.slice(cut + 1))
  return params.get("focus") || stored
}

function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false
}

export async function runStallAction(id: string, blocker: StallBlocker | undefined, card: string): Promise<{ ok: boolean; reason: string; queued?: boolean }> {
  if (id === "inspect_card") { openId.value = card; return { ok: true, reason: "" } }
  if (id === "open_agents") { window.dispatchEvent(new Event("openboard-agents")); return { ok: true, reason: "" } }
  if (id === "raise_limit") { rememberFocus(raiseLimitFocus(blocker?.reason)); return { ok: true, reason: "" } }
  try {
    if (id === "resume_runner") {
      if (offline.value || browserOffline()) {
        stallQueue.push({ action: "resume_runner" })
        return { ok: true, queued: true, reason: "queued" }
      }
      try {
        const result = await resumePausedRunner()
        if (result.status !== 200) return { ok: false, reason: result.outcome || "resume failed" }
      } catch {
        stallQueue.push({ action: "resume_runner" })
        return { ok: true, queued: true, reason: "queued" }
      }
      void refresh()
      toast("Runner resumed.")
      return { ok: true, reason: "" }
    }
    if (id === "resume_role") {
      const bodies = resumeRoleBodies(blocker?.roles ?? [])
      if (!bodies.length) return { ok: false, reason: "no role to resume" }
      for (const body of bodies) {
        const result = await deliverStall(body)
        if (result.queued) return { ok: true, reason: "queued" }
        if (result.status !== 202) return { ok: false, reason: result.outcome || "resume failed" }
      }
      const roles = bodies.map((body) => body.role)
      toast(roles.length === 1 ? `${roles[0]} resumed.` : "Roles resumed.")
      return { ok: true, reason: "" }
    }
    const role = "usage"
    const result = await deliverStall({ action: "runner_resume", role })
    if (result.queued) return { ok: true, reason: "queued" }
    if (result.status !== 202) return { ok: false, reason: result.outcome || "resume failed" }
    if (id !== "resume_usage") toast("Runner resumed.")
    return { ok: true, reason: "" }
  } catch {
    return { ok: false, reason: "" }
  }
}
