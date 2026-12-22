import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto"
import { join } from "node:path"
import { buildDeviceRecord, type DeviceAccess, type DeviceRecord, parseDeviceStore, type PublicDevice } from "./devices.ts"
import { cachedRateEpoch } from "./rate-epoch.ts"
import { processAlive, processStart, readPrivateFile, sameProcessStart, withStateLock, withStateLockAsync, writePrivateFileAtomic } from "./state.ts"

export const PAIR_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
export const PAIR_CODE_LEN = 8
export const PAIR_TTL_MS = 120_000
export const PAIR_MAX_FAILURES = 5
export const PAIR_RATE_WINDOW_MS = 60_000
export const PAIR_RATE_LIMIT = 10
const RECENT_RETENTION_MS = 300_000
const CODE_RE = /^[2-9A-HJ-KM-NP-Za-hj-km-np-z]{4}-?[2-9A-HJ-KM-NP-Za-hj-km-np-z]{4}$/
const PLATFORMS = new Set(["ios", "android", "web", "macos", "linux", "windows", "cli", "other"])
const DUMMY_DIGEST = createHash("sha256").update("invalid-pairing-code").digest("hex")
const closedOwners = new Set<string>()
const MY_START = processStart(process.pid) ?? "unknown"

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
  status: 401 | 403 | 409 | 410 | 429 | 503
  error: "invalid_code" | "tls_required" | "code_used" | "code_expired" | "rate_limited" | "pair_socket_unavailable"
  retryAfterSec?: number
}

export class PairUnavailableError extends Error { constructor(message = "pair_socket_unavailable") { super(message); this.name = "PairUnavailableError" } }

function blockCommit(gate?: () => boolean | "tls_required" | "pair_socket_unavailable"): ConsumeError | undefined { const v = gate?.(); if (v === undefined || v === true) return; return v === "pair_socket_unavailable" ? { ok: false, status: 503, error: "pair_socket_unavailable" } : { ok: false, status: 403, error: "tls_required" } }

export type ConsumeResult = { ok: true; access: DeviceAccess } | ConsumeError

type ActiveSession = {
  session_id: string
  owner_id: string
  owner_pid: number
  owner_start: string
  owner_socket?: string
  digest: string
  access: DeviceAccess
  expiresAt: number
  failures: number
}
type PastSession = { digest: string; retainUntil: number }
type PersistedPairState = {
  active?: ActiveSession
  recentUsed?: PastSession
  recentExpired?: PastSession
  attempts: number[]
  rate_epoch: number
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

function emptyPair(): PersistedPairState { return { attempts: [], rate_epoch: 0 } }

function parsePair(raw: unknown): PersistedPairState {
  if (!raw || typeof raw !== "object") return emptyPair()
  const parsed = raw as Partial<PersistedPairState>
  return {
    active: parsed.active,
    recentUsed: parsed.recentUsed,
    recentExpired: parsed.recentExpired,
    attempts: Array.isArray(parsed.attempts) ? parsed.attempts.filter((n): n is number => typeof n === "number" && Number.isFinite(n)) : [],
    rate_epoch: typeof parsed.rate_epoch === "number" && Number.isFinite(parsed.rate_epoch) ? parsed.rate_epoch : 0,
  }
}

function ownerLiveSync(session: ActiveSession, myOwnerId: string): boolean {
  if (closedOwners.has(session.owner_id) || (session.owner_id !== myOwnerId && !session.owner_socket) || !processAlive(session.owner_pid)) return false
  const start = processStart(session.owner_pid)
  return Boolean(start && sameProcessStart(start, session.owner_start))
}

export class PairingManager {
  private readonly now: () => number
  private readonly root?: string
  private readonly stateDir?: string
  private readonly syncDir?: (fd: number) => void
  readonly ownerId = randomUUID()
  readonly adminToken = randomBytes(24).toString("hex")
  private ownerSocket?: string
  private mem: { devices: DeviceRecord[]; pairing: PersistedPairState } = { devices: [], pairing: emptyPair() }

  constructor(opts?: { now?: () => number; root?: string; stateDir?: string; syncDir?: (fd: number) => void }) {
    this.now = opts?.now ?? (() => Date.now())
    this.root = opts?.root
    this.stateDir = opts?.stateDir
    this.syncDir = opts?.syncDir
  }

  currentRateEpoch(): number {
    return cachedRateEpoch(this.root, this.stateDir, this.mem.pairing.rate_epoch)
  }

  setOwnerSocket(socketPath: string | undefined): void { this.ownerSocket = socketPath }
  hasOwnerSocket(): boolean { return Boolean(this.ownerSocket) }

  private mutateSync<T>(fn: (pairing: PersistedPairState, devices: DeviceRecord[]) => { result: T; save: boolean }): T {
    if (!this.root) return fn(this.mem.pairing, this.mem.devices).result
    return withStateLock(this.root, { stateDir: this.stateDir }, (ctx) => {
      const file = join(ctx.dir, `${ctx.key}.devices.json`)
      const store = parseDeviceStore(readPrivateFile(file))
      const pairing = parsePair(store.pairing)
      const out = fn(pairing, store.devices)
      if (out.save) {
        store.pairing = pairing
        writePrivateFileAtomic(ctx, file, JSON.stringify(store, null, 2) + "\n", this.syncDir)
      }
      return out.result
    })
  }

  private async mutateAsync<T>(fn: (pairing: PersistedPairState, devices: DeviceRecord[]) => Promise<{ result: T; save: boolean }> | { result: T; save: boolean }): Promise<T> {
    if (!this.root) return (await fn(this.mem.pairing, this.mem.devices)).result
    return withStateLockAsync(this.root, { stateDir: this.stateDir }, async (ctx) => {
      const file = join(ctx.dir, `${ctx.key}.devices.json`)
      const store = parseDeviceStore(readPrivateFile(file))
      const pairing = parsePair(store.pairing)
      const out = await fn(pairing, store.devices)
      if (out.save) {
        store.pairing = pairing
        writePrivateFileAtomic(ctx, file, JSON.stringify(store, null, 2) + "\n", this.syncDir)
      }
      return out.result
    })
  }

  private applyStart(state: PersistedPairState, opts: { access: DeviceAccess; host: string; fingerprint: string }): PairStartResult {
    if (closedOwners.has(this.ownerId)) throw new Error("Pairing manager is closed.")
    const code = generatePairCode()
    const normalized = code.replace("-", "")
    const sessionId = randomUUID()
    const expiresAt = this.now() + PAIR_TTL_MS
    state.active = {
      session_id: sessionId,
      owner_id: this.ownerId,
      owner_pid: process.pid,
      owner_start: MY_START,
      ...(this.ownerSocket ? { owner_socket: this.ownerSocket } : {}),
      digest: digestHex(normalized),
      access: opts.access,
      expiresAt,
      failures: 0,
    }
    state.recentUsed = undefined
    state.recentExpired = undefined
    state.attempts = []
    state.rate_epoch += 1
    return {
      session_id: sessionId,
      code,
      link: buildPairLink(opts.host, code, opts.fingerprint),
      fingerprint: opts.fingerprint,
      access: opts.access,
      expires_at: new Date(expiresAt).toISOString(),
    }
  }

  start(opts: { access: DeviceAccess; host: string; fingerprint: string }): PairStartResult {
    return this.mutateSync((state) => ({ result: this.applyStart(state, opts), save: true }))
  }

  startAsync(input: { access: DeviceAccess; host: string; fingerprint: string }, opts?: { beforeCommit?: () => boolean }): Promise<PairStartResult> {
    return this.mutateAsync((state) => {
      if (opts?.beforeCommit && !opts.beforeCommit()) throw new PairUnavailableError("pair_socket_unavailable")
      return { result: this.applyStart(state, input), save: true }
    })
  }

  cancel(sessionId?: string): boolean {
    return this.mutateSync((state) => {
      if (!state.active) return { result: false, save: false }
      if (sessionId !== undefined && state.active.session_id !== sessionId) return { result: false, save: false }
      state.active = undefined
      return { result: true, save: true }
    })
  }

  cancelAsync(sessionId?: string): Promise<boolean> {
    return this.mutateAsync((state) => {
      if (!state.active) return { result: false, save: false }
      if (sessionId !== undefined && state.active.session_id !== sessionId) return { result: false, save: false }
      state.active = undefined
      return { result: true, save: true }
    })
  }

  close(): void {
    closedOwners.add(this.ownerId)
    try {
      this.mutateSync((state) => {
        if (!state.active || state.active.owner_id !== this.ownerId) return { result: undefined, save: false }
        state.active = undefined
        return { result: undefined, save: true }
      })
    } catch { /* closedOwners + socket liveness + pid/start still enforce cancel-on-close */ }
    if (!this.root) this.mem.pairing = emptyPair()
  }

  async closeAsync(): Promise<void> {
    closedOwners.add(this.ownerId)
    try {
      await this.mutateAsync((state) => {
        if (!state.active || state.active.owner_id !== this.ownerId) return { result: undefined, save: false }
        state.active = undefined
        return { result: undefined, save: true }
      })
    } catch { /* closedOwners + socket liveness + pid/start still enforce cancel-on-close */ }
    if (!this.root) this.mem.pairing = emptyPair()
  }

  async admitExchangeAsync(): Promise<{ ok: true; sessionId?: string; rateEpoch: number } | { ok: false; status: 429; error: "rate_limited"; retryAfterSec: number }> {
    return this.mutateAsync<{ ok: true; sessionId?: string; rateEpoch: number } | { ok: false; status: 429; error: "rate_limited"; retryAfterSec: number }>((state) => {
      const ts = this.now()
      let dirty = false
      while (state.attempts.length && ts - state.attempts[0]! >= PAIR_RATE_WINDOW_MS) { state.attempts.shift(); dirty = true }
      if (state.attempts.length >= PAIR_RATE_LIMIT) {
        const retryAfterSec = Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (ts - state.attempts[0]!)) / 1000))
        return { result: { ok: false as const, status: 429 as const, error: "rate_limited" as const, retryAfterSec }, save: dirty }
      }
      state.attempts.push(ts)
      return { result: { ok: true as const, sessionId: state.active?.session_id, rateEpoch: state.rate_epoch }, save: true }
    })
  }

  async exchangeDeviceAsync(
    rawCode: unknown,
    input: { name: string; platform: string; origin?: string },
    probeOwner?: (socketPath: string) => Promise<boolean>,
    opts?: { alreadyAdmitted?: boolean; admittedSessionId?: string; admittedRateEpoch?: number; beforeCommit?: () => boolean | "tls_required" | "pair_socket_unavailable" },
  ): Promise<{ ok: true; token: string; device: PublicDevice } | ConsumeError> {
    return this.mutateAsync<{ ok: true; token: string; device: PublicDevice } | ConsumeError>(async (state, devices) => {
      const blocked = blockCommit(opts?.beforeCommit); if (blocked) return { result: blocked, save: false }
      const ts0 = this.now()
      const normalized = normalizePairCode(rawCode)
      const digest = normalized ? digestHex(normalized) : DUMMY_DIGEST
      let dirty = false
      const quotaReset = Boolean(opts?.alreadyAdmitted && opts.admittedRateEpoch !== undefined && opts.admittedRateEpoch !== state.rate_epoch)
      const sessionReplaced = Boolean(opts?.alreadyAdmitted && state.active && state.active.session_id !== opts.admittedSessionId)

      if (!opts?.alreadyAdmitted || quotaReset) {
        while (state.attempts.length && ts0 - state.attempts[0]! >= PAIR_RATE_WINDOW_MS) { state.attempts.shift(); dirty = true }
        if (state.attempts.length >= PAIR_RATE_LIMIT) {
          const retryAfterSec = Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (ts0 - state.attempts[0]!)) / 1000))
          return { result: { ok: false, status: 429, error: "rate_limited", retryAfterSec }, save: dirty }
        }
        state.attempts.push(ts0)
        dirty = true
      }
      if (sessionReplaced) return { result: { ok: false, status: 401, error: "invalid_code" }, save: dirty }

      if (state.active) {
        let live = ownerLiveSync(state.active, this.ownerId)
        if (live && state.active.owner_id !== this.ownerId && state.active.owner_socket && probeOwner) {
          live = (await probeOwner(state.active.owner_socket)) && ownerLiveSync(state.active, this.ownerId)
          const blockedAfterProbe = blockCommit(opts?.beforeCommit); if (blockedAfterProbe) return { result: blockedAfterProbe, save: false }
        }
        const ts = this.now()
        if (!live) {
          state.active = undefined
        } else if (ts >= state.active.expiresAt) {
          state.recentExpired = { digest: state.active.digest, retainUntil: state.active.expiresAt + RECENT_RETENTION_MS }
          state.active = undefined
        } else {
          const matched = sameDigestHex(digest, state.active.digest)
          if (normalized && matched) {
            const built = buildDeviceRecord({ ...input, access: state.active.access }, new Date(ts))
            devices.push(built.record)
            state.recentUsed = { digest: state.active.digest, retainUntil: Math.max(state.active.expiresAt, ts + RECENT_RETENTION_MS) }
            state.active = undefined
            return { result: { ok: true, token: built.token, device: built.device }, save: true }
          }
          state.active.failures++
          if (state.active.failures >= PAIR_MAX_FAILURES) state.active = undefined
          return { result: { ok: false, status: 401, error: "invalid_code" }, save: true }
        }
      }
      const ts = this.now()
      if (state.recentUsed) {
        if (ts >= state.recentUsed.retainUntil) { state.recentUsed = undefined; dirty = true }
        else if (normalized && sameDigestHex(digest, state.recentUsed.digest))
          return { result: { ok: false, status: 409, error: "code_used" }, save: dirty }
      }

      if (state.recentExpired) {
        if (ts >= state.recentExpired.retainUntil) { state.recentExpired = undefined; dirty = true }
        else if (normalized && sameDigestHex(digest, state.recentExpired.digest))
          return { result: { ok: false, status: 410, error: "code_expired" }, save: dirty }
      }

      return { result: { ok: false, status: 401, error: "invalid_code" }, save: dirty }
    })
  }

  consume(rawCode: unknown): ConsumeResult {
    return this.mutateSync<ConsumeResult>((state, devices) => {
      const ts = this.now()
      while (state.attempts.length && ts - state.attempts[0]! >= PAIR_RATE_WINDOW_MS) state.attempts.shift()
      if (state.attempts.length >= PAIR_RATE_LIMIT) {
        const retryAfterSec = Math.max(1, Math.ceil((PAIR_RATE_WINDOW_MS - (ts - state.attempts[0]!)) / 1000))
        return { result: { ok: false, status: 429, error: "rate_limited", retryAfterSec }, save: false }
      }
      state.attempts.push(ts)
      const normalized = normalizePairCode(rawCode)
      const digest = normalized ? digestHex(normalized) : DUMMY_DIGEST
      if (state.active) {
        if (!ownerLiveSync(state.active, this.ownerId)) state.active = undefined
        else if (ts >= state.active.expiresAt) {
          state.recentExpired = { digest: state.active.digest, retainUntil: state.active.expiresAt + RECENT_RETENTION_MS }
          state.active = undefined
        } else {
          const matched = sameDigestHex(digest, state.active.digest)
          if (normalized && matched) {
            const built = buildDeviceRecord({ name: "device", platform: "other", access: state.active.access }, new Date(ts))
            devices.push(built.record)
            state.recentUsed = { digest: state.active.digest, retainUntil: Math.max(state.active.expiresAt, ts + RECENT_RETENTION_MS) }
            state.active = undefined
            return { result: { ok: true, access: built.device.access }, save: true }
          }
          state.active.failures++
          if (state.active.failures >= PAIR_MAX_FAILURES) state.active = undefined
          return { result: { ok: false, status: 401, error: "invalid_code" }, save: true }
        }
      }
      if (state.recentUsed && ts < state.recentUsed.retainUntil && normalized && sameDigestHex(digest, state.recentUsed.digest)) return { result: { ok: false, status: 409, error: "code_used" }, save: true }
      if (state.recentExpired && ts < state.recentExpired.retainUntil && normalized && sameDigestHex(digest, state.recentExpired.digest)) return { result: { ok: false, status: 410, error: "code_expired" }, save: true }
      return { result: { ok: false, status: 401, error: "invalid_code" }, save: true }
    })
  }
}
