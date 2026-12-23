import type { IncomingMessage, ServerResponse } from "node:http"
import { readDevices } from "../devices.ts"
import type { AuthContext } from "../devices/auth.ts"
import { deviceState } from "../devices/store.ts"

const NO_STORE = { "Cache-Control": "no-store" }
const ALLOW_HEADERS = "Authorization, Content-Type, Last-Event-Id"

export type CorsPreflightCtx = {
  root: string
  stateDir?: string
  empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => void
}

export function canonicalOrigin(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return
  try {
    const url = new URL(raw)
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === raw) return url.origin
  } catch { /* invalid URL */ }
  return
}

export function isCorsEligiblePath(path: string): boolean {
  if (!path.startsWith("/api/")) return false
  if (path === "/api/pair/start" || path === "/api/pair/cancel" || path === "/api/pair/exchange" || path === "/api/pair/identity") return false
  if (path === "/api/devices/self/revoke" || path === "/api/devices/self/status") return true
  if (path === "/api/devices" || path.startsWith("/api/devices/")) return false
  return true
}

export function corsAllowedMethods(path: string): string[] {
  if (path === "/api/action" || path === "/api/devices/self/revoke") return ["POST"]
  return ["GET", "HEAD"]
}

export function activePairedOrigins(root: string, opts?: { stateDir?: string; nowMs?: number }): Set<string> {
  const out = new Set<string>()
  const nowMs = opts?.nowMs ?? Date.now()
  let devices
  try { devices = readDevices(root, opts) } catch { return out }
  for (const record of devices) {
    if (deviceState(record, nowMs).status !== "active") continue
    const origin = canonicalOrigin(record.origin)
    if (origin) out.add(origin)
  }
  return out
}

export function pairedOriginsForStatus(root: string, opts?: { stateDir?: string }): Set<string> {
  const out = new Set<string>()
  let devices
  try { devices = readDevices(root, opts) } catch { return out }
  for (const record of devices) {
    const origin = canonicalOrigin(record.origin)
    if (origin) out.add(origin)
  }
  return out
}

export function isOriginAllowed(root: string, rawOrigin: unknown, opts?: { stateDir?: string; nowMs?: number }): string | undefined {
  const origin = canonicalOrigin(rawOrigin)
  if (!origin) return
  return activePairedOrigins(root, opts).has(origin) ? origin : undefined
}

export function deviceCorsHeaders(rawOrigin: unknown, deviceOrigin: string | undefined): Record<string, string> {
  const origin = canonicalOrigin(rawOrigin)
  const expected = canonicalOrigin(deviceOrigin)
  if (!origin || !expected || origin !== expected) return {}
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" }
}

export function applyDeviceCors(req: IncomingMessage, res: ServerResponse, path: string, auth: AuthContext): void {
  if (auth.kind !== "device" || !isCorsEligiblePath(path)) return
  const headers = deviceCorsHeaders(req.headers.origin, auth.device.origin)
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
}

export function handleCorsPreflight(method: string, path: string, req: IncomingMessage, res: ServerResponse, ctx: CorsPreflightCtx): boolean {
  if (method !== "OPTIONS") return false
  if (path === "/api/pair/exchange" || path === "/api/pair/identity") {
    const origin = canonicalOrigin(req.headers.origin)
    const reqMethod = typeof req.headers["access-control-request-method"] === "string"
      ? req.headers["access-control-request-method"].trim().toUpperCase()
      : ""
    const expected = path === "/api/pair/identity" ? "GET" : "POST"
    if (!origin || reqMethod !== expected) {
      ctx.empty(res, 403, NO_STORE)
      return true
    }
    ctx.empty(res, 204, {
      ...NO_STORE,
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": expected,
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "600",
      Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    })
    return true
  }
  if (!isCorsEligiblePath(path)) {
    ctx.empty(res, 403, NO_STORE)
    return true
  }
  const selfPath = path === "/api/devices/self/status" || path === "/api/devices/self/revoke"
  const rawOrigin = canonicalOrigin(req.headers.origin)
  const origin = selfPath
    ? (rawOrigin && pairedOriginsForStatus(ctx.root, { stateDir: ctx.stateDir }).has(rawOrigin) ? rawOrigin : undefined)
    : isOriginAllowed(ctx.root, req.headers.origin, { stateDir: ctx.stateDir })
  if (!origin) {
    ctx.empty(res, 403, NO_STORE)
    return true
  }
  const reqMethod = typeof req.headers["access-control-request-method"] === "string"
    ? req.headers["access-control-request-method"].trim().toUpperCase()
    : ""
  const allowed = corsAllowedMethods(path)
  if (!reqMethod || !allowed.includes(reqMethod)) {
    ctx.empty(res, 403, NO_STORE)
    return true
  }
  ctx.empty(res, 204, {
    ...NO_STORE,
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": allowed.join(", "),
    "Access-Control-Allow-Headers": ALLOW_HEADERS,
    "Access-Control-Max-Age": "600",
    Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
  })
  return true
}
