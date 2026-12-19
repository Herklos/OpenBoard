import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, statSync, watch, type FSWatcher } from "node:fs"
import { join } from "node:path"
import type { ServerResponse } from "node:http"
import { fileGen, gatesOf, maskReadOnly, parseLogLines, presentLines, readTranscript, sessionAlias, type ReadOpts } from "./read.ts"
import { PAGE_BYTES, type LogLine, type LogSseEvent } from "./types.ts"

const PATH = /^\/api\/session\/([^/]+)\/log$/

function gone(error: unknown): boolean {
  const code = (error as { code?: string }).code
  return code === "ENOENT" || code === "EACCES" || code === "EPERM"
}

export function stripReadOnlyLine(line: LogLine, show: readonly string[] = []): LogLine {
  return maskReadOnly(line, gatesOf(show))
}

export function stripReadOnlyEvent(event: LogSseEvent, show: readonly string[] = []): LogSseEvent {
  return { ...event, lines: event.lines.map((line) => stripReadOnlyLine(line, show)) }
}

type Send = (res: ServerResponse, status: number, body: string, type: string) => void
type Json = (res: ServerResponse, status: number, body: unknown) => void

export function trySessionLog(method: string, path: string, search: URLSearchParams, ctx: {
  boardDir: string
  readOnly: boolean
  show: readonly string[]
  roots: Array<string | undefined>
  keepDays?: number
  res: ServerResponse
  json: Json
  send: Send
}): boolean {
  if (method !== "GET") return false
  const match = PATH.exec(path)
  if (!match) return false
  let id = ""
  try {
    id = decodeURIComponent(match[1]!)
  } catch {
    ctx.send(ctx.res, 400, JSON.stringify({ error: "bad_id" }), "application/json; charset=utf-8")
    return true
  }
  if (id.length < 1 || id.length > 200) {
    ctx.send(ctx.res, 400, JSON.stringify({ error: "bad_id" }), "application/json; charset=utf-8")
    return true
  }
  const afterRaw = search.get("after")
  const after = afterRaw !== null && /^\d+$/.test(afterRaw) ? Number(afterRaw) : 0
  const fbRaw = search.get("fb")
  const fb = fbRaw !== null && /^\d+$/.test(fbRaw) ? Number(fbRaw) : 0
  const gen = search.get("gen") || undefined
  const opts: ReadOpts = { show: ctx.show, readOnly: ctx.readOnly, roots: ctx.roots, ...(gen ? { gen } : {}), ...(fb ? { fb } : {}) }
  const page = readTranscript(ctx.boardDir, id, after, undefined, opts)
  if (!page) {
    const keepDays = Number.isInteger(ctx.keepDays) && (ctx.keepDays ?? 0) >= 0 ? ctx.keepDays : 14
    ctx.send(ctx.res, 404, JSON.stringify({ error: "not_found", keepDays }), "application/json; charset=utf-8")
    return true
  }
  if (ctx.readOnly) page.lines = page.lines.map((line) => stripReadOnlyLine(line, ctx.show))
  ctx.json(ctx.res, 200, page)
  return true
}

export function sessionDirStamp(dir: string): string {
  let names: string[] = []
  try { names = readdirSync(dir) } catch { names = [] }
  const bits = names.map((name) => {
    try {
      const st = statSync(join(dir, name))
      return `${name}:${st.size}:${st.mtimeMs}:${st.ino}`
    } catch { return `${name}:gone` }
  })
  return bits.sort().join("|")
}

function withFile<T>(path: string, fn: (fd: number, size: number, ino: number, dev: number, born: number, ctime: number) => T): T | undefined {
  let fd = -1
  try {
    fd = openSync(path, "r")
    const st = fstatSync(fd)
    return fn(fd, st.size, st.ino, st.dev, st.birthtimeMs, st.ctimeMs)
  } catch (error) {
    if (gone(error)) return
    return
  } finally { if (fd >= 0) try { closeSync(fd) } catch { /* closed */ } }
}

function committed(path: string): { at: number; ino: number } | undefined {
  return withFile(path, (fd, size, ino) => {
    if (!size) return { at: 0, ino }
    const n = Math.min(size, 65536)
    const buf = Buffer.alloc(n)
    readSync(fd, buf, 0, n, size - n)
    const cut = buf.lastIndexOf(0x0a)
    return { at: cut < 0 ? 0 : size - n + cut + 1, ino }
  })
}

export function watchSessionLogs(boardDir: string, emit: (event: LogSseEvent) => void, opts: { readOnly: () => boolean; roots: Array<string | undefined>; show?: () => readonly string[] }): { close(): void } {
  const dir = join(boardDir, "state", "sessions")
  try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  const offsets = new Map<string, { at: number; ino: number }>()
  let watcher: FSWatcher | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  const pending = new Set<string>()
  const take = (name: string) => {
    if (!name.endsWith(".ndjson")) return
    const path = join(dir, name)
    const key = name.slice(0, -".ndjson".length)
    const session = sessionAlias(boardDir, key)
    for (;;) {
      const read = withFile(path, (fd, size, ino, dev, born, ctime) => {
        const prev = offsets.get(path)
        const replaced = !!prev && prev.ino !== ino
        const from = !prev || replaced || size < prev.at ? 0 : prev.at
        if (size <= from) { offsets.set(path, { at: from, ino }); return { idle: true as const } }
        const len = Math.min(PAGE_BYTES, size - from)
        const buf = Buffer.alloc(len)
        readSync(fd, buf, 0, len, from)
        const headN = Math.min(size, 4096)
        const head = Buffer.alloc(headN)
        if (headN) readSync(fd, head, 0, headN, 0)
        const gen = fileGen({ dev, ino, birthtimeMs: born, ctimeMs: ctime }, head)
        const lastNl = buf.lastIndexOf(0x0a)
        if (lastNl < 0 && from + len >= size) { offsets.set(path, { at: from, ino }); return { idle: true as const } }
        const span = lastNl < 0 ? len : lastNl + 1
        const parts: { end: number; text: string }[] = []
        for (let cursor = 0; cursor < span;) {
          const nl = buf.indexOf(0x0a, cursor)
          if (nl < 0 || nl >= span) { parts.push({ end: span, text: buf.subarray(cursor, span).toString("utf8") }); break }
          parts.push({ end: nl + 1, text: buf.subarray(cursor, nl).toString("utf8") })
          cursor = nl + 1
        }
        const show = opts.show?.()
        const output = !opts.readOnly() && (show ? show.includes("output") : true)
        const gate = { readOnly: opts.readOnly(), show: show ?? ["output"] }
        const eventAt = (n: number): LogSseEvent => {
          const text = parts.slice(0, n).map((part) => part.text).join("\n")
          return { session, from, next: from + parts[n - 1]!.end, lines: presentLines(boardDir, parseLogLines(text, opts.roots, output), gate), gen }
        }
        let lo = 1, hi = parts.length, best = 0
        while (lo <= hi) {
          const mid = (lo + hi) >> 1
          const bytes = Buffer.byteLength(JSON.stringify(eventAt(mid)))
          if (bytes <= PAGE_BYTES) { best = mid; lo = mid + 1 } else hi = mid - 1
        }
        const step = best > 0 ? parts[best - 1]!.end : parts[0]?.end ?? span
        const next = from + step
        offsets.set(path, { at: next, ino })
        return { idle: false as const, more: next < size, event: best > 0 ? eventAt(best) : undefined }
      })
      if (!read) { offsets.delete(path); return }
      if (read.idle || !read.event?.lines.length) { if (!read.idle && read.more) continue; return }
      emit(opts.readOnly() ? stripReadOnlyEvent(read.event, opts.show?.() ?? []) : read.event)
      if (!read.more) return
    }
  }
  const flush = () => {
    timer = undefined
    const names = pending.size ? [...pending] : []
    pending.clear()
    if (!names.length) {
      try { for (const name of readdirSync(dir)) take(name) } catch { /* missing */ }
      return
    }
    for (const name of names) take(name)
  }
  const kick = (file?: string | null) => {
    if (file) pending.add(String(file))
    if (timer) return
    timer = setTimeout(flush, 100)
    timer.unref?.()
  }
  const armPoll = () => {
    if (poll) return
    poll = setInterval(() => { try { for (const name of readdirSync(dir)) if (name.endsWith(".ndjson")) pending.add(name) } catch { /* missing */ } kick() }, 1000)
    poll.unref?.()
  }
  try {
    watcher = watch(dir, (_, file) => kick(file))
    watcher.on("error", () => { try { watcher?.close() } catch { /* already closed */ } watcher = undefined; armPoll() })
    watcher.unref()
  } catch { armPoll() }
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".ndjson")) continue
      const path = join(dir, name)
      const mark = committed(path)
      if (mark) offsets.set(path, mark)
    }
  } catch { /* missing */ }
  return {
    close() {
      if (timer) clearTimeout(timer)
      if (poll) clearInterval(poll)
      watcher?.close()
    },
  }
}

