import { timingSafeEqual, randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { basename, dirname, join, resolve, sep } from "node:path"
import { readAgentModels } from "../agent-models.ts"
import { loadConfig } from "../config.ts"
import { EventLog } from "../events.ts"
import { readLock } from "../lock.ts"
import { cancelInboxItem, deposit, inboxOverlay, inboxSignature, pendingHash, waitingItems } from "../inbox.ts"
import { pluginDrift } from "../install.ts"
import { Board, BoardError, stepLabel } from "../store.ts"
import { boardStats, verifierRoles } from "../stats.ts"
import { runnerAvailability } from "../runner.ts"
import { sandboxUsable } from "../sandbox.ts"
import { projectionFacts } from "../status.ts"
import { viewsFromBoard } from "../views.ts"
import { pageAssets } from "./generated.ts"
import { openUrl } from "./open.ts"

const GENESIS = "0".repeat(64)
const SNAPSHOT_VIEWS = ["needs", "board", "agents", "failures", "roadmap", "release", "activity", "stats", "domains"] as const
const VIEW_NAMES = [...SNAPSHOT_VIEWS, "records"] as const
export const PING_MS = 20_000
export const MAX_STREAMS = 20
const URL_MAX = 2048
const IDLE_MS = 30_000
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
  write: boolean
  url: string
  close: () => Promise<void>
}

export type WebOptions = {
  root: string
  host?: string
  port?: number
  allowLan?: boolean
  tokenFile?: string
  write?: boolean
  pingMs?: number
  warn?: (line: string) => void
  version?: string
  plugin?: Buffer
  open?: boolean
  opener?: (url: string) => void | Promise<void>
}

export const ACTION_MAX = 8192
const ACTION_WINDOW_MS = 60_000
const ACTION_LIMIT = 30

type Seen = { phase: string; step: string; pendingHash: string }
export type WebAction = { action: string; args: Record<string, unknown>; seen?: Seen }

function flatten(value: string): string {
  return value.replace(/\p{Cc}+/gu, " ").trim()
}

function bodyText(value: string): string | null {
  const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(normalized)) return null
  return normalized
}

export function actionFrom(body: unknown): WebAction | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "invalid" }
  const raw = body as Record<string, unknown>
  if (typeof raw.action !== "string") return { error: "invalid" }
  const text = (key: string): string | undefined | null => {
    if (raw[key] === undefined) return undefined
    if (typeof raw[key] !== "string") return null
    return flatten(raw[key] as string)
  }
  const plain = (key: string): string | undefined | null => {
    if (raw[key] === undefined) return undefined
    if (typeof raw[key] !== "string") return null
    const value = (raw[key] as string).trim()
    if (/\p{Cc}/u.test(value)) return null
    return value
  }
  const seenOf = (): Seen | undefined | null => {
    if (raw.seen === undefined) return undefined
    if (!raw.seen || typeof raw.seen !== "object" || Array.isArray(raw.seen)) return null
    const row = raw.seen as Record<string, unknown>
    if (typeof row.phase !== "string" || typeof row.step !== "string" || typeof row.pendingHash !== "string") return null
    return { phase: row.phase, step: row.step, pendingHash: row.pendingHash }
  }
  const action = raw.action
  if (action === "approve" || action === "reject" || action === "requeue") {
    const id = plain("id")
    if (!id) return { error: "invalid" }
    const note = text("note")
    if (note === null) return { error: "invalid" }
    const seen = seenOf()
    if (seen === null) return { error: "invalid" }
    if ((action === "approve" || action === "reject") && !seen) return { error: "invalid" }
    if (action === "reject" && !note) return { error: "note_required" }
    if (note && note.length > Board.NOTE_MAX) return { error: "too_large" }
    const args: Record<string, unknown> = { id }
    if (note) args.note = note
    return { action, args, ...(seen ? { seen } : {}) }
  }
  if (action === "file") {
    const kind = raw.kind
    const title = plain("title")
    let filedBody: string | undefined | null
    if (raw.body === undefined) filedBody = undefined
    else if (typeof raw.body !== "string") filedBody = null
    else filedBody = bodyText(raw.body)
    if (kind !== "spec_row" && kind !== "task") return { error: "invalid" }
    if (title === null || !title || filedBody === null) return { error: "invalid" }
    const args: Record<string, unknown> = { kind, title }
    if (filedBody) args.body = filedBody
    return { action, args }
  }
  if (action === "start") {
    const role = plain("role")
    const id = plain("id")
    if (!role || id === null) return { error: "invalid" }
    const args: Record<string, unknown> = { role }
    if (id) args.id = id
    return { action, args }
  }
  if (action === "runner_stop") return { action, args: {} }
  if (action === "runner_resume") {
    const role = plain("role")
    if (role === null) return { error: "invalid" }
    const args: Record<string, unknown> = {}
    if (role) args.role = role
    return { action, args }
  }
  return { error: "unknown_action" }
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

function canonical(path: string): string {
  const abs = resolve(path)
  let end = abs.length
  const missing: string[] = []
  while (end > 1 && !existsSync(abs.slice(0, end))) {
    const slash = abs.lastIndexOf(sep, end - 1)
    if (slash <= 0) break
    missing.push(abs.slice(slash + 1, end))
    end = slash
  }
  let base = abs.slice(0, end)
  try { base = realpathSync(base) } catch { /* keep the path we have */ }
  return [base, ...missing.reverse()].join(sep)
}

const TOKEN_RE = /^[A-Za-z0-9_-]{22,128}$/

function freshToken(): string {
  return randomBytes(16).toString("base64url")
}

function loadToken(root: string, tokenFile: string | undefined): string {
  if (!tokenFile) return freshToken()
  const abs = canonical(resolve(root, tokenFile))
  const board = canonical(resolve(root, ".board"))
  if (abs === board || abs.startsWith(board + sep)) throw new Error("Refusing a token file inside .board/.")
  if (existsSync(abs)) {
    const mode = statSync(abs).mode & 0o777
    if (mode & 0o077) throw new Error("Refusing a token file that other users can read.")
    const value = readFileSync(abs, "utf8").trim()
    if (!TOKEN_RE.test(value)) throw new Error("Refusing a token file with an invalid token.")
    return value
  }
  const token = freshToken()
  try {
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, token + "\n", { mode: 0o600, flag: "wx" })
    chmodSync(abs, 0o600)
  } catch {
    throw new Error("Cannot write the token file.")
  }
  return token
}

type Snap = {
  version: 1
  seq: number
  hash: string
  generated_at: string
  journal: "live" | "stopped"
  write: boolean
  project: string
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
  if (options.write && !loopback(host)) throw new Error("Pass --read-only to serve a non-loopback host; write mode is loopback only.")
  if (!loopback(host) && !options.allowLan) throw new Error(`Refusing to listen on ${host} without --allow-lan.`)
  if (!loopback(host) && options.allowLan) options.warn?.("warning: HTTP is cleartext. Use a tunnel (SSH or Tailscale) for a phone.")
  const boardDir = join(root, ".board")
  const logDir = join(boardDir, "log")
  const logPath = join(logDir, "events.ndjson")
  const config = loadConfig(boardDir)
  const token = loadToken(root, options.tokenFile)
  const write = Boolean(options.write)
  const accepted: number[] = []
  const pingMs = options.pingMs ?? PING_MS
  let streams = 0
  let previous = ""
  let lastSeq = 0
  let lastJournal: "live" | "stopped" = "stopped"
  let seenSeq = -1
  let seenHash = ""
  const clients = new Set<ServerResponse>()

  const snapshot = (filters?: { view?: string; kind?: string; tag?: string; role?: string; id?: string; since?: string; n?: number; status?: string }): Snap | { missing: true } | { broken: true } => {
    const checked = EventLog.verify(logPath)
    if (!checked.ok) return { broken: true }
    const board = Board.openReadOnly(logPath, config)
    try {
      const opts = {
        now: new Date(),
        models: readAgentModels(root, Object.keys(board.config.roles)),
        stopFile: existsSync(join(boardDir, "runner.stop")),
        kind: filters?.kind,
        tag: filters?.tag,
        role: filters?.role,
        id: filters?.id,
        n: filters?.n,
        status: filters?.status,
      }
      const seq = board.events.at(-1)?.seq ?? 0
      const hash = board.events.at(-1)?.hash ?? GENESIS
      const journal = readLock(logDir) ? "live" as const : "stopped" as const
      const facts = projectionFacts(board)
      if (opts.stopFile) facts.runner = { state: "off", why: "stop file" }
      else if (journal === "stopped") {
        const sandbox = process.env.OPENBOARD_UNSAFE_NO_SANDBOX === "1" ? "off" : sandboxUsable() ? "on" : "unavailable"
        const gate = runnerAvailability(board.config.runner, process.env, sandbox, false)
        facts.runner = gate.refused ? { state: "refused", why: gate.why } : { state: gate.runner, why: gate.why }
      }
      const runner = { state: facts.runner.state, why: facts.runner.why }
      if (filters?.view === "record") {
        try {
          const part = viewsFromBoard(board, { ...opts, view: "record" })
          return { version: 1, seq, hash, generated_at: new Date().toISOString(), journal, write, project: basename(root), runner, views: { record: part.record } }
        } catch (e) {
          if (e instanceof BoardError && e.code === "not_found") return { missing: true }
          throw e
        }
      }
      const views: Record<string, unknown> = {}
      const names = filters?.view ? [filters.view] : [...SNAPSHOT_VIEWS]
      for (const name of names) {
        if (!VIEW_NAMES.includes(name as (typeof VIEW_NAMES)[number])) return { missing: true }
        if (name === "stats") {
          const raw = filters?.since
          const since = raw === "7d" || raw === "30d"
            ? new Date(Date.now() - (raw === "30d" ? 30 : 7) * 864e5).toISOString()
            : raw && Number.isFinite(Date.parse(raw)) ? raw : undefined
          const stats = boardStats(board.events, { since, verifiers: verifierRoles(board.config.roles) })
          views.stats = { ...stats, tasks: stats.tasks.slice(-50) }
          continue
        }
        const part = viewsFromBoard(board, { ...opts, view: name })
        views[name] = part[name]
      }
      return { version: 1, seq, hash, generated_at: new Date().toISOString(), journal, write, project: basename(root), runner, views }
    } finally { board.close() }
  }

  const writeEvent = (res: ServerResponse, event: string, data: unknown, id?: number) => {
    let payload = JSON.stringify(data)
    if (event === "error" && Buffer.byteLength(payload) > 200) payload = JSON.stringify({ error: "error" })
    const head = id === undefined ? "" : `id: ${id}\n`
    res.write(`${head}event: ${event}\ndata: ${payload}\n\n`)
  }

  const publish = () => {
    let snap: ReturnType<typeof snapshot>
    try { snap = snapshot() } catch { snap = { broken: true } }
    if ("broken" in snap) {
      for (const res of clients) writeEvent(res, "error", { error: "journal" })
      return
    }
    const encoded = JSON.stringify(snap.views)
    const seq = snap.seq
    const hash = snap.hash
    if (seenSeq === seq && seenHash !== hash) {
      seenSeq = seq
      seenHash = hash
      previous = encoded
      lastSeq = seq
      lastJournal = snap.journal
      for (const res of clients) {
        try { writeEvent(res, "reset", { seq }) } catch { clients.delete(res) }
      }
      return
    }
    if (seq === lastSeq && snap.journal === lastJournal) { previous = encoded; return }
    const journalOnly = seq === lastSeq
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
    let touched: string[] = [...SNAPSHOT_VIEWS]
    if (previous) {
      const before = JSON.parse(previous) as Record<string, unknown>
      touched = SNAPSHOT_VIEWS.filter((name) => JSON.stringify(before[name]) !== JSON.stringify(snap.views[name]))
    }
    previous = encoded
    lastSeq = seq
    lastJournal = snap.journal
    seenSeq = seq
    seenHash = hash
    if (!clients.size) return
    const payload = journalOnly ? { seq, ids: [] as string[], views: [] as string[], journal: snap.journal } : { seq, ids, views: touched, journal: snap.journal }
    for (const res of clients) {
      try { writeEvent(res, "changed", payload, seq) } catch { clients.delete(res) }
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
  let inboxWatcher: FSWatcher | undefined
  let inboxPoll: ReturnType<typeof setInterval> | undefined
  let inboxDebounce: ReturnType<typeof setTimeout> | undefined
  const INBOX_POLL_MS = 2000
  const publishInbox = () => {
    const payload = inboxPayload()
    for (const res of clients) {
      try { writeEvent(res, "inbox", payload) } catch { clients.delete(res) }
    }
  }
  const scheduleInbox = () => {
    if (inboxDebounce) return
    inboxDebounce = setTimeout(() => { inboxDebounce = undefined; publishInbox() }, DEBOUNCE_MS)
  }

  const allowedHost = (value: string | undefined, bound: number): boolean => {
    if (!value) return false
    const names = new Set([`127.0.0.1:${bound}`, `localhost:${bound}`, `${host}:${bound}`])
    return names.has(value)
  }

  const json = (res: ServerResponse, status: number, body: unknown) => send(res, status, JSON.stringify(body), "application/json; charset=utf-8")

  const readLimited = (req: IncomingMessage, limit: number) => new Promise<Buffer | null>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const finish = (value: Buffer | null) => {
      if (done) return
      done = true
      resolve(value)
    }
    req.on("data", (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) {
        req.destroy()
        finish(null)
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => finish(Buffer.concat(chunks)))
    req.on("error", (error) => { if (!done) reject(error) })
  })

  const handleAction = async (req: IncomingMessage, res: ServerResponse) => {
    const fail = (status: number) => empty(res, status)
    const header = req.headers.authorization ?? ""
    if (!same(header, `Bearer ${token}`)) return fail(401)
    const origin = req.headers.origin
    if (typeof origin !== "string" || origin !== `http://${req.headers.host}`) return fail(403)
    const site = req.headers["sec-fetch-site"]
    if (site !== undefined && site !== "same-origin") return fail(403)
    const type = String(req.headers["content-type"] ?? "")
    if (!/^application\/json(?:\s*;\s*charset=\S+)?$/i.test(type)) return fail(415)
    const chunked = String(req.headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")
    if (chunked) return fail(413)
    const length = req.headers["content-length"]
    if (length !== undefined) {
      const bytes = Number(length)
      if (!Number.isFinite(bytes) || bytes < 0 || bytes > ACTION_MAX) return fail(413)
    }
    const raw = await readLimited(req, ACTION_MAX)
    if (raw === null) return fail(413)
    const now = Date.now()
    while (accepted.length && now - accepted[0]! >= ACTION_WINDOW_MS) accepted.shift()
    if (accepted.length >= ACTION_LIMIT) return fail(429)
    accepted.push(now)
    let parsed: unknown
    try { parsed = JSON.parse(raw.toString("utf8")) } catch { return json(res, 400, { error: "invalid" }) }
    const action = actionFrom(parsed)
    if ("error" in action) return json(res, 400, { error: action.error })
    if (action.action === "approve" || action.action === "reject") {
      const id = String(action.args.id)
      const board = Board.openReadOnly(logPath, config)
      try {
        let record
        try { record = board.get(id) } catch (error) {
          if (error instanceof BoardError && error.code === "not_found") return json(res, 404, { error: "not_found" })
          throw error
        }
        const step = stepLabel(record.flow[record.run.pos]) ?? ""
        const seen = action.seen
        if (record.run.phase !== "awaiting_approval" || !record.run.pending || !seen || seen.phase !== record.run.phase || seen.step !== step || seen.pendingHash !== pendingHash(record))
          return json(res, 409, { error: "stale_approval" })
      } finally { board.close() }
    }
    if (action.action === "approve" || action.action === "reject" || action.action === "requeue") {
      const targetId = typeof action.args.id === "string" ? action.args.id : undefined
      const wantHash = action.seen?.pendingHash
      for (const waiting of waitingItems(boardDir)) {
        const otherId = typeof waiting.item.args.id === "string" ? waiting.item.args.id : undefined
        if (targetId !== undefined && otherId === targetId && waiting.item.action !== action.action)
          return json(res, 409, { error: "already_queued", action: waiting.item.action, requestId: waiting.item.id })
        if (waiting.item.via !== "web") continue
        if (waiting.item.action !== action.action) continue
        if (otherId !== targetId) continue
        const haveHash = waiting.item.seen?.pendingHash
        if (haveHash !== wantHash) continue
        return json(res, 200, { duplicate: true, requestId: waiting.item.id })
      }
    }
    const queued = deposit(boardDir, action.action, action.args, action.seen, new Date(), "web")
    return json(res, 202, { queued: queued.name, requestId: queued.item.id })
  }

  const writeChecks = (req: IncomingMessage, res: ServerResponse): boolean => {
    const header = req.headers.authorization ?? ""
    if (!same(header, `Bearer ${token}`)) { empty(res, 401); return false }
    const origin = req.headers.origin
    if (typeof origin !== "string" || origin !== `http://${req.headers.host}`) { empty(res, 403); return false }
    const site = req.headers["sec-fetch-site"]
    if (site !== undefined && site !== "same-origin") { empty(res, 403); return false }
    const now = Date.now()
    while (accepted.length && now - accepted[0]! >= ACTION_WINDOW_MS) accepted.shift()
    if (accepted.length >= ACTION_LIMIT) { empty(res, 429); return false }
    accepted.push(now)
    return true
  }

  const handleCancel = (req: IncomingMessage, res: ServerResponse, requestId: string) => {
    if (!writeChecks(req, res)) return
    const result = cancelInboxItem(boardDir, requestId)
    if (result === "bad_id") return json(res, 400, { error: "invalid" })
    if (result === "not_found") return json(res, 404, { error: "not_found" })
    if (result === "not_cancellable") return json(res, 409, { error: "not_cancellable" })
    return json(res, 200, { cancelled: true })
  }

  const inboxPayload = () => {
    const overlay = inboxOverlay(boardDir, new Date())
    const drift = options.version !== undefined && options.plugin
      ? pluginDrift(root, { version: options.version, plugin: options.plugin })
      : undefined
    return {
      ...overlay,
      ...(drift ? { drift: { installed: drift.installed, current: drift.current } } : {}),
    }
  }

  const server = createServer((req, res) => {
    const fail = (status: number, extra?: Record<string, string>) => empty(res, status, extra)
    try {
      const bound = server.address()
      const boundPort = typeof bound === "object" && bound ? bound.port : port
      if (!allowedHost(req.headers.host, boundPort)) return fail(403)
      const method = req.method ?? "GET"
      const url = req.url ?? ""
      const q = url.indexOf("?")
      const path = q === -1 ? url : url.slice(0, q)
      const search = new URLSearchParams(q === -1 ? "" : url.slice(q + 1))
      if (url.length > URL_MAX) return fail(414)
      if (search.has("token") || search.has("t") || /(?:^|[?&])(?:token|t)=/.test(url)) return fail(401)
      if (write && method === "POST" && path === "/api/action") {
        void handleAction(req, res).catch(() => { if (!res.headersSent) empty(res, 500) })
        return
      }
      const cancel = write ? /^\/api\/inbox\/([^/]+)$/.exec(path) : null
      if (write && method === "DELETE" && cancel) {
        handleCancel(req, res, cancel[1]!)
        return
      }
      if (method !== "GET" && method !== "HEAD") return fail(405, { Allow: "GET, HEAD" })
      let decoded = path
      try { decoded = decodeURIComponent(path) } catch { return fail(404) }
      if (path.toLowerCase().includes("%2e%2e") || decoded.includes("..") || decoded.includes("\\")) return fail(404)
      const length = req.headers["content-length"]
      const bytes = length === undefined ? 0 : Number(length)
      const chunked = String(req.headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")
      if (chunked || (Number.isFinite(bytes) && bytes > 0)) return fail(413)
      if (Object.hasOwn(pageAssets, path)) {
        const asset = pageAssets[path]!
        return send(res, 200, asset.body, asset.type)
      }
      if (path === "/favicon.ico") return empty(res, 204)
      const header = req.headers.authorization ?? ""
      if (!same(header, `Bearer ${token}`)) return fail(401)
      if (path === "/api/inbox") {
        return send(res, 200, JSON.stringify(inboxPayload()), "application/json; charset=utf-8")
      }
      if (path === "/api/snapshot") {
        const snap = snapshot({ since: search.get("since") ?? undefined })
        if ("broken" in snap) return send(res, 200, JSON.stringify({ version: 1, error: "journal" }), "application/json; charset=utf-8")
        return send(res, 200, JSON.stringify(snap), "application/json; charset=utf-8")
      }
      const view = /^\/api\/view\/([A-Za-z0-9_-]+)$/.exec(decoded)
      if (view) {
        const nRaw = search.get("n")
        const nNum = nRaw === null || nRaw === "" ? undefined : Number(nRaw)
        const n = nNum !== undefined && Number.isFinite(nNum) ? nNum : undefined
        const snap = snapshot({ view: view[1], kind: search.get("kind") ?? undefined, tag: search.get("tag") ?? undefined, role: search.get("role") ?? undefined, since: search.get("since") ?? undefined, n, status: search.get("status") ?? undefined })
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
        if (method === "HEAD") {
          res.writeHead(200, { ...SECURITY, "Content-Type": "text/event-stream; charset=utf-8", "Connection": "keep-alive", "Content-Length": "0" })
          res.end()
          return
        }
        if (streams >= MAX_STREAMS) return fail(429)
        streams++
        clients.add(res)
        req.socket?.setTimeout(IDLE_MS)
        res.writeHead(200, { ...SECURITY, "Content-Type": "text/event-stream; charset=utf-8", "Connection": "keep-alive" })
        const done = () => { streams = Math.max(0, streams - 1); clients.delete(res) }
        req.on("close", done)
        const current = snapshot()
        if ("broken" in current) { writeEvent(res, "error", { error: "journal" }); return }
        const last = req.headers["last-event-id"]
        const after = search.get("after")
        const differs = (value: string | undefined) => {
          if (value === undefined || value === "") return false
          const n = Number(value)
          return !Number.isInteger(n) || n !== current.seq
        }
        const asked = (typeof last === "string" && last !== "") || (after !== null && after !== "")
        const lastId = typeof last === "string" ? last : undefined
        const sameSeq = lastId !== undefined && lastId !== "" && Number(lastId) === current.seq && seenSeq === current.seq && seenHash !== current.hash
        if (Array.isArray(last) || sameSeq || (asked && (differs(lastId) || differs(after ?? undefined)))) writeEvent(res, "reset", { seq: current.seq })
        else writeEvent(res, "hello", { seq: current.seq })
        return
      }
      return send(res, 404, JSON.stringify({ error: "not_found" }), "application/json; charset=utf-8")
    } catch {
      if (!res.headersSent) empty(res, 500)
    }
  })
  server.requestTimeout = IDLE_MS
  server.timeout = IDLE_MS
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject)
    server.listen(port, host, () => resolveListen())
  })
  const boot = snapshot()
  if (!("broken" in boot) && !("missing" in boot)) {
    lastSeq = boot.seq
    lastJournal = boot.journal
    previous = JSON.stringify(boot.views)
    seenSeq = boot.seq
    seenHash = boot.hash
  }
  try { watcher = watch(logDir, () => schedule()); watcher.unref() } catch { /* poll covers a missing watch */ }
  const stamp = (): string => {
    let names: string[] = []
    try { names = readdirSync(logDir) } catch { names = [] }
    const bits = names.map((name) => {
      try {
        const st = statSync(join(logDir, name))
        return `${name}:${st.size}:${st.mtimeMs}:${st.ino}`
      } catch { return `${name}:gone` }
    })
    return bits.sort().join("|")
  }
  const pollState = { key: stamp() }
  poll = setInterval(() => {
    try {
      const key = stamp()
      if (key !== pollState.key) { pollState.key = key; schedule() }
    } catch { /* next poll */ }
  }, POLL_MS)
  poll.unref()
  mkdirSync(join(boardDir, "inbox"), { recursive: true })
  const inboxState = { key: inboxSignature(boardDir) }
  const onInboxChange = () => {
    try {
      const key = inboxSignature(boardDir)
      if (key === inboxState.key) return
      inboxState.key = key
      scheduleInbox()
    } catch { /* next tick */ }
  }
  try { inboxWatcher = watch(join(boardDir, "inbox"), { recursive: true }, () => onInboxChange()); inboxWatcher.unref() } catch {
    try { inboxWatcher = watch(join(boardDir, "inbox"), () => onInboxChange()); inboxWatcher.unref() } catch { /* poll covers it */ }
  }
  inboxPoll = setInterval(onInboxChange, INBOX_POLL_MS)
  inboxPoll.unref()
  beat = setInterval(() => {
    for (const res of clients) {
      res.write(`: ping\n\n`)
      res.socket?.setTimeout(IDLE_MS)
    }
  }, pingMs)
  beat.unref()
  const bound = server.address()
  const actual = typeof bound === "object" && bound ? bound.port : port
  const shownHost = loopback(host) ? "127.0.0.1" : host
  const url = `http://${shownHost}:${actual}/#t=${token}`
  if (options.open) await openUrl(url, { opener: options.opener, warn: options.warn })
  return {
    port: actual,
    token,
    write,
    url,
    async close() {
      if (poll) clearInterval(poll)
      if (inboxPoll) clearInterval(inboxPoll)
      if (beat) clearInterval(beat)
      if (debounce) clearTimeout(debounce)
      if (inboxDebounce) clearTimeout(inboxDebounce)
      watcher?.close()
      inboxWatcher?.close()
      for (const res of clients) res.end()
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
    },
  }
}
