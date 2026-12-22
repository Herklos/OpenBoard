import { timingSafeEqual } from "node:crypto"
import { join } from "node:path"
import { hashDeviceToken, parseDeviceStore, readDevices, type DeviceAccess, type DeviceRecord } from "../devices.ts"
import { type PrivateStateCtx, readPrivateFile, withStateLockAsync, writePrivateFileAtomic } from "../state.ts"

export const DEVICE_UNUSED_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const ENDED_DEVICE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
export const LAST_SEEN_THROTTLE_MS = 60 * 1000

export type DeviceStatus = "active" | "revoked" | "expired"

export type DeviceListItem = {
  id: string
  name: string
  platform: string
  access: DeviceAccess
  origin?: string
  created_at: string
  last_seen_at: string | null
  status: DeviceStatus
  revoked_at: string | null
  expired_at: string | null
}

export type DeviceState = {
  status: DeviceStatus
  revoked_at: string | null
  expired_at: string | null
  endedAt: number | null
}

type StoreOpts = { stateDir?: string; env?: NodeJS.ProcessEnv; nowMs?: number }

function fileOf(ctx: PrivateStateCtx): string {
  return join(ctx.dir, `${ctx.key}.devices.json`)
}

export function deviceState(record: DeviceRecord, nowMs: number): DeviceState {
  if (record.revoked_at !== null) {
    return { status: "revoked", revoked_at: record.revoked_at, expired_at: null, endedAt: Date.parse(record.revoked_at) }
  }
  const refMs = Date.parse(record.last_seen_at ?? record.created_at)
  const expiryMs = refMs + DEVICE_UNUSED_TTL_MS
  if (!Number.isFinite(refMs) || nowMs >= expiryMs) {
    const endedAt = Number.isFinite(refMs) ? expiryMs : nowMs
    const expired_at = new Date(endedAt).toISOString()
    return { status: "expired", revoked_at: null, expired_at, endedAt }
  }
  return { status: "active", revoked_at: null, expired_at: null, endedAt: null }
}

export function deviceListItem(record: DeviceRecord, nowMs: number): DeviceListItem {
  const state = deviceState(record, nowMs)
  return {
    id: record.id,
    name: record.name,
    platform: record.platform,
    access: record.access,
    ...(record.origin ? { origin: record.origin } : {}),
    created_at: record.created_at,
    last_seen_at: record.last_seen_at,
    status: state.status,
    revoked_at: state.revoked_at,
    expired_at: state.expired_at,
  }
}

export function listDevices(root: string, opts?: StoreOpts): DeviceListItem[] {
  const nowMs = opts?.nowMs ?? Date.now()
  const out: DeviceListItem[] = []
  for (const record of readDevices(root, opts)) {
    const state = deviceState(record, nowMs)
    const ended = state.endedAt !== null && Number.isFinite(state.endedAt) && nowMs - state.endedAt < ENDED_DEVICE_RETENTION_MS
    if (state.status === "active" || ended) out.push(deviceListItem(record, nowMs))
  }
  return out
}

function matchToken(records: DeviceRecord[], rawToken: string): DeviceRecord | undefined {
  const want = Buffer.from(hashDeviceToken(rawToken), "hex")
  let found: DeviceRecord | undefined
  for (const record of records) {
    const got = /^[0-9a-f]{64}$/.test(record.token_hash) ? Buffer.from(record.token_hash, "hex") : Buffer.alloc(32)
    if (got.length === want.length && timingSafeEqual(got, want) && !found) found = record
  }
  return found
}

export async function revokeDeviceById(root: string, id: string, opts?: StoreOpts): Promise<{ status: "not_found" } | { status: "revoked"; device: DeviceListItem }> {
  const nowMs = opts?.nowMs ?? Date.now()
  return withStateLockAsync(root, opts, (ctx) => {
    const file = fileOf(ctx)
    const store = parseDeviceStore(readPrivateFile(file))
    const record = store.devices.find((item) => item.id === id)
    if (!record) return { status: "not_found" }
    if (record.revoked_at === null) {
      record.revoked_at = new Date(nowMs).toISOString()
      writePrivateFileAtomic(ctx, file, JSON.stringify(store, null, 2) + "\n")
    }
    return { status: "revoked", device: deviceListItem(record, nowMs) }
  })
}

export function checkDeviceTokenStatus(
  root: string,
  rawToken: string,
  opts?: StoreOpts & { allowOrigin?: (deviceOrigin: string | undefined) => boolean },
): { status: "unauthorized" } | { status: "forbidden" } | { status: "active" | "revoked" | "expired"; id: string; access: DeviceRecord["access"]; origin?: string } {
  const nowMs = opts?.nowMs ?? Date.now()
  const record = matchToken(readDevices(root, opts), rawToken)
  if (!record) return { status: "unauthorized" }
  if (opts?.allowOrigin && !opts.allowOrigin(record.origin)) return { status: "forbidden" }
  const state = deviceState(record, nowMs)
  return { status: state.status, id: record.id, access: record.access, ...(record.origin ? { origin: record.origin } : {}) }
}

export async function revokeDeviceByToken(
  root: string,
  rawToken: string,
  opts?: StoreOpts & { allowOrigin?: (deviceOrigin: string | undefined) => boolean },
): Promise<{ status: "unauthorized" } | { status: "forbidden" } | { status: "revoked" | "expired" | "revoked_now"; id: string; origin?: string }> {
  const nowMs = opts?.nowMs ?? Date.now()
  return withStateLockAsync(root, opts, (ctx) => {
    const file = fileOf(ctx)
    const store = parseDeviceStore(readPrivateFile(file))
    const record = matchToken(store.devices, rawToken)
    if (!record) return { status: "unauthorized" }
    if (opts?.allowOrigin && !opts.allowOrigin(record.origin)) return { status: "forbidden" }
    if (record.revoked_at !== null) return { status: "revoked", id: record.id, ...(record.origin ? { origin: record.origin } : {}) }
    if (deviceState(record, nowMs).status === "expired") return { status: "expired", id: record.id, ...(record.origin ? { origin: record.origin } : {}) }
    record.revoked_at = new Date(nowMs).toISOString()
    writePrivateFileAtomic(ctx, file, JSON.stringify(store, null, 2) + "\n")
    return { status: "revoked_now", id: record.id, ...(record.origin ? { origin: record.origin } : {}) }
  })
}

export { matchToken }
