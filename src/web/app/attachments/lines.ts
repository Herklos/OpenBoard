import { stepPhrase } from "../../../text.ts"
import type { TimelineEvent, TimelineGroup } from "../model.ts"

export type AttachRow = { name: string; purpose?: string; role?: string; session?: string; model?: string; note?: string; at?: string }

const ORDER = ["input", "output", "evidence"] as const
const TITLE = { input: "Inputs", output: "Outputs", evidence: "Evidence" } as const
const WORD = { input: "Input", output: "Output", evidence: "Evidence" } as const

export type Purpose = (typeof ORDER)[number]

export function purposeOf(purpose?: string): Purpose {
  return purpose === "output" || purpose === "evidence" ? purpose : "input"
}

export function attachmentGroups<T extends { purpose?: string }>(items: T[]): { title: string; purpose: Purpose; items: T[] }[] {
  const buckets: Record<Purpose, T[]> = { input: [], output: [], evidence: [] }
  for (const item of items) buckets[purposeOf(item.purpose)].push(item)
  return ORDER.flatMap((purpose) => buckets[purpose].length ? [{ title: TITLE[purpose], purpose, items: buckets[purpose] }] : [])
}

export function authorLabel(role?: string): string {
  return role ? role : "you"
}

export function clock(at?: string): string {
  const ms = Date.parse(at ?? "")
  if (!Number.isFinite(ms)) return ""
  const date = new Date(ms)
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}`
}

export function sessionPhrase(id: string | undefined, ordinal?: number): string {
  if (!id) return ""
  if (ordinal) return `session ${ordinal}`
  return id.length > 8 ? id.slice(0, 8) : id
}

export function captionText(item: AttachRow, ordinal?: number): string {
  const purpose = WORD[purposeOf(item.purpose)]
  const time = clock(item.at)
  if (!item.role) return [purpose, "you", time].filter(Boolean).join(" · ")
  return [purpose, item.role, sessionPhrase(item.session, ordinal), item.model, time].filter(Boolean).join(" · ")
}

function countFiles(n: number, word: string): string {
  return `${n} ${word} ${n === 1 ? "file" : "files"}`
}

function counts(files: { purpose?: string }[]): string {
  const parts: string[] = []
  for (const purpose of ORDER) {
    const n = files.filter((file) => purposeOf(file.purpose) === purpose).length
    if (n) parts.push(countFiles(n, purpose))
  }
  return parts.join(", ")
}

export function attachedDetail(files: { name: string; purpose?: string }[]): string {
  return `Attached ${counts(files)}: ${files.map((file) => file.name).join(", ")}`
}

export function youAttached(files: { name: string; purpose?: string }[]): string {
  return `You attached ${counts(files)}`
}

export function liveLine(role: string, files: { purpose?: string }[]): string {
  const who = role.charAt(0).toUpperCase() + role.slice(1)
  return `${who} attached ${counts(files)}`
}

export function fileMark(n: number): string {
  return `· ${n} ${n === 1 ? "file" : "files"}`
}

export function sessionOrdinals(events: { session?: string; t: string }[]): Map<string, number> {
  const first = new Map<string, { t: number; i: number }>()
  events.forEach((event, index) => {
    if (!event.session) return
    const parsed = Date.parse(event.t)
    const at = Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER
    const prev = first.get(event.session)
    if (!prev || at < prev.t) first.set(event.session, { t: at, i: prev?.i ?? index })
  })
  return new Map([...first.entries()].sort((a, b) => a[1].t - b[1].t || a[1].i - b[1].i).map(([id], index) => [id, index + 1]))
}

export function applyAttachmentTimeline(groups: TimelineGroup[], events: TimelineEvent[]): TimelineGroup[] {
  const human = events.filter((event) => event.kind === "attach" && !event.session)
  const drop = new Set(human.map((event) => `single:${event.seq}`))
  const newest = human.reduce<TimelineEvent | null>((best, event) => !best || event.seq > best.seq ? event : best, null)
  const you: TimelineGroup | null = newest ? {
    key: "you-files",
    label: youAttached(human.map((event) => ({ name: event.target ?? "file", purpose: event.reason }))),
    time: clock(newest.t),
    steps: "",
    outcome: "",
    open: false,
    single: true,
    events: [],
  } : null
  let placed = false
  const next: TimelineGroup[] = []
  for (const group of groups) {
    if (drop.has(group.key)) {
      if (you && !placed) { next.push(you); placed = true }
      continue
    }
    if (!group.key.startsWith("session:")) { next.push(group); continue }
    const files = group.events.filter((event) => event.kind === "attach")
    if (!files.length) { next.push(group); continue }
    const rest = group.events.filter((event) => event.kind !== "attach")
    const ordered = [...files].sort((a, b) => a.seq - b.seq)
    const mark = fileMark(ordered.length)
    next.push({
      ...group,
      steps: rest.length ? `${stepPhrase(rest.length)} ${mark}` : mark.slice(2),
      events: [...rest, {
        seq: ordered[0]!.seq,
        t: ordered[ordered.length - 1]!.t,
        verb: attachedDetail(ordered.map((event) => ({ name: event.target ?? "file", purpose: event.reason }))),
        kind: "attach",
      }],
    })
  }
  if (you && !placed) next.push(you)
  return next
}
