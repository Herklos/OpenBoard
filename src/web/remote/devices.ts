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

type DeviceStoreFile = { version: 1; devices: DeviceRecord[] }

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex")
}

export function generateDeviceToken(): string {
  return "obd_" + randomBytes(32).toString("base64url")
}

function parseStore(raw: string | undefined): DeviceRecord[] {
  if (raw === undefined) return []
  const parsed = JSON.parse(raw) as Partial<DeviceStoreFile>
  if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.devices))
    throw new Error("Refusing an invalid device store.")
  for (const item of parsed.devices) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || typeof item.token_hash !== "string" || !/^[0-9a-f]{64}$/.test(item.token_hash))
      throw new Error("Refusing an invalid device store entry.")
  }
  return parsed.devices
}

export function readDevices(root: string, opts?: { stateDir?: string; env?: NodeJS.ProcessEnv }): DeviceRecord[] {
  return withPrivateStateDir(root, opts, (ctx) => parseStore(readPrivateFile(join(ctx.dir, `${ctx.key}.devices.json`))))
}

export function addDeviceInLock(
  ctx: PrivateStateCtx,
  input: { name: string; platform: string; access: DeviceAccess; origin?: string },
  now = new Date(),
): { token: string; device: PublicDevice } {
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
  const file = join(ctx.dir, `${ctx.key}.devices.json`)
  const devices = parseStore(readPrivateFile(file))
  devices.push(record)
  writePrivateFileAtomic(ctx, file, JSON.stringify({ version: 1, devices }, null, 2) + "\n")
  const { token_hash: _hash, ...device } = record
  return { token, device }
}

export function addDevice(
  root: string,
  input: { name: string; platform: string; access: DeviceAccess; origin?: string },
  opts?: { stateDir?: string; env?: NodeJS.ProcessEnv; now?: Date },
): { token: string; device: PublicDevice } {
  return withStateLock(root, opts, (ctx) => addDeviceInLock(ctx, input, opts?.now ?? new Date()))
}
