// One OpenBoard session title, updated from status(). No journal write. Session errors are logged and swallowed.
import type { StatusData } from "./status.ts"

const WINDOW_MS = 10 * 60 * 1000
const PREFIX = /^OpenBoard(?::| \(read-only\):)/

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
    if (failing && error) text = `OpenBoard: ${failing.role} stopped: ${error.message}`
    else text = `OpenBoard: ${counts.records} records, ${counts.needsYou} need you, runner on`
  }
  text = text.replace(/[\u0000-\u001F\u007F]/g, "")
  return text.length > 120 ? text.slice(0, 120) : text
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
  const causeAt = new Map<string, number>()

  function rows(value: unknown): Row[] {
    const list = Array.isArray(value) ? value : value && typeof value === "object" && Array.isArray((value as { data?: unknown }).data) ? (value as { data: unknown[] }).data : []
    return list.filter((row): row is Row => !!row && typeof row === "object" && typeof (row as Row).id === "string")
  }

  async function sync(kind: "start" | "cause" | "resume", role = ""): Promise<void> {
    try {
      if (kind === "cause" && causeAt.has(role) && opts.now() - causeAt.get(role)! < WINDOW_MS) return
      const data = opts.status()
      const reader = data.server.mode === "reader"
      const title = sessionTitle(data, opts.counts())
      const accept = (row: Row) => reader ? (row.title ?? "").startsWith("OpenBoard (read-only):") : PREFIX.test(row.title ?? "")
      const listed = rows(await opts.list())
      if (id && !listed.some((row) => row.id === id && accept(row))) id = undefined
      if (!id) {
        const found = listed.find((row) => accept(row))
        if (found) id = found.id
      }
      if (title === last && id) return
      if (!id) id = await opts.create(title)
      else await opts.update(id, title)
      last = title
      if (kind === "cause") causeAt.set(role, opts.now())
    } catch (e) {
      opts.log(e instanceof Error ? e.message : String(e))
    }
  }

  return { sync }
}
