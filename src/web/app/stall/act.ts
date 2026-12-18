import { go, openId, postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { resumeRoleBodies } from "./copy.ts"
import type { StallBlocker } from "./types.ts"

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

export async function runStallAction(id: string, blocker: StallBlocker | undefined, card: string): Promise<{ ok: boolean; reason: string }> {
  if (id === "inspect_card") { openId.value = card; return { ok: true, reason: "" } }
  if (id === "open_agents") { window.dispatchEvent(new Event("openboard-agents")); return { ok: true, reason: "" } }
  if (id === "raise_limit") { rememberFocus(raiseLimitFocus(blocker?.reason)); return { ok: true, reason: "" } }
  try {
    if (id === "resume_role") {
      const bodies = resumeRoleBodies(blocker?.roles ?? [])
      if (!bodies.length) return { ok: false, reason: "no role to resume" }
      for (const body of bodies) {
        const result = await postAction(body)
        if (result.status !== 202) return { ok: false, reason: result.outcome || "resume failed" }
      }
      const roles = bodies.map((body) => body.role)
      toast(roles.length === 1 ? `${roles[0]} resumed.` : "Roles resumed.")
      return { ok: true, reason: "" }
    }
    const role = id === "resume_usage" ? "usage" : "runner"
    const result = await postAction({ action: "runner_resume", role })
    if (result.status !== 202) return { ok: false, reason: result.outcome || "resume failed" }
    toast(id === "resume_usage" ? "Usage resumed." : "Runner resumed.")
    return { ok: true, reason: "" }
  } catch {
    return { ok: false, reason: "" }
  }
}
