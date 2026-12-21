import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto"
import { join } from "node:path"
import type { DeviceAccess } from "./devices.ts"
import { type PrivateStateCtx, readPrivateFile, withStateLock, writePrivateFileAtomic } from "./state.ts"

export const PAIR_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
export const PAIR_CODE_LEN = 8
export const PAIR_TTL_MS = 120_000
export const PAIR_MAX_FAILURES = 5
export const PAIR_RATE_WINDOW_MS = 60_000
export const PAIR_RATE_LIMIT = 10
const RECENT_RETENTION_MS = 300_000
const CODE_RE = /^[2-9A-HJ-NP-Za-hj-np-z]{4}-?[2-9A-HJ-NP-Za-hj-np-z]{4}$/
const PLATFORMS = new Set(["ios", "android", "web", "macos", "linux", "windows", "cli", "other"])
const DUMMY_DIGEST = createHash("sha256").update("invalid-pairing-code").digest()

export type PairStartResult = {
  session_id: string
  code: string
  link: string
  fingerprint: string
  access: DeviceAccess
  expires_at: string
}

export type ConsumeError = {
  ok: false
  status: 401 | 409 | 410 | 429
  error: "invalid_code" | "code_used" | "code_expired" | "rate_limited"
  retryAfterSec?: number
}

export type ConsumeResult = { ok: true; access: DeviceAccess } | ConsumeError

type ActiveSession = { session_id: string; owner_id: string; digest: string; access: DeviceAccess; expiresAt: number; failures: number }
type PastSession = { digest: string; retainUntil: number }
type PersistedPairState = {
  version: 1
  active?: ActiveSession
  recentUsed?: PastSession
  recentExpired?: PastSession
  attempts: number[]
}

function digestHex(normalized: string): string {
  return createHash("sha256").update(normalized, "utf8").digest("hex")
}

function sameDigestHex(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "hex")
  const b = Buffer.from(bHex, "hex")
  if (a.length !== 32 || b.length !== 32) return false
  return timingSafeEqual(a, b)
}

export function normalizePairCode(raw: unknown): string | undefined {
  if (typeof raw !== "string") return
  const trimmed = raw.trim()
  if (!CODE_RE.test(trimmed)) return
  return trimmed.replace("-", "").toUpperCase()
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

function emptyState(): PersistedPairState {
  return { version: 1, attempts: [] }
}

function parsePairState(raw: string | undefined): PersistedPairState {
  if (!raw) return emptyState()
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedPairState>
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.attempts)) return emptyState()
    return {
      version: 1,
      active: parsed.active,
      recentUsed: parsed.recentUsed,
      recentExpired: parsed.recentExpired,
      attempts: parsed.attempts.filter((n): n is number => typeof n === "number" && Number.isFinite(n)),
    }
  } catch { return emptyState() }
}

export class PairingManager {
  private readonly now: () => number
  private readonly root?: string
  private readonly stateDir?: string
  private readonly ownerId = randomUUID()
  private mem: PersistedPairState = emptyState()

  constructor(opts?: { now?: () => number; root?: string; stateDir?: string }) {
    this.now = opts?.now ?? (() => Date.now())
    this.root = opts?.root
    this.stateDir = opts?.stateDir
  }

  private mutate<T>(fn: (state: PersistedPairState, ctx?: PrivateStateCtx) => { result: T; save: boolean }): T {
    if (!this.root) return fn(this.mem).result
    return withStateLock(this.root, { stateDir: this.stateDir }, (ctx) => {
      const file = join(ctx.dir, `${ctx.key}.pair.json`)
      const state = parsePairState(readPrivateFile(file))
      const out = fn(state, ctx)
      if (out.save) writePrivateFileAtomic(ctx, file, JSON.stringify(state) + "\n")
      return out.result
    })
  }

  start(opts: { access: DeviceAccess; host: string; fingerprint: string }): PairStartResult {
    const code = generatePairCode()
    const normalized = code.replace("-", "")
    const sessionId = randomUUID()
    const expiresAt = this.now() + PAIR_TTL_MS
    this.mutate((state) => {
      state.active = {
        session_id: sessionId,
        owner_id: this.ownerId,
        digest: digestHex(normalized),
        access: opts.access,
        expiresAt,
        failures: 0,
      }
      state.recentUsed = undefined
      state.recentExpired = undefined
      return { result: undefined, save: true }
    })
    return {
      session_id: sessionId,
      code,
      link: buildPairLink(opts.host, code, opts.fingerprint),
      fingerprint: opts.fingerprint,
      access: opts.access,
      expires_at: new Date(expiresAt).toISOString(),
    }
  }

  cancel(sessionId?: string): boolean {
    return this.mutate((state) => {
      if (!state.active) return { result: false, save: false }
      if (sessionId !== undefined && state.active.session_id !== sessionId) return { result: false, save: false }
      state.active = undefined
      return { result: true, save: true }
    })
  }

  close(): void {
    try {
      this.mutate((state) => {
        if (!state.active || state.active.owner_id !== this.ownerId) return { result: undefined, save: false }
        state.active = undefined
        return { result: undefined, save: true }
      })
    } catch { /* best effort on close */ }
    if (!this.root) this.mem = emptyState()
  }

  checkRateLimit(): { ok: true } | { ok: false; status: 429; error: "rate_limited"; retryAfterSec: number } {
    return this.mutate<{ ok: true } | { ok: false; status: 429; error: "rate_limited"; retryAfterSec: number }>((state) => {
      const ts = this.now()
      while (state.attempts.length && ts - state.attempts[0]! >= PAIR_RATE_WINDOW_MS) state.attempts.shift()
      if (state.attempts.length >= PAIR_RATE_LIMIT) {
        const retryAfterSec = Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (ts - state.attempts[0]!)) / 1000))
        return { result: { ok: false as const, status: 429 as const, error: "rate_limited" as const, retryAfterSec }, save: false }
      }
      state.attempts.push(ts)
      return { result: { ok: true as const }, save: true }
    })
  }

  exchange<T>(rawCode: unknown, commit: (access: DeviceAccess, ctx?: PrivateStateCtx) => T, opts?: { rateChecked?: boolean }): { ok: true; value: T } | ConsumeError {
    return this.mutate<{ ok: true; value: T } | ConsumeError>((state, ctx) => {
      const ts = this.now()
      if (!opts?.rateChecked) {
        while (state.attempts.length && ts - state.attempts[0]! >= PAIR_RATE_WINDOW_MS) state.attempts.shift()
        if (state.attempts.length >= PAIR_RATE_LIMIT) {
          const retryAfterSec = Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (ts - state.attempts[0]!)) / 1000))
          return { result: { ok: false as const, status: 429 as const, error: "rate_limited" as const, retryAfterSec }, save: false }
        }
        state.attempts.push(ts)
      }

      const normalized = normalizePairCode(rawCode)
      const digest = normalized ? digestHex(normalized) : DUMMY_DIGEST.toString("hex")

      if (state.active) {
        if (ts >= state.active.expiresAt) {
          state.recentExpired = { digest: state.active.digest, retainUntil: state.active.expiresAt + RECENT_RETENTION_MS }
          state.active = undefined
        } else {
          const matched = sameDigestHex(digest, state.active.digest)
          if (normalized && matched) {
            const access = state.active.access
            const value = commit(access, ctx)
            state.recentUsed = { digest: state.active.digest, retainUntil: Math.max(state.active.expiresAt, ts + RECENT_RETENTION_MS) }
            state.active = undefined
            return { result: { ok: true as const, value }, save: true }
          }
          state.active.failures++
          if (state.active.failures >= PAIR_MAX_FAILURES) state.active = undefined
          return { result: { ok: false as const, status: 401 as const, error: "invalid_code" as const }, save: true }
        }
      }

      if (state.recentUsed) {
        if (ts >= state.recentUsed.retainUntil) state.recentUsed = undefined
        else if (normalized && sameDigestHex(digest, state.recentUsed.digest))
          return { result: { ok: false as const, status: 409 as const, error: "code_used" as const }, save: !opts?.rateChecked }
      }

      if (state.recentExpired) {
        if (ts >= state.recentExpired.retainUntil) state.recentExpired = undefined
        else if (normalized && sameDigestHex(digest, state.recentExpired.digest))
          return { result: { ok: false as const, status: 410 as const, error: "code_expired" as const }, save: true }
      }

      return { result: { ok: false as const, status: 401 as const, error: "invalid_code" as const }, save: true }
    })
  }

  consume(rawCode: unknown, opts?: { rateChecked?: boolean }): ConsumeResult {
    const res = this.exchange(rawCode, (access) => access, opts)
    return res.ok ? { ok: true, access: res.value } : res
  }
}
