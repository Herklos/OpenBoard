import { timingSafeEqual } from "node:crypto"
import { unlinkSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { basename, join } from "node:path"
import { formatHostToken, parseHostToken } from "./config.ts"
import { addDevice } from "./devices.ts"
import { isLocalRequest } from "./host.ts"
import { readPrivateFile, withPrivateStateDir, writePrivateFileAtomic } from "./state.ts"
import { type PairingManager, validateDeviceAccess, validateDeviceName, validateOrigin, validatePlatform } from "./pairing.ts"

const PAIR_BODY_MAX = 4096
const NO_STORE = { "Cache-Control": "no-store" }

export type WebRuntimeRecord = {
  version: 1
  pid: number
  host: string
  port: number
  token: string
  started_at: string
}

export type PairRouteCtx = {
  root: string
  token: string
  boundPort: number
  listenHost: string
  remoteHosts: readonly string[]
  stateDir?: string
  pairing: PairingManager
  getIdentity: () => { id: string; fingerprint: string }
  readLimited: (req: IncomingMessage, max: number) => Promise<Buffer | null>
  json: (res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>) => void
  empty: (res: ServerResponse, status: number, extra?: Record<string, string>) => void
}

function sameToken(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

export function writeWebRuntime(root: string, record: Omit<WebRuntimeRecord, "version" | "started_at">, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): void {
  try {
    withPrivateStateDir(root, opts, (ctx) => {
      const payload: WebRuntimeRecord = { version: 1, ...record, started_at: new Date().toISOString() }
      writePrivateFileAtomic(ctx, join(ctx.dir, `${ctx.key}.web.json`), JSON.stringify(payload) + "\n")
    })
  } catch { /* keep state dir errors scoped to pairing/instance endpoints */ }
}

export function removeWebRuntime(root: string, token: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): void {
  try {
    withPrivateStateDir(root, opts, (ctx) => {
      const file = join(ctx.dir, `${ctx.key}.web.json`)
      const raw = readPrivateFile(file)
      if (!raw) return
      const parsed = JSON.parse(raw) as Partial<WebRuntimeRecord>
      if (typeof parsed.token === "string" && sameToken(parsed.token, token)) unlinkSync(file)
    })
  } catch { /* best effort cleanup */ }
}

export function readWebRuntime(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): WebRuntimeRecord | undefined {
  return withPrivateStateDir(root, opts, (ctx) => {
    const raw = readPrivateFile(join(ctx.dir, `${ctx.key}.web.json`))
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<WebRuntimeRecord>
    if (parsed.version !== 1 || typeof parsed.pid !== "number" || typeof parsed.host !== "string" || typeof parsed.port !== "number" || typeof parsed.token !== "string")
      return
    return parsed as WebRuntimeRecord
  })
}

function checkLocalAdmin(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): boolean {
  if (!isLocalRequest(req.headers, ctx.boundPort, ctx.listenHost, req.socket?.remoteAddress)) {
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
  const header = req.headers.authorization ?? ""
  if (!sameToken(header, `Bearer ${ctx.token}`)) {
    ctx.empty(res, 401, NO_STORE)
    return false
  }
  return true
}

function defaultAddress(remoteHosts: readonly string[], boundPort: number): string {
  for (const entry of remoteHosts) {
    const parsed = parseHostToken(entry, true)
    if (parsed && !parsed.wildcard) return formatHostToken(parsed)
  }
  return `127.0.0.1:${boundPort}`
}

async function readJsonBody(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx, allowEmpty = false): Promise<Record<string, unknown> | undefined> {
  let raw: Buffer | null
  try { raw = await ctx.readLimited(req, PAIR_BODY_MAX) }
  catch {
    ctx.empty(res, 400, NO_STORE)
    return
  }
  if (raw === null) {
    ctx.empty(res, 413, NO_STORE)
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
    host = defaultAddress(ctx.remoteHosts, ctx.boundPort)
  } else {
    const parsed = typeof body.address === "string" ? parseHostToken(body.address.trim(), false) : undefined
    if (!parsed) return ctx.json(res, 400, { error: "invalid_address" }, NO_STORE)
    host = formatHostToken(parsed)
  }
  const identity = ctx.getIdentity()
  const result = ctx.pairing.start({ access, host, fingerprint: identity.fingerprint })
  ctx.json(res, 200, result, NO_STORE)
}

async function handleCancel(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): Promise<void> {
  if (!checkLocalAdmin(req, res, ctx)) return
  const body = await readJsonBody(req, res, ctx, true)
  if (!body) return
  if (Object.keys(body).length > 0) return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  ctx.json(res, 200, { cancelled: ctx.pairing.cancel() }, NO_STORE)
}

async function handleExchange(req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): Promise<void> {
  const limited = ctx.pairing.checkRateLimit()
  if (!limited.ok) return ctx.json(res, limited.status, { error: limited.error }, { ...NO_STORE, "Retry-After": String(limited.retryAfterSec) })
  const body = await readJsonBody(req, res, ctx)
  if (!body) return
  for (const key of Object.keys(body)) {
    if (key !== "code" && key !== "device_name" && key !== "platform" && key !== "origin")
      return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  }
  if (typeof body.code !== "string") return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  const name = validateDeviceName(body.device_name)
  const platform = validatePlatform(body.platform)
  const origin = validateOrigin(body.origin)
  if (!name || !platform) return ctx.json(res, 400, { error: "invalid" }, NO_STORE)
  if (!origin.ok) return ctx.json(res, 400, { error: "invalid_origin" }, NO_STORE)

  const consumed = ctx.pairing.consume(body.code, { rateChecked: true })
  if (!consumed.ok) {
    const extra = consumed.retryAfterSec ? { ...NO_STORE, "Retry-After": String(consumed.retryAfterSec) } : NO_STORE
    return ctx.json(res, consumed.status, { error: consumed.error }, extra)
  }

  const identity = ctx.getIdentity()
  const created = addDevice(ctx.root, { name, platform, access: consumed.access, origin: origin.value }, { stateDir: ctx.stateDir })
  ctx.json(res, 200, {
    token: created.token,
    device: created.device,
    instance: { id: identity.id, name: basename(ctx.root), fingerprint: identity.fingerprint },
  }, NO_STORE)
}

export function handlePairRoute(method: string, path: string, req: IncomingMessage, res: ServerResponse, ctx: PairRouteCtx): boolean {
  if (method !== "POST") return false
  if (path === "/api/pair/start") {
    void handleStart(req, res, ctx).catch(() => { if (!res.headersSent) ctx.empty(res, 500, NO_STORE) })
    return true
  }
  if (path === "/api/pair/cancel") {
    void handleCancel(req, res, ctx).catch(() => { if (!res.headersSent) ctx.empty(res, 500, NO_STORE) })
    return true
  }
  if (path === "/api/pair/exchange") {
    void handleExchange(req, res, ctx).catch(() => { if (!res.headersSent) ctx.empty(res, 500, NO_STORE) })
    return true
  }
  return false
}
