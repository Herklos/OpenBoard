import { hasForbiddenPairParam, parsePairLink, type PairLink } from "../instances/pairing.ts"

export { parsePairLink, type PairLink }

export const isPairPath = (p: string) => /^\/pair\/?$/.test(p)

export function parseQrPairPayload(raw: string): PairLink | null {
  return parsePairLink(raw)
}

const firstParam = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? (value[0] ?? "") : (value ?? "")

export function parsePairRouteParams(
  params: Record<string, string | string[] | undefined>,
): PairLink | null {
  if ("#" in params || hasForbiddenPairParam(Object.keys(params))) return null
  if ([params.h, params.c, params.fp].some((v) => Array.isArray(v) && v.length !== 1)) return null
  const h = firstParam(params.h).trim()
  const c = firstParam(params.c).trim()
  const fp = firstParam(params.fp).trim()
  if (!h || !c || !fp) return null
  return parsePairLink(
    `openboard://pair?h=${encodeURIComponent(h)}&c=${encodeURIComponent(c)}&fp=${encodeURIComponent(fp)}`,
  )
}

export function pairLinkKey(link: PairLink | null): string {
  return link ? `${link.host}\0${link.code}\0${link.fingerprint}` : ""
}

export function buildPairRoute(link: PairLink): string {
  return `/pair?h=${encodeURIComponent(link.host)}&c=${encodeURIComponent(link.code)}&fp=${encodeURIComponent(link.fingerprint)}`
}

export function resolvePairParams(params: Record<string, string | string[] | undefined>, incomingUrl: string | null, native = false): PairLink | null {
  const routed = parsePairRouteParams(params)
  if (!native) return routed
  if (!incomingUrl) return null
  const direct = parsePairLink(incomingUrl)
  return direct && pairLinkKey(direct) === pairLinkKey(routed) ? direct : null
}
