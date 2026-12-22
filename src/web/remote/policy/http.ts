import type { IncomingMessage, ServerResponse } from "node:http"
import { authenticateRequest, type AuthContext } from "../devices/auth.ts"
import { isLocalRequest, isSecureDecisionTransport } from "../host.ts"

const NO_STORE = { "Cache-Control": "no-store" }
const DEVICE_DECIDE_ACTIONS = new Set(["approve", "reject", "answer"])

type Json = (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
type Empty = (res: ServerResponse, status: number, extra?: Record<string, string>) => void

export type WriteCtx = {
  refreshConfig: () => void
  webToken: string
  root: string
  stateDir?: string
  json: Json
  empty: Empty
  remoteInvalid: boolean
  remoteHosts: readonly string[]
  boundPort: number
  listenHost: string
  allowDeviceDecision: boolean
  write: boolean
  allowHttpDecisions: boolean
}

export type DecisionCtx = {
  refreshConfig: () => void
  json: Json
  empty: Empty
  remoteInvalid: boolean
  write: boolean
  boundPort: number
  listenHost: string
  remoteHosts: readonly string[]
  allowHttpDecisions: boolean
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

function secure(req: IncomingMessage, ctx: { boundPort: number; listenHost: string; remoteHosts: readonly string[] }): boolean {
  return isSecureDecisionTransport(req, ctx.remoteHosts, ctx.boundPort, ctx.listenHost)
}

export function authorizeWrite(req: IncomingMessage, res: ServerResponse, ctx: WriteCtx): AuthContext | undefined {
  ctx.refreshConfig()
  const auth = authenticateRequest(req, res, { webToken: ctx.webToken, root: ctx.root, stateDir: ctx.stateDir, json: ctx.json, empty: ctx.empty })
  if (!auth) return
  if (auth.kind === "web") {
    const origin = req.headers.origin
    const local = !ctx.remoteInvalid && ctx.remoteHosts.length === 0 && isLocalRequest(req.headers, ctx.boundPort, ctx.listenHost, req.socket?.remoteAddress)
    const site = req.headers["sec-fetch-site"]
    if (typeof origin !== "string" || origin !== `http://${req.headers.host}` || !local || (site !== undefined && site !== "same-origin")) {
      ctx.empty(res, 403)
      return
    }
    return auth
  }
  if (!ctx.allowDeviceDecision) { ctx.json(res, 403, { error: "scope" }, NO_STORE); return }
  if (ctx.remoteInvalid) { ctx.empty(res, 403, NO_STORE); return }
  if (req.headers.origin !== undefined) {
    const scheme = secure(req, ctx) ? "https" : "http"
    if (typeof req.headers.origin !== "string" || req.headers.origin !== `${scheme}://${req.headers.host}`) { ctx.empty(res, 403, NO_STORE); return }
  }
  const site = req.headers["sec-fetch-site"]
  if (site !== undefined && site !== "same-origin" && site !== "none") { ctx.empty(res, 403, NO_STORE); return }
  if (auth.device.access !== "decide") { ctx.json(res, 403, { error: "scope" }, NO_STORE); return }
  return auth
}

export function checkDeviceActionPolicy(req: IncomingMessage, res: ServerResponse, auth: AuthContext, payload: Record<string, unknown>, ctx: DecisionCtx): boolean {
  if (auth.kind === "web") return true
  ctx.refreshConfig()
  if (auth.device.access !== "decide" || !isDeviceDecisionAction(payload)) { ctx.json(res, 403, { error: "scope" }, NO_STORE); return false }
  if (ctx.remoteInvalid) { ctx.empty(res, 403, NO_STORE); return false }
  if (!ctx.write) { ctx.empty(res, 405, { ...NO_STORE, Allow: "GET, HEAD" }); return false }
  if (!secure(req, ctx) && !ctx.allowHttpDecisions) { ctx.json(res, 403, { error: "http_read_only" }, NO_STORE); return false }
  return true
}
