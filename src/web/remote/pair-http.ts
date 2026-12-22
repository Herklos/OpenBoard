import { createHash, timingSafeEqual } from "node:crypto"
import { chmodSync, unlinkSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { basename, join } from "node:path"
import { formatHostToken, parseHostToken } from "./config.ts"
import { canonicalOrigin } from "./cors/policy.ts"
import { exchangeTransportOk, isLocalRequest, isLoopbackAddr } from "./host.ts"
import { blockDeviceExchange } from "./policy/http.ts"
import { bindBoardStateDir, ensurePairingStateDir, isPrivateSocket, probeUnixSocket, readWebRuntime, releaseBoardStateDir, removeWebRuntime, resolvePairSocketPath, type WebRuntimeRecord, writeWebRuntime } from "./pair-runtime.ts"
import { PAIR_RATE_WINDOW_MS, PairUnavailableError, type PairingManager, validateDeviceAccess, validateDeviceName, validateOrigin, validatePlatform } from "./pairing.ts"
import { LockHeld, PostRenameSyncError } from "./state.ts"

export { bindBoardStateDir, ensurePairingStateDir, isPrivateSocket, readWebRuntime, releaseBoardStateDir, removeWebRuntime, type WebRuntimeRecord, writeWebRuntime }

const PAIR_BODY_MAX = 4096
const NO_STORE = { "Cache-Control": "no-store" }
export const SOURCE_RATE_LIMIT = 15
const AGGREGATE_RATE_LIMIT = 30
const MAX_INFLIGHT = 8
const MAX_SOURCE_INFLIGHT = 8
const BODY_TIMEOUT_MS = 2000
const MAX_RAW_HEADERS = 100
const SOURCE_MAP_MAX = 256
const MAX_UNIX_PATH = 104
export type PairRouteCtx = {
  root: string
  boundPort: number
  boundAddress: string
  listenHost: string
  remoteHosts: readonly string[]
  remoteInvalid?: boolean
  getTransportState?: () => { remoteHosts: readonly string[]; remoteInvalid: boolean }
  stateDir?: string
  pairing: PairingManager
  getIdentity: () => { id: string; fingerprint: string }
  json: (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
  empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => void
  unixSocket?: boolean
  localPair?: boolean
  pairSocketError?: string | (() => string | undefined)
  proxyToken?: string; webToken?: string
}

export type PairSocketHandle = {
  socketPath?: string
  error?: string
  close: () => Promise<void>
}

type AdmissionBucket = { epoch?: number; inflight: number; sourceInflight: Map<string, number>; total: number[]; bySource: Map<string, number[]> }
const admissionState = new Map<string, AdmissionBucket>()
const identityAdmissionState = new Map<string, AdmissionBucket>()

function reserveAdmission(boardKey: string, source: string, getRateEpoch: () => number, now = Date.now(), store = admissionState): { ok: true; release: () => void } | { ok: false; retryAfterSec: number } {
  let state = store.get(boardKey)
  if (!state) { state = { inflight: 0, sourceInflight: new Map(), total: [], bySource: new Map() }; store.set(boardKey, state) }
  const curSrc = state.sourceInflight.get(source) ?? 0
  if (state.inflight >= MAX_INFLIGHT || curSrc >= MAX_SOURCE_INFLIGHT) return { ok: false, retryAfterSec: 1 }
  const prune = (list: number[]) => { while (list.length && now - list[0]! >= PAIR_RATE_WINDOW_MS) list.shift() }
  prune(state.total)
  const map = state.bySource
  let list = map.get(source) ?? []
  prune(list)
  if (list.length) map.set(source, list)
  else map.delete(source)
  const retry = (oldest: number) => ({ ok: false as const, retryAfterSec: Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (now - oldest)) / 1000)) })
  if (state.total.length === 0) state.epoch = getRateEpoch()
  if (state.total.length >= AGGREGATE_RATE_LIMIT || list.length >= SOURCE_RATE_LIMIT) {
    const next = getRateEpoch()
    if (state.epoch === undefined || next !== state.epoch) { state.epoch = next; state.total.length = 0; state.bySource.clear(); list = [] }
  }
  if (state.total.length >= AGGREGATE_RATE_LIMIT) return retry(state.total[0]!)
  if (list.length >= SOURCE_RATE_LIMIT) return retry(list[0]!)
  if (map.size >= SOURCE_MAP_MAX && !map.has(source)) {
    for (const [k, rows] of map) { prune(rows); if (!rows.length) map.delete(k) }
    if (map.size >= SOURCE_MAP_MAX) return { ok: false, retryAfterSec: 1 }
  }
  list = map.get(source) ?? []
  list.push(now)
  map.set(source, list)
  state.total.push(now)
  state.inflight++
  state.sourceInflight.set(source, curSrc + 1)
  let released = false
  return {
    ok: true,
    release: () => {
      if (released) return
      released = true
      state!.inflight = Math.max(0, state!.inflight - 1)
      const left = (state!.sourceInflight.get(source) ?? 1) - 1
      if (left <= 0) state!.sourceInflight.delete(source)
      else state!.sourceInflight.set(source, left)
    },
  }
}

const pairSocketErr = (ctx: PairRouteCtx): boolean => Boolean(typeof ctx.pairSocketError === "function" ? ctx.pairSocketError() : ctx.pairSocketError)
function sameToken(a: string, b: string): boolean {
  const ah = createHash("sha256").update(a, "utf8").digest()
  const bh = createHash("sha256").update(b, "utf8").digest()
  return timingSafeEqual(ah, bh)
}

export async function startPairSocket(
  ctxFactory: () => PairRouteCtx,
  opts: { root: string; stateDir?: string; runtimeId: string; warn?: (msg: string) => void; onRoute?: (method: string, path: string, req: IncomingMessage, res: ServerResponse) => boolean },
): Promise<PairSocketHandle> {
  const resolved = resolvePairSocketPath({ ...opts, maxBytes: MAX_UNIX_PATH })
  if (!resolved.path) {
    opts.warn?.(`pairing socket disabled: ${resolved.error}`)
    return { error: resolved.error, close: async () => {} }
  }
  const socketPath = resolved.path

  const server: Server = createServer((req, res) => {
    const method = req.method ?? "GET"
    const url = req.url ?? ""
    const q = url.indexOf("?")
    const path = q === -1 ? url : url.slice(0, q)
    const ctx = { ...ctxFactory(), unixSocket: true, localPair: true }
    if (method === "POST" && path === "/api/pair/start") {
      void handleStart(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
      return
    }
    if (method === "POST" && path === "/api/pair/cancel") {
      void handleCancel(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
      return
    }
    if (method === "POST" && path === "/api/pair/exchange") {
      void handleExchange(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
      return
    }
    if (opts.onRoute?.(method, path, req, res)) return
    ctx.empty(res, 404, NO_STORE)
  })
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen)
      server.listen(socketPath!, () => resolveListen())
    })
    chmodSync(socketPath, 0o600)
  } catch (err) {
    try { server.close() } catch { /* not open */ }
    try { unlinkSync(socketPath) } catch { /* gone */ }
    const error = err instanceof Error ? err.message : String(err)
    opts.warn?.(`pairing socket disabled: ${error}`)
    return { error, close: async () => {} }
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

function handleRouteError(res: ServerResponse, ctx: PairRouteCtx, err: unknown): void {
  if (res.headersSent) return
  if (err instanceof LockHeld) return ctx.json(res, 503, { error: "busy" }, { ...NO_STORE, "Retry-After": "1" })
  if (err instanceof PostRenameSyncError) return ctx.json(res, 503, { error: "commit_uncertain" }, NO_STORE)
  ctx.empty(res, 500, NO_STORE)
}

function tooManyHeaders(req: IncomingMessage): boolean { return req.rawHeaders.length > MAX_RAW_HEADERS }

function checkLocalAdmin(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): boolean {
  if (tooManyHeaders(req)) { ctx.empty(res, 431, NO_STORE); return false }
  if (!ctx.localPair) {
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
  if (!sameToken(header, `Bearer ${ctx.pairing.adminToken}`) && (!ctx.webToken || ctx.localPair || !sameToken(header, `Bearer ${ctx.webToken}`))) {
    ctx.empty(res, 401, NO_STORE)
    return false
  }
  return true
}

function defaultAddress(remoteHosts: readonly string[], boundAddress: string, boundPort: number): string | undefined {
  if (remoteHosts.length > 0) {
    for (const entry of remoteHosts) {
      const parsed = parseHostToken(entry, true)
      if (parsed && !parsed.wildcard) return formatHostToken(parsed)
    }
    return undefined
  }
  if (boundAddress === "::" || boundAddress === "::1") return `[::1]:${boundPort}`
  if (boundAddress === "0.0.0.0" || !boundAddress) return `127.0.0.1:${boundPort}`
  if (isLoopbackAddr(boundAddress)) return boundAddress.includes(":") ? `[${boundAddress}]:${boundPort}` : `${boundAddress}:${boundPort}`
  return undefined
}

function readPairBody(req: IncomingMessage, limit: number): Promise<Buffer | "too_large" | "timeout"> {
  const declared = Number(req.headers["content-length"])
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve("too_large")
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      req.pause()
      resolve("timeout")
    }, BODY_TIMEOUT_MS)
    const finish = (value: Buffer | "too_large" | "timeout") => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(value)
    }
    req.on("data", (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) {
        req.pause()
        finish("too_large")
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => finish(Buffer.concat(chunks)))
    req.on("error", (error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(error)
    })
  })
}

async function readJsonBody(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx, allowEmpty = false): Promise<Record<string, unknown> | undefined> {
  let raw: Buffer | "too_large" | "timeout"
  try { raw = await readPairBody(req, PAIR_BODY_MAX) }
  catch {
    ctx.empty(res, 400, NO_STORE)
    return
  }
  if (raw === "too_large" || raw === "timeout") {
    req.pause()
    ctx.empty(res, raw === "too_large" ? 413 : 408, { ...NO_STORE, Connection: "close" })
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
  if (blockDeviceExchange(req, res, ctx)) return
  if (!checkLocalAdmin(req, res, ctx)) return
  if (pairSocketErr(ctx)) return ctx.json(res, 503, { error: "pair_socket_unavailable" }, NO_STORE)
  const body = await readJsonBody(req, res, ctx)
  if (!body) return
  for (const key of Object.keys(body)) {
    if (key !== "access" && key !== "address") return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  }
  const access = validateDeviceAccess(body.access)
  if (!access) return ctx.json(res, 400, { error: "invalid_access" }, NO_STORE)
  let host: string
  if (body.address === undefined) {
    const inferred = defaultAddress(ctx.remoteHosts, ctx.boundAddress, ctx.boundPort)
    if (!inferred) return ctx.json(res, 400, { error: "address_required" }, NO_STORE)
    host = inferred
  } else {
    const parsed = typeof body.address === "string" ? parseHostToken(body.address.trim(), false) : undefined
    if (!parsed) return ctx.json(res, 400, { error: "invalid_address" }, NO_STORE)
    host = formatHostToken(parsed)
  }
  try {
    ctx.json(res, 200, await ctx.pairing.startAsync({ access, host, fingerprint: ctx.getIdentity().fingerprint }, { beforeCommit: () => !pairSocketErr(ctx) }), NO_STORE)
  } catch (err) {
    if (err instanceof PairUnavailableError) return ctx.json(res, 503, { error: "pair_socket_unavailable" }, NO_STORE)
    throw err
  }
}

async function handleCancel(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): Promise<void> {
  if (blockDeviceExchange(req, res, ctx)) return
  if (!checkLocalAdmin(req, res, ctx)) return
  if (pairSocketErr(ctx)) return ctx.json(res, 503, { error: "pair_socket_unavailable" }, NO_STORE)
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
  if (tooManyHeaders(req)) return ctx.empty(res, 431, NO_STORE)
  if (blockDeviceExchange(req, res, ctx)) return
  const reqOrigin = canonicalOrigin(req.headers.origin)
  if (req.headers.origin !== undefined && !reqOrigin) return ctx.json(res, 400, { error: "invalid_origin" }, NO_STORE)
  const hdrs = reqOrigin ? { ...NO_STORE, "Access-Control-Allow-Origin": reqOrigin, Vary: "Origin" } : NO_STORE
  const peer = req.socket?.remoteAddress
  const transportOk = () => {
    if (ctx.localPair) return peer === undefined
    const live = ctx.getTransportState?.() ?? { remoteHosts: ctx.remoteHosts, remoteInvalid: Boolean(ctx.remoteInvalid) }
    if (live.remoteInvalid) return false
    return exchangeTransportOk(req.headers, ctx.boundPort, ctx.listenHost, live.remoteHosts, peer, ctx.unixSocket, ctx.proxyToken)
  }
  if (!transportOk()) return ctx.json(res, 403, { error: "tls_required" }, hdrs)
  if (pairSocketErr(ctx)) return ctx.json(res, 503, { error: "pair_socket_unavailable" }, hdrs)
  const source = peer ?? "unknown"
  const slot = reserveAdmission(ctx.root, source, () => ctx.pairing.currentRateEpoch())
  if (!slot.ok) {
    req.pause()
    ctx.json(res, 429, { error: "rate_limited" }, { ...hdrs, "Retry-After": String(slot.retryAfterSec), Connection: "close" })
    res.once("finish", () => { req.socket?.destroy() })
    return
  }
  try {
    const admitted = await ctx.pairing.admitExchangeAsync()
    if (!admitted.ok) { req.pause(); ctx.json(res, 429, { error: "rate_limited" }, { ...hdrs, "Retry-After": String(admitted.retryAfterSec), Connection: "close" }); res.once("finish", () => { req.socket?.destroy() }); return }
    if (!transportOk()) return ctx.json(res, 403, { error: "tls_required" }, hdrs)
    const body = await readJsonBody(req, res, ctx)
    if (!body) return
    for (const key of Object.keys(body)) { if (key !== "code" && key !== "device_name" && key !== "platform" && key !== "origin" && key !== "expected_fingerprint") return ctx.json(res, 400, { error: "invalid" }, hdrs) }
    if (typeof body.code !== "string") return ctx.json(res, 400, { error: "invalid" }, hdrs)
    const name = validateDeviceName(body.device_name)
    const platform = validatePlatform(body.platform)
    const origin = validateOrigin(body.origin)
    if (!name || !platform) return ctx.json(res, 400, { error: "invalid" }, hdrs)
    if (!origin.ok || (reqOrigin && origin.value && origin.value !== reqOrigin)) return ctx.json(res, 400, { error: "invalid_origin" }, hdrs)

    const identity = ctx.getIdentity()
    if (reqOrigin && body.expected_fingerprint === undefined) return ctx.json(res, 400, { error: "fingerprint_required" }, hdrs)
    if (body.expected_fingerprint !== undefined) { const want = typeof body.expected_fingerprint === "string" ? body.expected_fingerprint.replace(/[^0-9a-f]/gi, "").toLowerCase() : ""; if (want.length !== 64 || want !== identity.fingerprint.toLowerCase()) return ctx.json(res, 409, { error: "fingerprint_mismatch" }, hdrs) }
    const exchanged = await ctx.pairing.exchangeDeviceAsync(body.code, { name, platform, origin: origin.value ?? reqOrigin }, probeUnixSocket, { alreadyAdmitted: true, admittedSessionId: admitted.sessionId, admittedRateEpoch: admitted.rateEpoch, beforeCommit: () => !transportOk() ? "tls_required" : pairSocketErr(ctx) ? "pair_socket_unavailable" : true })
    if (!exchanged.ok) {
      const extra = exchanged.retryAfterSec ? { ...hdrs, "Retry-After": String(exchanged.retryAfterSec), Connection: "close" } : hdrs
      if (exchanged.status === 429) {
        req.pause()
        ctx.json(res, exchanged.status, { error: exchanged.error }, extra)
        res.once("finish", () => { req.socket?.destroy() })
        return
      }
      return ctx.json(res, exchanged.status, { error: exchanged.error }, extra)
    }

    ctx.json(res, 200, { token: exchanged.token, device: exchanged.device, instance: { id: identity.id, name: basename(ctx.root), fingerprint: identity.fingerprint } }, hdrs)
  } finally { slot.release() }
}
async function handleIdentity(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): Promise<void> {
  const reqOrigin = canonicalOrigin(req.headers.origin), hdrs: Record<string, string> = reqOrigin ? { ...NO_STORE, "Access-Control-Allow-Origin": reqOrigin, Vary: "Origin" } : NO_STORE
  const peer = req.socket?.remoteAddress, live = ctx.getTransportState ? ctx.getTransportState() : { remoteHosts: ctx.remoteHosts, remoteInvalid: Boolean(ctx.remoteInvalid) }
  if (live.remoteInvalid || !exchangeTransportOk(req.headers, ctx.boundPort, ctx.listenHost, live.remoteHosts, peer, ctx.unixSocket, ctx.proxyToken)) return ctx.json(res, 403, { error: "tls_required" }, hdrs)
  if (pairSocketErr(ctx)) return ctx.json(res, 503, { error: "pair_socket_unavailable" }, hdrs)
  const slot = reserveAdmission(ctx.root, peer ?? "unknown", () => ctx.pairing.currentRateEpoch(), Date.now(), identityAdmissionState)
  if (!slot.ok) return ctx.json(res, 429, { error: "rate_limited" }, { ...hdrs, "Retry-After": String(slot.retryAfterSec) })
  try { const id = ctx.getIdentity(); ctx.json(res, 200, { id: id.id, name: basename(ctx.root), fingerprint: id.fingerprint }, hdrs) } finally { slot.release() }
}
export function handlePairRoute(method: string, path: string, req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): boolean {
  const fn = method === "GET" && path === "/api/pair/identity" ? handleIdentity : method !== "POST" ? null : path === "/api/pair/start" ? handleStart : path === "/api/pair/cancel" ? handleCancel : path === "/api/pair/exchange" ? handleExchange : null
  if (!fn) return false
  void fn(req, res, ctx).catch((err) => handleRouteError(res, ctx, err))
  return true
}
