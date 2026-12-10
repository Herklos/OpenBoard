import { timingSafeEqual, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, statSync, watch, writeFileSync, chmodSync, type FSWatcher } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { dirname, join, resolve, sep } from "node:path"
import { parse } from "yaml"
import { loadConfig } from "../config.ts"
import { EventLog } from "../events.ts"
import { readLock } from "../lock.ts"
import { Board, BoardError } from "../store.ts"
import { viewsFromBoard } from "../views.ts"
import { pageAssets } from "./generated.ts"

const GENESIS = "0".repeat(64)
const VIEW_NAMES = ["needs", "board", "agents", "failures", "roadmap", "release", "activity"] as const
export const PING_MS = 20_000
export const MAX_STREAMS = 20
const URL_MAX = 2048
const IDLE_MS = 120_000
const DEBOUNCE_MS = 200
const POLL_MS = 1000

const SECURITY = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
}

export type WebHandle = {
  port: number
  token: string
  url: string
  close: () => Promise<void>
}

export type WebOptions = {
  root: string
  host?: string
  port?: number
  allowLan?: boolean
  tokenFile?: string
  pingMs?: number
  warn?: (line: string) => void
}

function loopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1"
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  const probe = left.length === right.length ? left : right
  return timingSafeEqual(probe, right) && left.length === right.length
}

function readModels(root: string, roles: string[]): Record<string, string | undefined> {
  const models: Record<string, string | undefined> = {}
  for (const role of roles) {
    const file = join(root, ".opencode/agents", `${role}.md`)
    if (!existsSync(file)) { models[role] = undefined; continue }
    try {
      const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(file, "utf8"))
      const model = front ? parse(front[1]).model : undefined
      models[role] = typeof model === "string" && model.includes("/") ? model : undefined
    } catch { models[role] = undefined }
  }
  return models
}

function loadToken(root: string, tokenFile: string | undefined): string {
  if (!tokenFile) return randomBytes(32).toString("hex")
  const abs = resolve(root, tokenFile)
  const board = resolve(root, ".board")
  if (abs === board || abs.startsWith(board + sep)) throw new Error("Refusing a token file inside .board/.")
  if (existsSync(abs)) {
    const mode = statSync(abs).mode & 0o777
    if (mode & 0o077) throw new Error("Refusing a token file that other users can read.")
    return readFileSync(abs, "utf8").trim()
  }
  const token = randomBytes(32).toString("hex")
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, token + "\n", { mode: 0o600, flag: "wx" })
  chmodSync(abs, 0o600)
  return token
}

type Snap = {
  version: 1
  seq: number
  hash: string
  generated_at: string
  journal: "live" | "stopped"
  views: Record<string, unknown>
  error?: string
}

function send(res: ServerResponse, status: number, body: string, type: string, extra: Record<string, string> = {}): void {
  const bytes = Buffer.byteLength(body)
  res.writeHead(status, { ...SECURITY, "Content-Type": type, "Content-Length": String(bytes), ...extra })
  if (res.req.method === "HEAD") res.end()
  else res.end(body)
}

function empty(res: ServerResponse, status: number, extra: Record<string, string> = {}): void {
  send(res, status, "", "text/plain; charset=utf-8", extra)
}

export async function startWeb(options: WebOptions): Promise<WebHandle> {
  const root = options.root
  const host = options.host ?? "127.0.0.1"
  const port = options.port ?? 0
  if (!loopback(host) && !options.allowLan) throw new Error(`Refusing to listen on ${host} without --allow-lan.`)
  if (!loopback(host) && options.allowLan) options.warn?.("warning: HTTP is cleartext. Use a tunnel (SSH or Tailscale) for a phone.")
  const boardDir = join(root, ".board")
  const logDir = join(boardDir, "log")
  const logPath = join(logDir, "events.ndjson")
  const config = loadConfig(boardDir)
  const token = loadToken(root, options.tokenFile)
  const pingMs = options.pingMs ?? PING_MS
  let streams = 0
  let previous = ""
  let lastSeq = 0
  const clients = new Set<ServerResponse>()

  const snapshot = (filters?: { view?: string; kind?: string; tag?: string; role?: string; id?: string }): Snap | { missing: true } | { broken: true } => {
    const checked = EventLog.verify(logPath)
    if (!checked.ok) return { broken: true }
    const board = Board.openReadOnly(logPath, config)
    try {
      const opts = {
        now: new Date(),
        models: readModels(root, Object.keys(board.config.roles)),
        stopFile: existsSync(join(boardDir, "runner.stop")),
        kind: filters?.kind,
        tag: filters?.tag,
        role: filters?.role,
        id: filters?.id,
      }
      const seq = board.events.at(-1)?.seq ?? 0
      const hash = board.events.at(-1)?.hash ?? GENESIS
      const journal = readLock(logDir) ? "live" as const : "stopped" as const
      if (filters?.view === "record") {
        try {
          const part = viewsFromBoard(board, { ...opts, view: "record" })
          return { version: 1, seq, hash, generated_at: new Date().toISOString(), journal, views: { record: part.record } }
        } catch (e) {
          if (e instanceof BoardError && e.code === "not_found") return { missing: true }
          throw e
        }
      }
      const views: Record<string, unknown> = {}
      const names = filters?.view ? [filters.view] : [...VIEW_NAMES]
      for (const name of names) {
        if (!VIEW_NAMES.includes(name as (typeof VIEW_NAMES)[number])) return { missing: true }
        const part = viewsFromBoard(board, { ...opts, view: name })
        views[name] = part[name]
      }
      return { version: 1, seq, hash, generated_at: new Date().toISOString(), journal, views }
    } finally { board.close() }
  }

  const writeEvent = (res: ServerResponse, event: string, data: unknown, id?: number) => {
    const head = id === undefined ? "" : `id: ${id}\n`
    res.write(`${head}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  const publish = () => {
    let snap: ReturnType<typeof snapshot>
    try { snap = snapshot() } catch { snap = { broken: true } }
    if ("broken" in snap) {
      for (const res of clients) writeEvent(res, "error", { message: "journal" })
      return
    }
    const encoded = JSON.stringify(snap.views)
    const seq = snap.seq
    if (seq === lastSeq) { previous = encoded; return }
    const ids: string[] = []
    try {
      const board = Board.openReadOnly(logPath, config)
      for (const event of board.events) {
        if (event.seq <= lastSeq) continue
        const id = event.data.id ?? event.data.record
        if (typeof id === "string") ids.push(id)
      }
      board.close()
    } catch { /* chain already checked */ }
    let touched: string[] = [...VIEW_NAMES]
    if (previous) {
      const before = JSON.parse(previous) as Record<string, unknown>
      touched = VIEW_NAMES.filter((name) => JSON.stringify(before[name]) !== JSON.stringify(snap.views[name]))
    }
    previous = encoded
    lastSeq = seq
    if (!clients.size) return
    for (const res of clients) {
      try { writeEvent(res, "changed", { seq, ids, views: touched }, seq) } catch { clients.delete(res) }
    }
  }

  let debounce: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    if (debounce) return
    debounce = setTimeout(() => { debounce = undefined; publish() }, DEBOUNCE_MS)
  }
  let watcher: FSWatcher | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let beat: ReturnType<typeof setInterval> | undefined

  const allowedHost = (value: string | undefined, bound: number): boolean => {
    if (!value) return false
    const names = new Set([`127.0.0.1:${bound}`, `localhost:${bound}`, `${host}:${bound}`])
    return names.has(value)
  }

  const server = createServer((req, res) => {
    const fail = (status: number, extra?: Record<string, string>) => empty(res, status, extra)
    try {
      const url = req.url ?? ""
      if (url.length > URL_MAX) return fail(414)
      const method = req.method ?? "GET"
      if (method !== "GET" && method !== "HEAD") return fail(405, { Allow: "GET, HEAD" })
      const bound = server.address()
      const boundPort = typeof bound === "object" && bound ? bound.port : port
      if (!allowedHost(req.headers.host, boundPort)) return fail(403)
      const q = url.indexOf("?")
      const path = q === -1 ? url : url.slice(0, q)
      const search = new URLSearchParams(q === -1 ? "" : url.slice(q + 1))
      if (search.has("token") || /(?:^|[?&])token=/.test(url)) return fail(401)
      const header = req.headers.authorization ?? ""
      if (!same(header, `Bearer ${token}`)) return fail(401)
      const length = req.headers["content-length"]
      if ((length !== undefined && length !== "0") || req.headers["transfer-encoding"]) return fail(400)
      let decoded = path
      try { decoded = decodeURIComponent(path) } catch { return fail(404) }
      if (path.toLowerCase().includes("%2e%2e") || decoded.includes("..") || decoded.includes("\\")) return fail(404)
      if (method === "GET" && pageAssets[path]) {
        const asset = pageAssets[path]!
        return send(res, 200, asset.body, asset.type)
      }
      if (method === "HEAD" && pageAssets[path]) return send(res, 200, "", pageAssets[path]!.type)
      if (path === "/api/snapshot") {
        const snap = snapshot()
        if ("broken" in snap) return send(res, 200, JSON.stringify({ version: 1, error: "journal" }), "application/json; charset=utf-8")
        return send(res, 200, JSON.stringify(snap), "application/json; charset=utf-8")
      }
      const view = /^\/api\/view\/([A-Za-z0-9_-]+)$/.exec(decoded)
      if (view) {
        const snap = snapshot({ view: view[1], kind: search.get("kind") ?? undefined, tag: search.get("tag") ?? undefined, role: search.get("role") ?? undefined })
        if ("missing" in snap || "broken" in snap) return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
        const name = view[1]!
        return send(res, 200, JSON.stringify(snap.views[name]), "application/json; charset=utf-8")
      }
      const record = /^\/api\/record\/([A-Za-z0-9._-]{1,64})$/.exec(decoded)
      if (record) {
        const snap = snapshot({ view: "record", id: record[1] })
        if ("missing" in snap || "broken" in snap) return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
        return send(res, 200, JSON.stringify(snap.views.record), "application/json; charset=utf-8")
      }
      if (path === "/api/stream") {
        if (streams >= MAX_STREAMS) return fail(429)
        streams++
        clients.add(res)
        res.writeHead(200, { ...SECURITY, "Content-Type": "text/event-stream; charset=utf-8", "Connection": "keep-alive" })
        const done = () => { streams = Math.max(0, streams - 1); clients.delete(res) }
        req.on("close", done)
        const current = snapshot()
        if ("broken" in current) { writeEvent(res, "error", { message: "journal" }); return }
        const cursor = req.headers["last-event-id"] ?? search.get("after") ?? undefined
        const cursorSeq = cursor === undefined || cursor === "" ? undefined : Number(cursor)
        if (cursorSeq !== undefined && (!Number.isInteger(cursorSeq) || cursorSeq !== current.seq)) writeEvent(res, "reset", { seq: current.seq })
        else writeEvent(res, "hello", { seq: current.seq })
        lastSeq = current.seq
        previous = JSON.stringify(current.views)
        return
      }
      return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
    } catch {
      if (!res.headersSent) empty(res, 500)
    }
  })
  server.requestTimeout = IDLE_MS
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => resolveListen())
  })
  try { watcher = watch(logDir, () => schedule()); watcher.unref() } catch { /* poll covers a missing watch */ }
  const pollState = { size: existsSync(logPath) ? statSync(logPath).size : -1 }
  poll = setInterval(() => {
    try {
      const size = existsSync(logPath) ? statSync(logPath).size : -1
      if (size !== pollState.size) { pollState.size = size; schedule() }
    } catch { /* next poll */ }
  }, POLL_MS)
  poll.unref()
  beat = setInterval(() => {
    for (const res of clients) res.write(`: ping\n\n`)
  }, pingMs)
  beat.unref()
  const bound = server.address()
  const actual = typeof bound === "object" && bound ? bound.port : port
  const shownHost = loopback(host) ? "127.0.0.1" : host
  const url = `http://${shownHost}:${actual}/#token=${token}`
  return {
    port: actual,
    token,
    url,
    async close() {
      if (poll) clearInterval(poll)
      if (beat) clearInterval(beat)
      if (debounce) clearTimeout(debounce)
      watcher?.close()
      for (const res of clients) res.end()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}
