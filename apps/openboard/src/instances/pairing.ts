const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
export const CODE_LENGTH = 8
export const CODE_TTL_S = 120

export function formatCode(input: string): string {
  const s = [...input.toUpperCase()].filter((ch) => ALPHABET.includes(ch)).slice(0, CODE_LENGTH).join("")
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s
}

export function isValidPairHost(raw: string): boolean {
  const host = raw.trim()
  if (!host || /[\s/@?#]/.test(host)) return false
  const ipv6 = /^\[([0-9a-f:]+)\](?::(\d{1,5}))?$/i.exec(host)
  if (ipv6) {
    if (!ipv6[1]!.includes(":")) return false
    if (ipv6[2] !== undefined) {
      const port = Number(ipv6[2])
      if (!Number.isInteger(port) || port < 1 || port > 65535) return false
    }
    return true
  }
  const m = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)(?::(\d{1,5}))?$/i.exec(host)
  if (!m) return false
  if (m[2] !== undefined) {
    const port = Number(m[2])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

export function baseUrlForHost(host: string): { baseUrl: string; https: boolean } {
  const clean = host.trim()
  const v6 = /^\[::1\](:\d+)?$/i.exec(clean)
  if (v6) return { baseUrl: `http://localhost${v6[1] ?? ""}`, https: false }
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean)
  return { baseUrl: `${local ? "http" : "https"}://${clean}`, https: !local }
}

export function normalizeFingerprint(fp: unknown): string {
  return typeof fp === "string" ? fp.replace(/[^0-9a-f]/gi, "").toUpperCase() : ""
}

export type PairLink = { host: string; code: string; fingerprint: string }

const safeDecode = (s: string) => {
  try { return decodeURIComponent(s) } catch { return "" }
}

const FORBIDDEN_PAIR_PARAMS = new Set(["t", "token", "access_token", "auth", "bearer"])

export function hasForbiddenPairParam(keys: Iterable<string>): boolean {
  for (const key of keys) {
    if (FORBIDDEN_PAIR_PARAMS.has(key.trim().toLowerCase())) return true
  }
  return false
}

export function parsePairLink(input: string): PairLink | null {
  const raw = input.trim()
  if (raw.includes("#")) return null
  const q = /^openboard:\/\/pair\/?\?(.+)$/i.exec(raw)?.[1]
  if (!q) return null
  const pairs = q.split("&").map((kv) => {
    const at = kv.indexOf("=")
    return at < 0 ? [safeDecode(kv), ""] as const : [safeDecode(kv.slice(0, at)), safeDecode(kv.slice(at + 1))] as const
  })
  const p = new Map(pairs)
  if (p.size !== pairs.length || hasForbiddenPairParam(p.keys())) return null
  const host = (p.get("h") ?? "").trim()
  const dashed = /^([0-9a-z]{4})-?([0-9a-z]{4})$/i.exec((p.get("c") ?? "").trim())
  const rawCode = dashed ? (dashed[1]! + dashed[2]!).toUpperCase() : ""
  const rawFp = (p.get("fp") ?? "").trim()
  if (rawCode.length !== CODE_LENGTH || ![...rawCode].every((ch) => ALPHABET.includes(ch)) || !/^[0-9a-f]{64}$/i.test(rawFp)) return null
  const code = formatCode(rawCode).replace("-", "")
  const fingerprint = normalizeFingerprint(rawFp)
  if (!isValidPairHost(host) || code.length !== CODE_LENGTH || fingerprint.length !== 64) return null
  return { host, code, fingerprint }
}

export const showFingerprint = (fp: string): string => {
  const hex = normalizeFingerprint(fp)
  return hex.length >= 16 ? hex.slice(0, 16).match(/.{1,4}/g)!.join(" ") : ""
}

export type PairError =
  | "expired"
  | "used"
  | "invalid"
  | "locked"
  | "unreachable"
  | "host_not_allowed"
  | "fingerprint_mismatch"
  | "not_a_link"
  | "storage_failed"

export type PairStep =
  | { at: "enter"; error?: PairError }
  | { at: "fingerprint"; link: PairLink; board: string; https: boolean; scope: "read" | "decide" }
  | { at: "pairing"; link: PairLink; board: string }
  | { at: "paired"; board: string }

export const PAIR_ERROR: Record<PairError, { copy: string; field: "code" | "host" | "link" | "screen" }> = {
  expired: { copy: "This code expired. Get a new one on the board.", field: "code" },
  used: { copy: "This code was already used. Get a new one on the board.", field: "code" },
  invalid: { copy: "No board is showing this code.", field: "code" },
  locked: { copy: "Too many tries. Wait 1 minute.", field: "code" },
  unreachable: { copy: "No answer. Check that it's awake and you're on its network.", field: "host" },
  host_not_allowed: { copy: "The board doesn't accept this address.", field: "host" },
  not_a_link: { copy: "This isn't an OpenBoard pairing link.", field: "link" },
  storage_failed: { copy: "Could not save credentials securely on this device.", field: "screen" },
  fingerprint_mismatch: { copy: "This isn't the board you scanned.", field: "screen" },
}
