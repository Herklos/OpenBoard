import { createHash, timingSafeEqual } from "node:crypto"
import { join } from "node:path"
import type { IncomingMessage, ServerResponse } from "node:http"
import { parseDeviceStore, readDevices, type DeviceAccess, type DeviceRecord } from "../devices.ts"
import { LockHeld, readPrivateFile, withStateLock, writePrivateFileAtomic } from "../state.ts"
import { deviceCorsHeaders } from "../cors/policy.ts"
import { deviceState, LAST_SEEN_THROTTLE_MS, matchToken } from "./store.ts"

const NO_STORE = { "Cache-Control": "no-store" }

export type AuthContext =
  | { kind: "web" }
  | { kind: "device"; device: { id: string; name: string; platform: string; access: DeviceAccess; origin?: string } }

type AuthCtx = {
  webToken: string
  root: string
  stateDir?: string
  json: (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
  empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => void
  touch?: boolean
}

function sameToken(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest()
  const right = createHash("sha256").update(b, "utf8").digest()
  return timingSafeEqual(left, right)
}

function deviceAuth(record: DeviceRecord): AuthContext {
  return {
    kind: "device",
    device: {
      id: record.id,
      name: record.name,
      platform: record.platform,
      access: record.access,
      ...(record.origin ? { origin: record.origin } : {}),
    },
  }
}

function deny(res: ServerResponse, ctx: AuthCtx, error?: "revoked" | "expired", extra?: Record<string, string>): undefined {
  if (error) ctx.json(res, 401, { error }, extra ? { ...NO_STORE, ...extra } : NO_STORE)
  else ctx.empty(res, 401, NO_STORE)
  return undefined
}

function touchSeen(record: DeviceRecord, nowMs: number, ctx: AuthCtx, res: ServerResponse, reqOrigin: unknown): boolean {
  const seen = record.last_seen_at ? Date.parse(record.last_seen_at) : NaN
  const due = !record.last_seen_at || !Number.isFinite(seen) || nowMs - seen >= LAST_SEEN_THROTTLE_MS
  if (!due) return true
  try {
    return withStateLock(ctx.root, { stateDir: ctx.stateDir }, (lockCtx) => {
      const file = join(lockCtx.dir, `${lockCtx.key}.devices.json`)
      const store = parseDeviceStore(readPrivateFile(file))
      const current = store.devices.find((item) => item.id === record.id)
      if (!current) { deny(res, ctx); return false }
      const state = deviceState(current, nowMs)
      if (state.status === "revoked") { deny(res, ctx, "revoked", deviceCorsHeaders(reqOrigin, current.origin)); return false }
      if (state.status === "expired") { deny(res, ctx, "expired", deviceCorsHeaders(reqOrigin, current.origin)); return false }
      const at = current.last_seen_at ? Date.parse(current.last_seen_at) : NaN
      if (!current.last_seen_at || !Number.isFinite(at) || nowMs - at >= LAST_SEEN_THROTTLE_MS) {
        current.last_seen_at = new Date(nowMs).toISOString()
        writePrivateFileAtomic(lockCtx, file, JSON.stringify(store, null, 2) + "\n")
      }
      return true
    })
  } catch (error) {
    if (error instanceof LockHeld) return true
    deny(res, ctx)
    return false
  }
}

export function authenticateRequest(req: IncomingMessage, res: ServerResponse, ctx: AuthCtx): AuthContext | undefined {
  const header = typeof req.headers.authorization === "string" ? req.headers.authorization : ""
  if (sameToken(header, `Bearer ${ctx.webToken}`)) return { kind: "web" }
  if (header.startsWith("Bearer obd_") && header.length <= 256 && !/\s/.test(header.slice("Bearer ".length))) {
    let records: DeviceRecord[]
    try { records = readDevices(ctx.root, { stateDir: ctx.stateDir }) }
    catch { return deny(res, ctx) }
    const record = matchToken(records, header.slice("Bearer ".length))
    if (!record) return deny(res, ctx)
    const nowMs = Date.now()
    const state = deviceState(record, nowMs)
    if (state.status === "revoked") return deny(res, ctx, "revoked", deviceCorsHeaders(req.headers.origin, record.origin))
    if (state.status === "expired") return deny(res, ctx, "expired", deviceCorsHeaders(req.headers.origin, record.origin))
    if (ctx.touch !== false && !touchSeen(record, nowMs, ctx, res, req.headers.origin)) return
    return deviceAuth(record)
  }
  return deny(res, ctx)
}
