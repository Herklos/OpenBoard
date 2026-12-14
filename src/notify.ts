// One OpenBoard session title, updated from status(). No journal write. Session errors are logged and swallowed.
import type { StatusData } from "./status.ts"
import { clip } from "./text.ts"

const WINDOW_MS = 10 * 60 * 1000
const WRITER = "OpenBoard:"
const READER = "OpenBoard (read-only):"

export function sessionTitle(data: StatusData, counts: { records: number; needsYou: number }): string {
  let text: string
  if (data.server.mode === "reader") {
    text = `OpenBoard (read-only): journal held by pid ${data.server.holder?.pid ?? "?"}`
  } else if (data.runner.state === "refused") {
    text = `OpenBoard: runner refused: ${data.runner.why}`
  } else if (data.runner.state === "off") {
    text = `OpenBoard: runner off: ${data.runner.why}`
  } else {
    const failing = data.roles.find((role) => role.line.startsWith("suspended") || role.line.includes("failure "))
    const error = failing && data.errors.find((item) => item.role === failing.role)
    const suspended = data.roles.find((role) => role.line.startsWith("suspended"))
    const fromSuspension = suspended && suspensionTitle(suspended.role, suspended.line)
    const authLine = suspended?.line.includes("login expired") ? data.login?.[0] : undefined
    if (failing && error && !authLine) text = `OpenBoard: ${failing.role} stopped: ${error.message}`
    else if (authLine) text = `OpenBoard: ${authLine}`
    else if (fromSuspension) text = fromSuspension
    else text = `OpenBoard: ${counts.records} records, ${counts.needsYou} need you, runner on`
  }
  text = text.replace(/[\u0000-\u001F\u007F]/g, "")
  return clip(text, 120)
}

function suspensionTitle(role: string, line: string): string | undefined {
  const match = /suspended until (?:\d{4}-\d{2}-\d{2} )?(\d{2}:\d{2}) (\S+)(?: \(\d{2}:\d{2} UTC\))? \(level \d+\): ([^;(.]+)/.exec(line)
  if (!match) return `OpenBoard: ${role} suspended`
  const kind = match[3].trim()
  const what = kind === "idle" || kind === "limit" ? `${kind} ×3` : kind
  return `OpenBoard: ${role} suspended: ${what}, resumes ${match[1]} ${match[2]}`
}

type Row = { id: string; title?: string }

export function createSessionNotice(opts: {
  now: () => number
  log: (message: string) => void
  status: () => StatusData
  counts: () => { records: number; needsYou: number }
  list: () => Promise<unknown>
  create: (title: string) => Promise<string>
  update: (id: string, title: string) => Promise<void>
}) {
  let id: string | undefined
  let last = ""
  let chain = Promise.resolve()
  const causeAt = new Map<string, number>()

  function rows(value: unknown): Row[] {
    const list = Array.isArray(value) ? value : value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data) ? (value as { data: unknown[] }).data : []
    return list.filter((row): row is Row => !!row && typeof row === "object" && typeof (row as Row).id === "string")
  }

  async function once(kind: "start" | "cause" | "resume", role = ""): Promise<void> {
    try {
      if (kind === "cause" && causeAt.has(role) && opts.now() - causeAt.get(role)! < WINDOW_MS) return
      const data = opts.status()
      const reader = data.server.mode === "reader"
      const title = sessionTitle(data, opts.counts())
      const listed = rows(await opts.list())
      const own = listed.find((row) => (row.title ?? "").startsWith(reader ? READER : WRITER))
      const found = own ?? (reader ? undefined : listed.find((row) => (row.title ?? "").startsWith(READER)))
      const still = id ? listed.find((row) => row.id === id) : undefined
      const remembered = still && still.title === last ? id : undefined
      id = found?.id ?? remembered
      if (title === last && id) return
      if (!id) id = await opts.create(title)
      else await opts.update(id, title)
      last = title
      const line = data.roles.find((item) => item.role === role)?.line ?? ""
      if (kind === "cause" && (line.startsWith("suspended") || line.includes("failure ") || data.runner.state !== "on"))
        causeAt.set(role, opts.now())
    } catch (e) {
      opts.log(e instanceof Error ? e.message : String(e))
    }
  }

  function sync(kind: "start" | "cause" | "resume", role = ""): Promise<void> {
    const run = chain.then(() => once(kind, role))
    chain = run.then(() => {}, () => {})
    return run
  }

  return { sync }
}
