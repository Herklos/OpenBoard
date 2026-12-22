import { createHash, timingSafeEqual } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { canonicalOrigin, deviceCorsHeaders } from "../cors/policy.ts"
import { isLocalRequest } from "../host.ts"
import { blockDeviceExchange } from "../policy/http.ts"
import { LockHeld, PostRenameSyncError } from "../state.ts"
import { checkDeviceTokenStatus, listDevices, revokeDeviceById, revokeDeviceByToken } from "./store.ts"

const NO_STORE = { "Cache-Control": "no-store" }
const BODY_MAX = 4096
const BODY_TIMEOUT_MS = 2000
const MAX_RAW_HEADERS = 100

export type DeviceRouteCtx = {
  root: string
  stateDir?: string
  webToken: string
  boundPort: number
  listenHost: string
  json: (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
  empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => void
  onRevoke?: (deviceId: string) => void
  localAdminSocket?: boolean
}

function sameToken(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a, "utf8").digest(), createHash("sha256").update(b, "utf8").digest())
}

function tooManyHeaders(req: IncomingMessage): boolean {
  return req.rawHeaders.length > MAX_RAW_HEADERS
}

function routeError(res: ServerResponse, ctx: DeviceRouteCtx, err: unknown): void {
  if (res.headersSent) return
  if (err instanceof LockHeld) return ctx.json(res, 503, { error: "busy" }, { ...NO_STORE, "Retry-After": "1" })
  if (err instanceof PostRenameSyncError) return ctx.json(res, 503, { error: "commit_uncertain" }, NO_STORE)
  ctx.empty(res, 500, NO_STORE)
}

function localAdmin(req: IncomingMessage, res: ServerResponse, ctx: DeviceRouteCtx): boolean {
  if (tooManyHeaders(req)) { ctx.empty(res, 431, NO_STORE); return false }
  if (!ctx.localAdminSocket) {
    const local = isLocalRequest(req.headers, ctx.boundPort, ctx.listenHost, req.socket?.remoteAddress)
    if (!local || Object.keys(req.headers).some((name) => name.startsWith("proxy-"))) {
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
  const header = typeof req.headers.authorization === "string" ? req.headers.authorization : ""
  if (!sameToken(header, `Bearer ${ctx.webToken}`)) { ctx.empty(res, 401, NO_STORE); return false }
  return true
}

function getHasBody(req: IncomingMessage): boolean {
  const chunked = String(req.headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked")
  const length = req.headers["content-length"]
  const bytes = length === undefined ? 0 : Number(length)
  return chunked || (Number.isFinite(bytes) && bytes > 0)
}

function readBody(req: IncomingMessage): Promise<Buffer | "too_large" | "timeout"> {
  const declared = req.headers["content-length"]
  if (declared !== undefined && Number(declared) > BODY_MAX) return Promise.resolve("too_large")
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const timer = setTimeout(() => { if (!done) { done = true; req.pause(); resolve("timeout") } }, BODY_TIMEOUT_MS)
    const finish = (value: Buffer | "too_large" | "timeout") => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(value)
    }
    req.on("data", (chunk: Buffer) => {
      total += chunk.length
      if (total > BODY_MAX) { req.pause(); finish("too_large"); return }
      chunks.push(chunk)
    })
    req.on("end", () => finish(Buffer.concat(chunks)))
    req.on("error", (error) => { if (done) return; done = true; clearTimeout(timer); reject(error) })
  })
}

async function limitedBody(req: IncomingMessage, res: ServerResponse, ctx: DeviceRouteCtx): Promise<boolean> {
  let raw: Buffer | "too_large" | "timeout"
  try { raw = await readBody(req) }
  catch { ctx.empty(res, 400, NO_STORE); return false }
  if (raw === "too_large" || raw === "timeout") {
    ctx.empty(res, raw === "too_large" ? 413 : 408, { ...NO_STORE, Connection: "close" })
    res.once("finish", () => { req.socket?.destroy() })
    return false
  }
  return true
}

function bearer(req: IncomingMessage): string {
  return typeof req.headers.authorization === "string" ? req.headers.authorization : ""
}

export function handleDeviceRoute(method: string, path: string, req: IncomingMessage, res: ServerResponse, ctx: DeviceRouteCtx): boolean {
  if (path !== "/api/devices" && !path.startsWith("/api/devices/")) return false
  if (path === "/api/devices") {
    if (method !== "GET") { ctx.empty(res, 405, { ...NO_STORE, Allow: "GET" }); return true }
    if (getHasBody(req)) { ctx.empty(res, 413, NO_STORE); return true }
    if (!localAdmin(req, res, ctx)) return true
    try { ctx.json(res, 200, { devices: listDevices(ctx.root, { stateDir: ctx.stateDir }) }, NO_STORE) }
    catch (err) { routeError(res, ctx, err) }
    return true
  }
  const selfOriginAllowed = (rawOrigin: unknown, site: unknown, host: string, deviceOrigin: string | undefined): boolean => {
    if (rawOrigin === undefined) return site === undefined || site === "same-origin" || site === "none"
    const origin = canonicalOrigin(rawOrigin)
    if (!origin) return false
    const paired = canonicalOrigin(deviceOrigin)
    if (paired && origin === paired) return site === undefined || site === "same-origin" || site === "same-site" || site === "cross-site" || site === "none"
    if (host && (origin === `http://${host}` || origin === `https://${host}`)) return site === undefined || site === "same-origin" || site === "none"
    return false
  }
  if (path === "/api/devices/self/status") {
    if (method !== "GET" && method !== "HEAD") { ctx.empty(res, 405, { ...NO_STORE, Allow: "GET, HEAD" }); return true }
    if (tooManyHeaders(req)) { ctx.empty(res, 431, NO_STORE); return true }
    const header = bearer(req)
    const token = header.startsWith("Bearer obd_") ? header.slice("Bearer ".length) : ""
    if (!token || /\s/.test(token) || header.length > 256) { ctx.empty(res, 401, NO_STORE); return true }
    const rawOrigin = req.headers.origin, site = req.headers["sec-fetch-site"], host = typeof req.headers.host === "string" ? req.headers.host : ""
    const result = checkDeviceTokenStatus(ctx.root, token, { stateDir: ctx.stateDir, allowOrigin: (d) => selfOriginAllowed(rawOrigin, site, host, d) })
    if (result.status === "unauthorized") { ctx.empty(res, 401, NO_STORE); return true }
    if (result.status === "forbidden") { ctx.empty(res, 403, NO_STORE); return true }
    const hdrs = { ...NO_STORE, ...deviceCorsHeaders(rawOrigin, result.origin) }
    if (result.status === "revoked" || result.status === "expired") { ctx.json(res, 401, { error: result.status }, hdrs); return true }
    ctx.json(res, 200, { status: "active", id: result.id, access: result.access }, hdrs)
    return true
  }
  if (path === "/api/devices/self/revoke") {
    if (method !== "POST") { ctx.empty(res, 405, { ...NO_STORE, Allow: "POST" }); return true }
    if (tooManyHeaders(req)) { ctx.empty(res, 431, NO_STORE); return true }
    void (async () => {
      try {
        const header = bearer(req)
        const token = header.startsWith("Bearer obd_") ? header.slice("Bearer ".length) : ""
        if (!token || /\s/.test(token) || header.length > 256) { ctx.empty(res, 401, NO_STORE); return }
        if (!await limitedBody(req, res, ctx)) return
        const rawOrigin = req.headers.origin, site = req.headers["sec-fetch-site"], host = typeof req.headers.host === "string" ? req.headers.host : ""
        const result = await revokeDeviceByToken(ctx.root, token, {
          stateDir: ctx.stateDir,
          allowOrigin: (d) => selfOriginAllowed(rawOrigin, site, host, d),
        })
        if (result.status === "unauthorized") return ctx.empty(res, 401, NO_STORE)
        if (result.status === "forbidden") return ctx.empty(res, 403, NO_STORE)
        const hdrs = { ...NO_STORE, ...deviceCorsHeaders(rawOrigin, result.origin) }
        if (result.status === "revoked" || result.status === "expired") return ctx.json(res, 401, { error: result.status }, hdrs)
        ctx.json(res, 200, { revoked: true, id: result.id }, hdrs)
        ctx.onRevoke?.(result.id)
      } catch (err) { routeError(res, ctx, err) }
    })()
    return true
  }
  const revoke = /^\/api\/devices\/([^/]+)\/revoke$/.exec(path)
  if (revoke) {
    if (method !== "POST") { ctx.empty(res, 405, { ...NO_STORE, Allow: "POST" }); return true }
    if (blockDeviceExchange(req, res, ctx)) return true
    if (!localAdmin(req, res, ctx)) return true
    void (async () => {
      try {
        if (!await limitedBody(req, res, ctx)) return
        let id = revoke[1]!
        try { id = decodeURIComponent(id) } catch { ctx.json(res, 400, { error: "invalid" }, NO_STORE); return }
        if (!id) { ctx.json(res, 400, { error: "invalid" }, NO_STORE); return }
        const result = await revokeDeviceById(ctx.root, id, { stateDir: ctx.stateDir })
        if (result.status === "not_found") return ctx.json(res, 404, { error: "not_found" }, NO_STORE)
        ctx.json(res, 200, { revoked: true, device: result.device }, NO_STORE)
        ctx.onRevoke?.(result.device.id)
      } catch (err) { routeError(res, ctx, err) }
    })()
    return true
  }
  ctx.json(res, 404, { error: "not_found" }, NO_STORE)
  return true
}
