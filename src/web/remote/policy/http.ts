import { chmodSync, unlinkSync } from "node:fs"
import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { authenticateRequest, type AuthContext } from "../devices/auth.ts"
import { isAllowedRequest, isLocalRequest, isSecureDecisionTransport } from "../host.ts"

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

function secure(req: IncomingMessage, ctx: { boundPort: number; listenHost: string; proxyToken?: string; unixSocket?: boolean }, remote: RemoteSnap): boolean {
  return isSecureDecisionTransport(req, remote.remoteHosts, ctx.boundPort, ctx.listenHost, ctx.proxyToken, ctx.unixSocket)
}

function hostStillAllowed(req: IncomingMessage, res: ServerResponse, ctx: { boundPort: number; listenHost: string; empty: Empty }, remote: RemoteSnap): boolean {
  if (isAllowedRequest(req.headers, ctx.boundPort, ctx.listenHost, remote.remoteHosts, req.socket?.remoteAddress)) return true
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
  if (!ctx.allowDeviceDecision) { ctx.json(res, 403, { error: "scope" }, NO_STORE); return }
  if (remote.remoteInvalid) { ctx.empty(res, 403, NO_STORE); return }
  if (req.headers.origin !== undefined) {
    const scheme = secure(req, ctx, remote) ? "https" : "http"
    if (typeof req.headers.origin !== "string" || req.headers.origin !== `${scheme}://${req.headers.host}`) { ctx.empty(res, 403, NO_STORE); return }
  }
  const site = req.headers["sec-fetch-site"]
  if (site !== undefined && site !== "same-origin" && site !== "none") { ctx.empty(res, 403, NO_STORE); return }
  if (auth.device.access !== "decide") { ctx.json(res, 403, { error: "scope" }, NO_STORE); return }
  return auth
}

export function checkDeviceActionPolicy(req: IncomingMessage, res: ServerResponse, auth: AuthContext, payload: Record<string, unknown>, ctx: DecisionCtx): boolean {
  const remote = ctx.getRemote()
  if (!hostStillAllowed(req, res, ctx, remote)) return false
  if (auth.kind === "web") return true
  if (auth.device.access !== "decide" || !isDeviceDecisionAction(payload)) { ctx.json(res, 403, { error: "scope" }, NO_STORE); return false }
  if (remote.remoteInvalid) { ctx.empty(res, 403, NO_STORE); return false }
  if (!secure(req, ctx, remote) && !remote.allowHttpDecisions) { ctx.json(res, 403, { error: "http_read_only" }, NO_STORE); return false }
  if (!ctx.write) { ctx.json(res, 403, { error: "http_read_only" }, NO_STORE); return false }
  return true
}

export function createWriteLimiter(limit: number, windowMs: number, maxDevices = 256) {
  const owner: number[] = []
  const devices = new Map<string, number[]>()
  const prune = (stamps: number[], now: number) => {
    while (stamps.length && now - stamps[0]! >= windowMs) stamps.shift()
  }
  return {
    accept(auth: AuthContext, now = Date.now()): boolean {
      let stamps: number[]
      if (auth.kind === "web") stamps = owner
      else {
        const found = devices.get(auth.device.id)
        if (found) stamps = found
        else {
          for (const [id, bucket] of devices) {
            prune(bucket, now)
            if (!bucket.length) devices.delete(id)
          }
          if (devices.size >= maxDevices) return false
          stamps = []
          devices.set(auth.device.id, stamps)
        }
      }
      prune(stamps, now)
      if (stamps.length >= limit) return false
      stamps.push(now)
      return true
    },
  }
}

export function createDeviceStreams() {
  const open = new Map<string, Set<ServerResponse>>()
  return {
    add(id: string, res: ServerResponse) {
      let set = open.get(id)
      if (!set) open.set(id, set = new Set())
      set.add(res)
      res.on("close", () => { set!.delete(res); if (!set!.size) open.delete(id) })
    },
    revoke(id: string) {
      const set = open.get(id)
      if (!set) return
      open.delete(id)
      for (const res of set) { try { res.end() } catch { /* already closed */ } }
    },
  }
}

export async function bindWebListener(server: Server, opts: { port: number; host: string; socketPath?: string }): Promise<boolean> {
  const path = opts.socketPath
  if (path) { try { unlinkSync(path) } catch { /* fresh */ } }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    if (path) server.listen(path, () => resolve())
    else server.listen(opts.port, opts.host, () => resolve())
  })
  if (!path) return false
  chmodSync(path, 0o600)
  return true
}
