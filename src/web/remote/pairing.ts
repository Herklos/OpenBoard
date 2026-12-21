import { createHash, randomInt, timingSafeEqual } from "node:crypto"
import type { DeviceAccess } from "./devices.ts"

export const PAIR_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
export const PAIR_CODE_LEN = 8
export const PAIR_TTL_MS = 120_000
export const PAIR_MAX_FAILURES = 5
export const PAIR_RATE_WINDOW_MS = 60_000
export const PAIR_RATE_LIMIT = 10
const RECENT_RETENTION_MS = 300_000
const PLATFORMS = new Set(["ios", "android", "web", "macos", "linux", "windows", "cli", "other"])
const DUMMY_DIGEST = createHash("sha256").update("invalid-pairing-code").digest()

export type PairStartResult = {
  code: string
  link: string
  fingerprint: string
  access: DeviceAccess
  expires_at: string
}

export type ConsumeResult =
  | { ok: true; access: DeviceAccess }
  | { ok: false; status: 401 | 409 | 410 | 429; error: "invalid_code" | "code_used" | "code_expired" | "rate_limited"; retryAfterSec?: number }

type ActiveSession = { digest: Buffer; access: DeviceAccess; expiresAt: number; failures: number }
type PastSession = { digest: Buffer; retainUntil: number }

function digestOf(normalized: string): Buffer {
  return createHash("sha256").update(normalized, "utf8").digest()
}

function sameDigest(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b)
}

export function normalizePairCode(raw: unknown): string | undefined {
  if (typeof raw !== "string") return
  const cleaned = raw.trim().replace(/-/g, "").toUpperCase()
  if (cleaned.length !== PAIR_CODE_LEN) return
  for (let i = 0; i < cleaned.length; i++) {
    if (!PAIR_ALPHABET.includes(cleaned[i]!)) return
  }
  return cleaned
}

export function formatPairCode(raw8: string): string {
  return `${raw8.slice(0, 4)}-${raw8.slice(4)}`
}

export function generatePairCode(): string {
  let out = ""
  for (let i = 0; i < PAIR_CODE_LEN; i++) out += PAIR_ALPHABET[randomInt(0, PAIR_ALPHABET.length)]!
  return formatPairCode(out)
}

export function buildPairLink(host: string, code: string, fingerprint: string): string {
  return `openboard://pair?h=${encodeURIComponent(host)}&c=${encodeURIComponent(code)}&fp=${encodeURIComponent(fingerprint)}`
}

export function validateDeviceAccess(raw: unknown): DeviceAccess | undefined {
  return raw === "read" || raw === "decide" ? raw : undefined
}

export function validateDeviceName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 80 || /[\x00-\x1f\x7f]/.test(trimmed)) return
  return trimmed
}

export function validatePlatform(raw: unknown): string | undefined {
  if (typeof raw !== "string") return
  const lower = raw.trim().toLowerCase()
  return PLATFORMS.has(lower) ? lower : undefined
}

export function validateOrigin(raw: unknown): { ok: true; value?: string } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true }
  if (typeof raw !== "string" || !raw) return { ok: false }
  let parsed: URL
  try { parsed = new URL(raw) } catch { return { ok: false } }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false }
  if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return { ok: false }
  if (parsed.origin !== raw) return { ok: false }
  return { ok: true, value: parsed.origin }
}

export class PairingManager {
  private readonly now: () => number
  private active: ActiveSession | undefined
  private recentUsed: PastSession | undefined
  private recentExpired: PastSession | undefined
  private attempts: number[] = []

  constructor(opts?: { now?: () => number }) {
    this.now = opts?.now ?? (() => Date.now())
  }

  start(opts: { access: DeviceAccess; host: string; fingerprint: string }): PairStartResult {
    const code = generatePairCode()
    const normalized = code.replace("-", "")
    const expiresAt = this.now() + PAIR_TTL_MS
    this.active = { digest: digestOf(normalized), access: opts.access, expiresAt, failures: 0 }
    this.recentUsed = undefined
    this.recentExpired = undefined
    return {
      code,
      link: buildPairLink(opts.host, code, opts.fingerprint),
      fingerprint: opts.fingerprint,
      access: opts.access,
      expires_at: new Date(expiresAt).toISOString(),
    }
  }

  cancel(): boolean {
    const had = this.active !== undefined
    this.active = undefined
    return had
  }

  close(): void {
    this.active = undefined
    this.recentUsed = undefined
    this.recentExpired = undefined
    this.attempts = []
  }

  checkRateLimit(): { ok: true } | { ok: false; status: 429; error: "rate_limited"; retryAfterSec: number } {
    const ts = this.now()
    while (this.attempts.length && ts - this.attempts[0]! >= PAIR_RATE_WINDOW_MS) this.attempts.shift()
    if (this.attempts.length >= PAIR_RATE_LIMIT) {
      const retryAfterSec = Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (ts - this.attempts[0]!)) / 1000))
      return { ok: false, status: 429, error: "rate_limited", retryAfterSec }
    }
    this.attempts.push(ts)
    return { ok: true }
  }

  consume(rawCode: unknown, opts?: { rateChecked?: boolean }): ConsumeResult {
    if (!opts?.rateChecked) {
      const limited = this.checkRateLimit()
      if (!limited.ok) return limited
    }
    const ts = this.now()

    const normalized = normalizePairCode(rawCode)
    const digest = normalized ? digestOf(normalized) : DUMMY_DIGEST

    if (this.active) {
      if (ts >= this.active.expiresAt) {
        this.recentExpired = { digest: this.active.digest, retainUntil: this.active.expiresAt + RECENT_RETENTION_MS }
        this.active = undefined
      } else {
        const matched = sameDigest(digest, this.active.digest)
        if (normalized && matched) {
          const access = this.active.access
          this.recentUsed = { digest: this.active.digest, retainUntil: Math.max(this.active.expiresAt, ts + RECENT_RETENTION_MS) }
          this.active = undefined
          return { ok: true, access }
        }
        this.active.failures++
        if (this.active.failures >= PAIR_MAX_FAILURES) this.active = undefined
        return { ok: false, status: 401, error: "invalid_code" }
      }
    }

    if (this.recentUsed) {
      if (ts >= this.recentUsed.retainUntil) this.recentUsed = undefined
      else if (normalized && sameDigest(digest, this.recentUsed.digest)) return { ok: false, status: 409, error: "code_used" }
    }

    if (this.recentExpired) {
      if (ts >= this.recentExpired.retainUntil) this.recentExpired = undefined
      else if (normalized && sameDigest(digest, this.recentExpired.digest)) return { ok: false, status: 410, error: "code_expired" }
    }

    return { ok: false, status: 401, error: "invalid_code" }
  }
}
