import { closeSync, mkdirSync, openSync, readdirSync, readSync, statSync, watch, type FSWatcher } from "node:fs"
import { join } from "node:path"
import type { ServerResponse } from "node:http"
import { fileGen, gatesOf, maskReadOnly, parseLogLines, readTranscript, sessionAlias, showChildren, type ReadOpts } from "./read.ts"
import type { LogLine, LogSseEvent } from "./types.ts"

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

function committed(path: string): { at: number; ino: number } | undefined {
  try {
    const st = statSync(path)
    if (!st.size) return { at: 0, ino: st.ino }
    const n = Math.min(st.size, 65536)
    const buf = Buffer.alloc(n)
    const fd = openSync(path, "r")
    try { readSync(fd, buf, 0, n, st.size - n) } finally { closeSync(fd) }
    const cut = buf.lastIndexOf(0x0a)
    return { at: cut < 0 ? 0 : st.size - n + cut + 1, ino: st.ino }
  } catch { return }
}

export function watchSessionLogs(boardDir: string, emit: (event: LogSseEvent) => void, opts: { readOnly: () => boolean; roots: Array<string | undefined>; show?: () => readonly string[] }): { close(): void } {
  const dir = join(boardDir, "state", "sessions")
  try { mkdirSync(dir, { recursive: true }) } catch { /* ignore */ }
  const offsets = new Map<string, { at: number; ino: number }>()
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".ndjson")) continue
      const path = join(dir, name)
      const mark = committed(path)
      if (mark) offsets.set(path, mark)
    }
  } catch { /* missing */ }
  let watcher: FSWatcher | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = new Set<string>()
  const take = (name: string) => {
    if (!name.endsWith(".ndjson")) return
    const path = join(dir, name)
    try {
      let size = 0
      let ino = 0
      try {
        const st = statSync(path)
        size = st.size
        ino = st.ino
      } catch (error) {
        if (gone(error)) { offsets.delete(path); return }
        return
      }
      const prev = offsets.get(path)
      const replaced = !!prev && prev.ino !== ino
      const from = !prev || replaced || size < prev.at ? 0 : prev.at
      if (size <= from) { offsets.set(path, { at: from, ino }); return }
      const buf = Buffer.alloc(size - from)
      const fd = openSync(path, "r")
      try { readSync(fd, buf, 0, buf.length, from) } finally { closeSync(fd) }
      const end = buf.lastIndexOf(0x0a)
      if (end < 0) { offsets.set(path, { at: from, ino }); return }
      const next = from + end + 1
      offsets.set(path, { at: next, ino })
      const show = opts.show?.()
      const output = !opts.readOnly() && (show ? show.includes("output") : true)
      const lines = showChildren(boardDir, parseLogLines(buf.subarray(0, end).toString("utf8"), opts.roots, output))
      if (!lines.length) return
      const key = name.slice(0, -".ndjson".length)
      let gen: string | undefined
      try { gen = fileGen(path, statSync(path)) } catch { /* gone */ }
      const event: LogSseEvent = { session: sessionAlias(boardDir, key), from, next, lines, ...(gen ? { gen } : {}) }
      emit(opts.readOnly() ? stripReadOnlyEvent(event, opts.show?.() ?? []) : event)
    } catch (error) {
      if (gone(error)) offsets.delete(path)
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
  try { watcher = watch(dir, (_, file) => kick(file)); watcher.unref() } catch { /* poll is not required */ }
  return {
    close() {
      if (timer) clearTimeout(timer)
      watcher?.close()
    },
  }
}

