export type CardTimelineEvent = {
  seq: number; t: string; verb: string; session?: string; target?: string; durationMs?: number; kind?: string; count?: number; reason?: string; role?: string; via?: string; outcome?: string
}
export type CardTimelineGroup = { key: string; time: string; event: string; actor: string; open: boolean; single: boolean; events: CardTimelineEvent[]; at: number; seq: number }

const V: Record<string, string> = { advanced:"Moved to the next step",filed:"Filed",claimed:"Claimed",released:"Released",submitted:"Submitted",verified:"Verified",approved:"Approved",accepted:"Approved",rejected:"Rejected",held:"Held",requeued:"Requeued",cancelled:"Cancelled",failed:"Failed",started:"Started",stopped:"Stopped",blocked:"Blocked",ran:"Ran",read:"Read" }

export function clockTime(at: string, sec = false): string {
  const ms = Date.parse(at); if (!Number.isFinite(ms)) return ""
  const d = new Date(ms), p = (n: number) => String(n).padStart(2, "0")
  return sec ? `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}` : `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`
}
export function collapseRepeats(events: CardTimelineEvent[]): CardTimelineEvent[] {
  const out: CardTimelineEvent[] = []
  for (const e of events) {
    const p = out[out.length - 1]
    if (p && p.verb === e.verb && p.target === e.target && p.session === e.session) { p.count = (p.count ?? 1) + 1; continue }
    out.push({ ...e, count: 1 })
  }
  return out
}
export function eventLabel(e: CardTimelineEvent): string {
  const x = e.count && e.count > 1 ? ` ×${e.count}` : "", v = e.verb.toLowerCase()
  if (v === "ran" && !e.target?.trim()) return `Ran a command${x}`
  if (v === "read" && e.target && /[*?{]/.test(e.target)) return `Searched files${x}`
  const m = V[v], t = e.target ? ` ${e.target}` : ""
  const head = m ? (v === "ran" || v === "read" ? `${m}${t}${x}` : `${m}${x}`) : `${e.verb}${t}${x}`
  if (typeof e.durationMs === "number" && e.durationMs >= 1000) {
    const s = Math.floor(e.durationMs / 1000)
    return `${head} · ${s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`}`
  }
  return head
}
export const formatSessionEvent = (g: CardTimelineGroup) => g.event
export const formatSessionActor = (g: CardTimelineGroup) => g.actor

function kind(e: CardTimelineEvent) {
  const v = e.verb.toLowerCase()
  if (e.kind === "handoff") return "handoff"
  if (v === "filed" || v === "record_filed" || v === "created") return "filed"
  if (v === "accepted" || v === "approved" || v === "rejected") return "verdict"
  if (v === "blocked" || v === "block" || v.includes("guard") || /no approved spec/i.test(e.reason ?? "")) return "guard"
  return e.session ? "session" : "single"
}
function chain(events: CardTimelineEvent[]) {
  const labels = collapseRepeats([...events].sort((a, b) => a.t.localeCompare(b.t) || a.seq - b.seq)).map(eventLabel)
  return labels.length <= 3 ? labels.join(" → ") : `${labels[0]} → ${labels[1]} → … → ${labels[labels.length - 1]}`
}
export function toTimelineEvents(events: { seq: number; t?: string; verb?: string; session?: string; target?: string; durationMs?: number; kind?: string }[], history: Record<string, unknown>[]): CardTimelineEvent[] {
  const map = new Map<number, CardTimelineEvent>()
  history.forEach((row, i) => {
    if (!row || typeof row !== "object") return
    const seq = typeof row.seq === "number" ? row.seq : -(i + 1)
    const event = typeof row.event === "string" ? row.event : typeof row.milestone === "string" ? row.milestone : ""
    if (!event) return
    const by = row.by && typeof row.by === "object" ? row.by as Record<string, unknown> : null
    map.set(seq, { seq, t: typeof row.ts === "string" ? row.ts : "", verb: event, kind: "history", ...(typeof row.reason === "string" ? { reason: row.reason } : {}), ...(by && typeof by.role === "string" ? { role: by.role } : {}), ...(by && typeof by.via === "string" ? { via: by.via } : {}) })
  })
  for (const e of events) map.set(e.seq, { seq: e.seq, t: e.t ?? "", verb: e.verb ?? "", ...(e.session ? { session: e.session } : {}), ...(e.target ? { target: e.target } : {}), ...(typeof e.durationMs === "number" ? { durationMs: e.durationMs } : {}), ...(e.kind ? { kind: e.kind } : {}) })
  return [...map.values()].filter((e) => e.verb).sort((a, b) => a.seq - b.seq)
}
export function groupCardEvents(events: CardTimelineEvent[], lease?: unknown, now = Date.now()): CardTimelineGroup[] {
  const live = lease && typeof lease === "object" ? (() => {
    const r = lease as { role?: unknown; session?: unknown; expiresAt?: unknown }
    const role = typeof r.role === "string" ? r.role : "", session = typeof r.session === "string" ? r.session : "", end = typeof r.expiresAt === "string" ? Date.parse(r.expiresAt) : NaN
    return role && session && end > now ? { role, session } : null
  })() : null
  const by = new Map<string, CardTimelineEvent[]>(), rest: CardTimelineEvent[] = []
  for (const e of events) {
    if (kind(e) === "session" && e.session) { const list = by.get(e.session) ?? []; list.push(e); by.set(e.session, list) }
    else rest.push(e)
  }
  const order = [...by.entries()].sort((a, b) => Math.min(...a[1].map((r) => Date.parse(r.t))) - Math.min(...b[1].map((r) => Date.parse(r.t))))
  const num = new Map(order.map(([id], i) => [id, i + 1])), groups: CardTimelineGroup[] = []
  for (const [id, rows] of by) {
    const ordered = [...rows].sort((a, b) => a.t.localeCompare(b.t) || a.seq - b.seq)
    const role = ordered.find((r) => r.role)?.role || "session", newest = ordered[ordered.length - 1]!
    const times = ordered.map((e) => Date.parse(e.t)).filter(Number.isFinite)
    const mins = times.length < 2 ? 1 : Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / 6e4))
    groups.push({ key: `session:${id}`, time: clockTime(newest.t), event: `› Session ${num.get(id) ?? 1} · ${chain(ordered)}`, actor: `${role} · ${mins} min`, open: (live?.session === id && live.role === role) || ordered.some((r) => /fail/i.test(r.verb) || r.outcome === "failed" || /\bblock/i.test(r.verb)), single: false, events: collapseRepeats(ordered), at: Date.parse(newest.t), seq: newest.seq })
  }
  for (const e of rest) {
    const k = kind(e), who = !e.role || e.role === "owner" ? "You" : e.role
    let label = eventLabel(e), single = true, open = false
    if (k === "filed") label = `Filed by ${who}${e.via ? ` (${e.via})` : ""}`
    else if (k === "handoff") { label = `Handoff from ${e.target || "the previous session"}`; single = false }
    else if (k === "guard") { label = `Guard check: ${e.reason || e.target || "a check failed"}`; single = false; open = true }
    else if (k === "verdict") { label = `Verdict: ${e.verb.toLowerCase() === "rejected" ? "rejected" : "approved"}`; single = false }
    groups.push({ key: `${k}:${e.seq}`, time: clockTime(e.t), event: label, actor: who, open, single, events: single ? [] : [e], at: Date.parse(e.t), seq: e.seq })
  }
  const stamp = (n: number) => Number.isFinite(n) ? n : 0
  return groups.sort((a, b) => stamp(b.at) - stamp(a.at) || b.seq - a.seq || b.key.localeCompare(a.key))
}
