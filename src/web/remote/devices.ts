import { createHash, randomBytes, randomUUID } from "node:crypto"
import { join } from "node:path"
import { type PrivateStateCtx, readPrivateFile, withPrivateStateDir, withStateLock, writePrivateFileAtomic } from "./state.ts"

export type DeviceAccess = "read" | "decide"

export type DeviceRecord = {
  id: string
  name: string
  platform: string
  access: DeviceAccess
  origin?: string
  token_hash: string
  created_at: string
  last_seen_at: string | null
  revoked_at: string | null
}

export type PublicDevice = Omit<DeviceRecord, "token_hash">

export type DeviceStoreFile = {
  version: 1
  devices: DeviceRecord[]
  pairing?: unknown
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex")
}

export function generateDeviceToken(): string {
  return "obd_" + randomBytes(32).toString("base64url")
}

export function parseDeviceStore(raw: string | undefined): DeviceStoreFile {
  if (raw === undefined) return { version: 1, devices: [] }
  const parsed = JSON.parse(raw) as Partial<DeviceStoreFile>
  if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.devices))
    throw new Error("Refusing an invalid device store.")
  for (const item of parsed.devices) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || typeof item.token_hash !== "string" || !/^[0-9a-f]{64}$/.test(item.token_hash))
      throw new Error("Refusing an invalid device store entry.")
  }
  return { version: 1, devices: parsed.devices, ...(parsed.pairing !== undefined ? { pairing: parsed.pairing } : {}) }
}

export function buildDeviceRecord(
  input: { name: string; platform: string; access: DeviceAccess; origin?: string },
  now = new Date(),
): { token: string; record: DeviceRecord; device: PublicDevice } {
  const token = generateDeviceToken()
  const record: DeviceRecord = {
    id: randomUUID(),
    name: input.name,
    platform: input.platform,
    access: input.access,
    ...(input.origin ? { origin: input.origin } : {}),
    token_hash: hashDeviceToken(token),
    created_at: now.toISOString(),
    last_seen_at: null,
    revoked_at: null,
  }
  const { token_hash: _hash, ...device } = record
  return { token, record, device }
}

export function readDevices(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): DeviceRecord[] {
  return withPrivateStateDir(root, opts, (ctx) => parseDeviceStore(readPrivateFile(join(ctx.dir, `${ctx.key}.devices.json`))).devices)
}

export function addDevice(
  root: string,
  input: { name: string; platform: string; access: DeviceAccess; origin?: string },
  opts?: { stateDir?: string; env?: NodeJS.ProcessEnv; now?: Date },
): { token: string; device: PublicDevice } {
  return withStateLock(root, opts, (ctx: PrivateStateCtx) => {
    const file = join(ctx.dir, `${ctx.key}.devices.json`)
    const store = parseDeviceStore(readPrivateFile(file))
    const built = buildDeviceRecord(input, opts?.now ?? new Date())
    store.devices.push(built.record)
    writePrivateFileAtomic(ctx, file, JSON.stringify(store, null, 2) + "\n")
    return { token: built.token, device: built.device }
  })
}
