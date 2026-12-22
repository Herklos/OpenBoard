const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
export const CODE_LENGTH = 8
export const CODE_TTL_S = 120

export function formatCode(input: string): string {
  const s = [...input.toUpperCase()].filter((ch) => ALPHABET.includes(ch)).slice(0, CODE_LENGTH).join("")
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s
}

export type PairLink = { host: string; code: string; fingerprint: string }

const safeDecode = (s: string) => {
  try { return decodeURIComponent(s) } catch { return "" }
}

export function parsePairLink(input: string): PairLink | null {
  const q = /^openboard:\/\/pair\/?\?(.+)$/i.exec(input.trim())?.[1]
  if (!q) return null
  const p = new Map(q.split("&").map((kv) => {
    const at = kv.indexOf("=")
    return at < 0 ? [kv, ""] as const : [kv.slice(0, at), safeDecode(kv.slice(at + 1))] as const
  }))
  const host = (p.get("h") ?? "").trim()
  const code = formatCode(p.get("c") ?? "").replace("-", "")
  const fingerprint = (p.get("fp") ?? "").replace(/[^0-9a-f]/gi, "").toUpperCase()
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) || code.length !== CODE_LENGTH || fingerprint.length < 16) return null
  return { host, code, fingerprint }
}

export const showFingerprint = (fp: string): string =>
  fp.replace(/[^0-9a-f]/gi, "").toUpperCase().slice(0, 16).match(/.{1,4}/g)?.join(" ") ?? ""

export type PairError =
  | "expired"
  | "used"
  | "invalid"
  | "locked"
  | "unreachable"
  | "host_not_allowed"
  | "fingerprint_mismatch"
  | "not_a_link"

export type PairStep =
  | { at: "enter"; error?: PairError }
  | { at: "checking"; link: PairLink }
  | { at: "fingerprint"; link: PairLink; board: string; https: boolean; scope: "read" | "decide"; version?: string }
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
  fingerprint_mismatch: { copy: "This isn't the board you scanned.", field: "screen" },
}
