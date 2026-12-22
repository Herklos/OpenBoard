import type { DeviceAccess, InstanceInfo, PairedDevice } from "@openboard/api"

export type DevicesAccessMode =
  | { mode: "manage" }
  | { mode: "remote"; reason: string }
  | { mode: "unavailable"; reason: string }

function normalizeHost(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "")
}

export function isLocalhostUrl(baseUrl: string, fallbackHost?: string): boolean {
  const trimmed = baseUrl.trim()
  let host = ""
  if (!trimmed) {
    host = normalizeHost(fallbackHost ?? (typeof window !== "undefined" ? window.location.hostname : ""))
  } else {
    try { host = normalizeHost(new URL(trimmed).hostname) }
    catch { return false }
  }
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

export function canManageDevices(input: {
  kind: "local" | "remote"
  baseUrl: string
  instance: InstanceInfo | null
  hostname?: string
  isDeviceToken?: boolean
}): DevicesAccessMode {
  if (input.isDeviceToken || input.kind !== "local" || !isLocalhostUrl(input.baseUrl, input.hostname)) {
    return { mode: "remote", reason: "Devices can only be managed from a browser on this board's computer (localhost)." }
  }
  if (!input.instance) {
    return { mode: "unavailable", reason: "Could not verify board pairing capabilities." }
  }
  if (!input.instance.capabilities.pairing || !input.instance.capabilities.device_tokens) {
    return { mode: "unavailable", reason: "Pairing and device tokens are not enabled on this board." }
  }
  return { mode: "manage" }
}

export function isEndedDevice(device: PairedDevice): boolean {
  return device.status !== "active" || Boolean(device.revoked_at) || Boolean(device.expired_at)
}

export function splitDevices(devices: PairedDevice[]): { active: PairedDevice[]; ended: PairedDevice[] } {
  const byNewest = (a: PairedDevice, b: PairedDevice) => Date.parse(b.created_at) - Date.parse(a.created_at)
  const active = devices.filter((d) => !isEndedDevice(d)).sort(byNewest)
  const ended = devices.filter((d) => isEndedDevice(d)).sort(byNewest)
  return { active, ended }
}

export function formatFingerprint(fp: string): string {
  const clean = fp.replace(/[^0-9a-f]/gi, "").toUpperCase().slice(0, 16)
  return clean.match(/.{1,4}/g)?.join(" ") ?? ""
}

export function formatCountdown(expiresAtIso: string, nowMs = Date.now()): { remainingSec: number; expired: boolean; label: string } {
  const target = Date.parse(expiresAtIso)
  const remainingSec = Number.isFinite(target) ? Math.max(0, Math.ceil((target - nowMs) / 1000)) : 0
  const mins = Math.floor(remainingSec / 60)
  const secs = remainingSec % 60
  return { remainingSec, expired: remainingSec <= 0, label: `${mins}:${String(secs).padStart(2, "0")}` }
}

export function formatDeviceDate(iso: string | null, nowMs = Date.now()): string {
  if (!iso) return "Never"
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return "Unknown"
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000))
  if (diffSec < 60) return "Now"
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

export function accessLabel(access: DeviceAccess): string {
  return access === "decide" ? "Read and decide" : "Read only"
}

export function pairErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "")
  const kind = error && typeof error === "object" && "kind" in error ? (error as { kind?: unknown }).kind : undefined
  if (raw.includes("address_required")) return "Enter the address other devices will use to reach this board."
  if (raw.includes("invalid_address")) return "Invalid address. Use a host name or host:port (for example mac-mini.tailnet.ts.net)."
  if (raw.includes("pair_socket_unavailable")) return "Pairing is unavailable on this board right now."
  if (kind === "rate_limited") return "Too many pairing attempts. Wait a moment and try again."
  if (kind === "forbidden") return "Pairing can only be started from localhost on this computer."
  return raw || "Could not start pairing. Try again."
}
