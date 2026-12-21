import { createHash, timingSafeEqual } from "node:crypto"
import { chmodSync, lstatSync, unlinkSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { createConnection } from "node:net"
import { basename, join } from "node:path"
import { formatHostToken, parseHostToken } from "./config.ts"
import { isLocalRequest } from "./host.ts"
import { owned } from "./instance.ts"
import { PAIR_RATE_WINDOW_MS, type PairingManager, validateDeviceAccess, validateDeviceName, validateOrigin, validatePlatform } from "./pairing.ts"
import { LockHeld, readPrivateFile, withPrivateStateDir, withStateLock, writePrivateFileAtomic } from "./state.ts"

const PAIR_BODY_MAX = 4096
const NO_STORE = { "Cache-Control": "no-store" }
const MALFORMED_SOURCE_LIMIT = 15
const SOURCE_MAP_MAX = 256
const MAX_UNIX_PATH = 104

export type WebRuntimeRecord = {
  version: 1
  runtime_id: string
  pid: number
  host: string
  port: number
  token: string
  socket?: string
  started_at: string
}

export type PairRouteCtx = {
  root: string
  token: string
  boundPort: number
  boundAddress: string
  listenHost: string
  remoteHosts: readonly string[]
  stateDir?: string
  pairing: PairingManager
  getIdentity: () => { id: string; fingerprint: string }
  json: (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
  empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => void
  unixSocket?: boolean
}

export type PairSocketHandle = {
  socketPath?: string
  close: () => Promise<void>
}

const malformedWindows = new WeakMap<PairingManager, Map<string, number[]>>()

function checkMalformedRate(pairing: PairingManager, source: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
  const map = malformedWindows.get(pairing)
  if (!map) return { ok: true }
  const list = map.get(source)
  if (!list) return { ok: true }
  while (list.length && now - list[0]! >= PAIR_RATE_WINDOW_MS) list.shift()
  if (!list.length) { map.delete(source); return { ok: true } }
  if (list.length >= MALFORMED_SOURCE_LIMIT) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (now - list[0]!)) / 1000)) }
  }
  return { ok: true }
}

function recordMalformed(pairing: PairingManager, source: string, now = Date.now()): void {
  let map = malformedWindows.get(pairing)
  if (!map) { map = new Map(); malformedWindows.set(pairing, map) }
  if (map.size >= SOURCE_MAP_MAX && !map.has(source)) {
    for (const [k, list] of map) {
      while (list.length && now - list[0]! >= PAIR_RATE_WINDOW_MS) list.shift()
      if (!list.length) map.delete(k)
    }
    if (map.size >= SOURCE_MAP_MAX) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
  }
  const list = map.get(source) ?? []
  while (list.length && now - list[0]! >= PAIR_RATE_WINDOW_MS) list.shift()
  list.push(now)
  map.set(source, list)
}

function sameToken(a: string, b: string): boolean {
  const ah = createHash("sha256").update(a, "utf8").digest()
  const bh = createHash("sha256").update(b, "utf8").digest()
  return timingSafeEqual(ah, bh)
}

function probeUnixSocket(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection(socketPath)
    const done = (alive: boolean) => { sock.removeAllListeners(); sock.destroy(); resolve(alive) }
    sock.setTimeout(200, () => done(false))
    sock.once("connect", () => done(true))
    sock.once("error", () => done(false))
  })
}

export async function startPairSocket(
  ctxFactory: () => PairRouteCtx,
  opts: { root: string; stateDir?: string; runtimeId: string },
): Promise<PairSocketHandle> {
  let socketPath: string | undefined
  try {
    withPrivateStateDir(opts.root, { stateDir: opts.stateDir }, (ctx) => {
      const candidate = join(ctx.dir, `${opts.runtimeId.slice(0, 12)}.sock`)
      if (Buffer.byteLength(candidate) <= MAX_UNIX_PATH) socketPath = candidate
    })
  } catch { return { close: async () => {} } }
  if (!socketPath) return { close: async () => {} }

  const server: Server = createServer((req, res) => {
    const method = req.method ?? "GET"
    const url = req.url ?? ""
    const q = url.indexOf("?")
    const path = q === -1 ? url : url.slice(0, q)
    const ctx = { ...ctxFactory(), unixSocket: true }
    if (method === "POST" && path === "/api/pair/start") {
      void handleStart(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
      return
    }
    if (method === "POST" && path === "/api/pair/cancel") {
      void handleCancel(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
      return
    }
    ctx.empty(res, 404, NO_STORE)
  })
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen)
      server.listen(socketPath!, () => resolveListen())
    })
    chmodSync(socketPath, 0o600)
  } catch {
    try { server.close() } catch { /* not open */ }
    try { unlinkSync(socketPath) } catch { /* gone */ }
    return { close: async () => {} }
  }
  const boundPath = socketPath
  return {
    socketPath: boundPath,
    async close() {
      await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections?.() })
      try { unlinkSync(boundPath) } catch { /* gone */ }
    },
  }
}

export function writeWebRuntime(root: string, record: Omit<WebRuntimeRecord, "version" | "started_at">, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): void {
  try {
    withStateLock(root, opts, (ctx) => {
      const payload: WebRuntimeRecord = { version: 1, ...record, started_at: new Date().toISOString() }
      writePrivateFileAtomic(ctx, join(ctx.dir, `${ctx.key}.web.json`), JSON.stringify(payload) + "\n")
    })
  } catch { /* keep state dir errors scoped to pairing/instance endpoints */ }
}

export function removeWebRuntime(root: string, runtimeId: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): void {
  try {
    withStateLock(root, opts, (ctx) => {
      const file = join(ctx.dir, `${ctx.key}.web.json`)
      const raw = readPrivateFile(file)
      if (!raw) return
      const parsed = JSON.parse(raw) as Partial<WebRuntimeRecord>
      if (parsed.runtime_id === runtimeId) unlinkSync(file)
    })
  } catch { /* best effort cleanup */ }
}

export function readWebRuntime(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): { record: WebRuntimeRecord; stateDir: string } | undefined {
  return withPrivateStateDir(root, opts, (ctx) => {
    const raw = readPrivateFile(join(ctx.dir, `${ctx.key}.web.json`))
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<WebRuntimeRecord>
    if (parsed.version !== 1 || typeof parsed.runtime_id !== "string" || typeof parsed.pid !== "number" || typeof parsed.host !== "string" || typeof parsed.port !== "number" || typeof parsed.token !== "string")
      return
    return { record: parsed as WebRuntimeRecord, stateDir: ctx.dir }
  })
}

export function isPrivateSocket(socketPath: string, stateDir: string): boolean {
  if (!socketPath.startsWith(stateDir + "/")) return false
  try {
    const st = lstatSync(socketPath)
    return st.isSocket() && owned(st.uid) && (st.mode & 0o077) === 0
  } catch { return false }
}

function handleRouteError(res: ServerResponse, ctx: PairRouteCtx, err: unknown): void {
  if (res.headersSent) return
  if (err instanceof LockHeld) {
    ctx.json(res, 503, { error: "busy" }, { ...NO_STORE, "Retry-After": "1" })
    return
  }
  ctx.empty(res, 500, NO_STORE)
}

function checkLocalAdmin(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): boolean {
  if (!ctx.unixSocket) {
    if (!isLocalRequest(req.headers, ctx.boundPort, ctx.listenHost, req.socket?.remoteAddress) || Object.keys(req.headers).some((h) => h.startsWith("proxy-"))) {
      ctx.empty(res, 403, NO_STORE)
      return false
    }
    const origin = req.headers.origin
    if (origin !== undefined && (typeof origin !== "string" || origin !== `http://${req.headers.host}`)) {
      ctx.empty(res, 403, NO_STORE)
      return false
    }
    const site = req.headers["sec-fetch-site"]
    if (site !== undefined && site !== "same-origin" && site !== "none") {
      ctx.empty(res, 403, NO_STORE)
      return false
    }
  }
  const header = req.headers.authorization ?? ""
  if (!sameToken(header, `Bearer ${ctx.token}`)) {
    ctx.empty(res, 401, NO_STORE)
    return false
  }
  return true
}

function defaultAddress(remoteHosts: readonly string[], boundAddress: string, boundPort: number): string {
  for (const entry of remoteHosts) {
    const parsed = parseHostToken(entry, true)
    if (parsed && !parsed.wildcard) return formatHostToken(parsed)
  }
  if (boundAddress === "::" || boundAddress === "::1") return `[::1]:${boundPort}`
  if (boundAddress === "0.0.0.0" || !boundAddress) return `127.0.0.1:${boundPort}`
  return boundAddress.includes(":") ? `[${boundAddress}]:${boundPort}` : `${boundAddress}:${boundPort}`
}

function readPairBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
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
        req.pause()
        finish(null)
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => finish(Buffer.concat(chunks)))
    req.on("error", (error) => { if (!done) reject(error) })
  })
}

async function readJsonBody(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx, allowEmpty = false): Promise<Record<string, unknown> | undefined> {
  let raw: Buffer | null
  try { raw = await readPairBody(req, PAIR_BODY_MAX) }
  catch {
    ctx.empty(res, 400, NO_STORE)
    return
  }
  if (raw === null) {
    req.pause()
    ctx.empty(res, 413, { ...NO_STORE, Connection: "close" })
    res.once("finish", () => { req.socket?.destroy() })
    return
  }
  if (raw.length === 0) {
    if (allowEmpty) return {}
    ctx.json(res, 400, { error: "invalid" }, NO_STORE)
    return
  }
  const ct = String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase()
  if (ct !== "application/json") {
    ctx.json(res, 415, { error: "invalid" }, NO_STORE)
    return
  }
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      ctx.json(res, 400, { error: "invalid" }, NO_STORE)
      return
    }
    return parsed as Record<string, unknown>
  } catch {
    ctx.json(res, 400, { error: "invalid" }, NO_STORE)
    return
  }
}

async function handleStart(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): Promise<void> {
  if (!checkLocalAdmin(req, res, ctx)) return
  const body = await readJsonBody(req, res, ctx)
  if (!body) return
  for (const key of Object.keys(body)) {
    if (key !== "access" && key !== "address") return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  }
  const access = validateDeviceAccess(body.access)
  if (!access) return ctx.json(res, 400, { error: "invalid_access" }, NO_STORE)
  let host: string
  if (body.address === undefined) {
    host = defaultAddress(ctx.remoteHosts, ctx.boundAddress, ctx.boundPort)
  } else {
    const parsed = typeof body.address === "string" ? parseHostToken(body.address.trim(), false) : undefined
    if (!parsed) return ctx.json(res, 400, { error: "invalid_address" }, NO_STORE)
    host = formatHostToken(parsed)
  }
  const identity = ctx.getIdentity()
  const result = await ctx.pairing.startAsync({ access, host, fingerprint: identity.fingerprint })
  malformedWindows.delete(ctx.pairing)
  ctx.json(res, 200, result, NO_STORE)
}

async function handleCancel(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): Promise<void> {
  if (!checkLocalAdmin(req, res, ctx)) return
  const body = await readJsonBody(req, res, ctx, true)
  if (!body) return
  for (const key of Object.keys(body)) {
    if (key !== "session_id") return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  }
  if (body.session_id !== undefined && (typeof body.session_id !== "string" || !body.session_id))
    return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  ctx.json(res, 200, { cancelled: await ctx.pairing.cancelAsync(body.session_id) }, NO_STORE)
}

async function handleExchange(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): Promise<void> {
  const source = req.socket?.remoteAddress ?? "unknown"
  const malformedRate = checkMalformedRate(ctx.pairing, source)
  if (!malformedRate.ok) {
    req.pause()
    ctx.json(res, 429, { error: "rate_limited" }, { ...NO_STORE, "Retry-After": String(malformedRate.retryAfterSec), Connection: "close" })
    res.once("finish", () => { req.socket?.destroy() })
    return
  }
  const body = await readJsonBody(req, res, ctx)
  if (!body) { recordMalformed(ctx.pairing, source); return }
  for (const key of Object.keys(body)) {
    if (key !== "code" && key !== "device_name" && key !== "platform" && key !== "origin") {
      recordMalformed(ctx.pairing, source)
      return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
    }
  }
  if (typeof body.code !== "string") { recordMalformed(ctx.pairing, source); return ctx.json(res, 400, { error: "invalid" }, NO_STORE) }
  const name = validateDeviceName(body.device_name)
  const platform = validatePlatform(body.platform)
  const origin = validateOrigin(body.origin)
  if (!name || !platform) { recordMalformed(ctx.pairing, source); return ctx.json(res, 400, { error: "invalid" }, NO_STORE) }
  if (!origin.ok) { recordMalformed(ctx.pairing, source); return ctx.json(res, 400, { error: "invalid_origin" }, NO_STORE) }

  const identity = ctx.getIdentity()
  const exchanged = await ctx.pairing.exchangeDeviceAsync(body.code, { name, platform, origin: origin.value }, probeUnixSocket)
  if (!exchanged.ok) {
    const extra = exchanged.retryAfterSec ? { ...NO_STORE, "Retry-After": String(exchanged.retryAfterSec), Connection: "close" } : NO_STORE
    if (exchanged.status === 429) {
      req.pause()
      ctx.json(res, exchanged.status, { error: exchanged.error }, extra)
      res.once("finish", () => { req.socket?.destroy() })
      return
    }
    return ctx.json(res, exchanged.status, { error: exchanged.error }, extra)
  }

  ctx.json(res, 200, {
    token: exchanged.token,
    device: exchanged.device,
    instance: { id: identity.id, name: basename(ctx.root), fingerprint: identity.fingerprint },
  }, NO_STORE)
}

export function handlePairRoute(method: string, path: string, req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): boolean {
  if (method !== "POST") return false
  if (path === "/api/pair/start") {
    void handleStart(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
    return true
  }
  if (path === "/api/pair/cancel") {
    void handleCancel(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
    return true
  }
  if (path === "/api/pair/exchange") {
    void handleExchange(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
    return true
  }
  return false
}
