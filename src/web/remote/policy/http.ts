import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import { applyDeviceCors, canonicalOrigin } from "../cors/policy.ts"
import { authenticateRequest, type AuthContext } from "../devices/auth.ts"
import { parseDeviceStore, readDevices } from "../devices.ts"
import { deviceState, matchToken } from "../devices/store.ts"
import { isAllowedRequest, isLocalRequest, isSecureDecisionTransport, requestAuthority } from "../host.ts"
import { LockHeld, readPrivateFile, withStateLockAsync } from "../state.ts"
export { bindWebListener, type BoundWebListener } from "./listener.ts"

const NO_STORE = { "Cache-Control": "no-store" }
const DEVICE_DECIDE_ACTIONS = new Set(["approve", "reject", "answer"])

type Json = (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
type Empty = (res: ServerResponse, status: number, extra?: Record<string, string>) => void

export type RemoteSnap = { remoteInvalid: boolean; remoteHosts: readonly string[]; allowHttpDecisions: boolean }

export type WriteCtx = {
  webToken: string
  root: string
  stateDir?: string
  json: Json
  empty: Empty
  getRemote: () => RemoteSnap
  boundPort: number
  listenHost: string
  allowDeviceDecision: boolean
  write: boolean
  proxyToken?: string
  unixSocket?: boolean
}

export type DecisionCtx = {
  json: Json
  empty: Empty
  write: boolean
  boundPort: number
  listenHost: string
  getRemote: () => RemoteSnap
  proxyToken?: string
  unixSocket?: boolean
}

export function isDeviceDecisionAction(payload: Record<string, unknown>): boolean {
  return typeof payload.action === "string" && DEVICE_DECIDE_ACTIONS.has(payload.action) && payload.proposalId === undefined
}

export function canDecide(opts: { auth: AuthContext; write: boolean; remoteInvalid: boolean; canWrite: boolean; secureTransport: boolean; allowHttpDecisions: boolean }): boolean {
  if (!opts.write || opts.remoteInvalid) return false
  if (opts.auth.kind === "web") return opts.canWrite
  if (opts.auth.device.access !== "decide") return false
  return opts.secureTransport || opts.allowHttpDecisions
}

function authorityOrigin(scheme: "http:" | "https:", authority: string): string | undefined {
  try { return new URL(`${scheme}//${authority}`).origin } catch { return }
}

function secure(req: IncomingMessage, ctx: { boundPort: number; listenHost: string; proxyToken?: string; unixSocket?: boolean }, remote: RemoteSnap): boolean {
  return isSecureDecisionTransport(req, remote.remoteHosts, ctx.boundPort, ctx.listenHost, ctx.proxyToken, ctx.unixSocket)
}

function hostStillAllowed(req: IncomingMessage, res: ServerResponse, ctx: { boundPort: number; listenHost: string; empty: Empty; unixSocket?: boolean }, remote: RemoteSnap): boolean {
  if (isAllowedRequest(req.headers, ctx.boundPort, ctx.listenHost, remote.remoteHosts, req.socket?.remoteAddress, ctx.unixSocket)) return true
  ctx.empty(res, 403, NO_STORE)
  return false
}

export function blockDeviceExchange(req: IncomingMessage, res: ServerResponse, ctx: { root: string; stateDir?: string; json: Json; empty: Empty }): boolean {
  if (typeof req.headers.authorization !== "string" || !req.headers.authorization.startsWith("Bearer obd_")) return false
  const auth = authenticateRequest(req, res, { webToken: "", root: ctx.root, stateDir: ctx.stateDir, json: ctx.json, empty: ctx.empty, touch: false })
  if (auth?.kind === "device") ctx.json(res, 403, { error: "scope" }, NO_STORE)
  return true
}

export function authorizeWrite(req: IncomingMessage, res: ServerResponse, ctx: WriteCtx): AuthContext | undefined {
  const remote = ctx.getRemote()
  if (!hostStillAllowed(req, res, ctx, remote)) return
  const auth = authenticateRequest(req, res, { webToken: ctx.webToken, root: ctx.root, stateDir: ctx.stateDir, json: ctx.json, empty: ctx.empty })
  if (!auth) return
  if (auth.kind === "web") {
    const origin = req.headers.origin
    const local = !remote.remoteInvalid && remote.remoteHosts.length === 0 && isLocalRequest(req.headers, ctx.boundPort, ctx.listenHost, req.socket?.remoteAddress)
    const site = req.headers["sec-fetch-site"]
    if (typeof origin !== "string" || origin !== `http://${req.headers.host}` || !local || (site !== undefined && site !== "same-origin")) {
      ctx.empty(res, 403)
      return
    }
    return auth
  }
  if (req.headers.origin !== undefined) {
    const origin = canonicalOrigin(req.headers.origin)
    const paired = canonicalOrigin(auth.device.origin)
    if (origin && paired && origin === paired) applyDeviceCors(req, res, "/api/action", auth)
  }
  if (!ctx.allowDeviceDecision) { ctx.json(res, 403, { error: "scope" }, NO_STORE); return }
  if (auth.device.access !== "decide") { ctx.json(res, 403, { error: "scope" }, NO_STORE); return }
  let pairedOriginMatch = false
  if (req.headers.origin !== undefined) {
    const origin = canonicalOrigin(req.headers.origin)
    const pairedOrigin = canonicalOrigin(auth.device.origin)
    if (origin && pairedOrigin && origin === pairedOrigin) {
      pairedOriginMatch = true
    } else {
      const authority = requestAuthority(req.headers, remote.remoteHosts, ctx.boundPort, ctx.listenHost, ctx.unixSocket)
        ?? (typeof req.headers.host === "string" ? req.headers.host : undefined)
      if (typeof req.headers.origin !== "string" || !authority) { ctx.empty(res, 403, NO_STORE); return }
      const httpsOrigin = authorityOrigin("https:", authority)
      const httpOrigin = authorityOrigin("http:", authority)
      if (!origin || !httpsOrigin || !httpOrigin) { ctx.empty(res, 403, NO_STORE); return }
      if (origin === httpsOrigin) {
        if (!secure(req, ctx, remote) && remote.allowHttpDecisions && !remote.remoteInvalid) { ctx.empty(res, 403, NO_STORE); return }
      } else if (origin !== httpOrigin || secure(req, ctx, remote)) {
        ctx.empty(res, 403, NO_STORE); return
      }
    }
  }
  const site = req.headers["sec-fetch-site"]
  if (site !== undefined && site !== "same-origin" && site !== "none" && !(pairedOriginMatch && (site === "cross-site" || site === "same-site"))) {
    ctx.empty(res, 403, NO_STORE); return
  }
  if (pairedOriginMatch) applyDeviceCors(req, res, "/api/action", auth)
  return auth
}

export function checkDeviceActionPolicy(req: IncomingMessage, res: ServerResponse, auth: AuthContext, payload: Record<string, unknown>, ctx: DecisionCtx): boolean {
  const remote = ctx.getRemote()
  if (!hostStillAllowed(req, res, ctx, remote)) return false
  if (auth.kind === "web") return true
  if (auth.device.access !== "decide" || !isDeviceDecisionAction(payload)) { ctx.json(res, 403, { error: "scope" }, NO_STORE); return false }
  if (remote.remoteInvalid || (!secure(req, ctx, remote) && !remote.allowHttpDecisions) || !ctx.write) {
    ctx.json(res, 403, { error: "http_read_only" }, NO_STORE)
    return false
  }
  if (payload.action === "answer") {
    const ref = payload.ref !== undefined ? payload.ref : payload.question
    if (!(typeof ref === "number" && Number.isSafeInteger(ref) && ref > 0)) {
      ctx.json(res, 400, { error: "invalid", field: "ref" }, NO_STORE)
      return false
    }
  }
  return true
}

type WriteCharge = { at: number }

export function createWriteLimiter(limit: number, windowMs: number, maxDevices = 256) {
  const owner: WriteCharge[] = []
  const devices = new Map<string, WriteCharge[]>()
  const prune = (stamps: WriteCharge[], now: number) => {
    while (stamps.length && now - stamps[0]!.at >= windowMs) stamps.shift()
  }
  return {
    accept(auth: AuthContext, now = Date.now()): (() => void) | false {
      let stamps: WriteCharge[]
      if (auth.kind === "web") stamps = owner
      else {
        const found = devices.get(auth.device.id)
        if (found) stamps = found
        else {
          for (const [id, entry] of devices) {
            prune(entry, now)
            if (!entry.length) devices.delete(id)
          }
          if (devices.size >= maxDevices) return false
          stamps = []
          devices.set(auth.device.id, stamps)
        }
      }
      prune(stamps, now)
      if (stamps.length >= limit) return false
      const entry: WriteCharge = { at: now }
      stamps.push(entry)
      let done = false
      return () => {
        if (done) return
        done = true
        const i = stamps.indexOf(entry)
        if (i >= 0) stamps.splice(i, 1)
      }
    },
  }
}

export function createDeviceStreams(onDrop?: (res: ServerResponse) => void) {
  const open = new Map<string, Set<ServerResponse>>()
  const byRes = new WeakMap<ServerResponse, string>()
  return {
    add(id: string, res: ServerResponse) {
      let set = open.get(id)
      if (!set) open.set(id, set = new Set())
      set.add(res)
      byRes.set(res, id)
      res.on("close", () => { set!.delete(res); if (!set!.size) open.delete(id) })
    },
    id(res: ServerResponse): string | undefined { return byRes.get(res) },
    revoke(id: string) {
      const set = open.get(id)
      if (!set) return
      open.delete(id)
      for (const res of set) { try { onDrop?.(res); res.destroy() } catch { /* already closed */ } }
    },
  }
}

export function deviceStreamActive(root: string, stateDir: string | undefined, deviceId: string): boolean {
  try {
    const record = readDevices(root, { stateDir }).find((item) => item.id === deviceId)
    return Boolean(record && deviceState(record, Date.now()).status === "active")
  } catch { return false }
}

export async function commitDeviceDeposit(
  root: string,
  stateDir: string | undefined,
  rawToken: string,
  res: ServerResponse,
  json: Json,
  empty: Empty,
  proceed: () => boolean,
  publish: () => void,
): Promise<void> {
  try {
    await withStateLockAsync(root, { stateDir }, (lockCtx) => {
      const store = parseDeviceStore(readPrivateFile(join(lockCtx.dir, `${lockCtx.key}.devices.json`)))
      const record = matchToken(store.devices, rawToken)
      if (!record) { empty(res, 401, NO_STORE); return }
      const status = deviceState(record, Date.now()).status
      if (status === "revoked") { json(res, 401, { error: "revoked" }, NO_STORE); return }
      if (status === "expired") { json(res, 401, { error: "expired" }, NO_STORE); return }
      if (record.access !== "decide") { json(res, 403, { error: "scope" }, NO_STORE); return }
      if (!proceed()) return
      publish()
    })
  } catch (error) {
    if (error instanceof LockHeld) {
      json(res, 503, { error: "busy" }, { ...NO_STORE, "Retry-After": "1" })
      return
    }
    throw error
  }
}
