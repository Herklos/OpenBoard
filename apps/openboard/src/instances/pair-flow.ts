import { ApiError, createApiClient, type PairExchangeBody, type PairExchangeResult } from "@openboard/api"
import { baseUrlForHost, isSameOrigin, normalizeFingerprint, type PairError, type PairLink } from "./pairing.ts"
import { tagForName, type InstanceMeta } from "./store.ts"

export type PairTransport = {
  exchange: (baseUrl: string, body: PairExchangeBody) => Promise<PairExchangeResult>
  revokeSelf: (baseUrl: string, token: string) => Promise<unknown>
}

const defaultTransport: PairTransport = {
  exchange: (baseUrl, body) => createApiClient({ baseUrl }).pairExchange(body),
  revokeSelf: (baseUrl, token) => createApiClient({ baseUrl, token }).revokeSelf(),
}

export function mapPairError(error: unknown): PairError {
  if (error instanceof ApiError || (error instanceof Error && error.name === "ApiError")) {
    const status = "status" in error && typeof error.status === "number" ? error.status : undefined
    const msg = error.message.toLowerCase()
    if (status === 429 || msg.includes("rate_limited")) return "locked"
    if (msg.includes("expired")) return "expired"
    if (msg.includes("used")) return "used"
    if (msg.includes("tls_required") || msg.includes("host")) return "host_not_allowed"
    if (status === 400 || status === 401 || status === 404) return "invalid"
  }
  return "unreachable"
}

export type PairFlowResult =
  | { ok: true; meta: InstanceMeta; token: string }
  | { ok: false; error: PairError }

export async function executePairFlow(
  link: PairLink,
  opts: {
    platform: "web" | "ios" | "android"
    deviceName: string
    browserOrigin?: string
    transport?: PairTransport
  },
): Promise<PairFlowResult> {
  const { baseUrl, https } = baseUrlForHost(link.host)
  if (opts.platform === "web" && opts.browserOrigin && !isSameOrigin(opts.browserOrigin, baseUrl)) {
    return { ok: false, error: "cross_origin" }
  }
  const transport = opts.transport ?? defaultTransport
  let result: PairExchangeResult
  try {
    result = await transport.exchange(baseUrl, {
      code: link.code,
      device_name: opts.deviceName,
      platform: opts.platform,
      ...(opts.browserOrigin ? { origin: opts.browserOrigin } : {}),
    })
  } catch (error) {
    return { ok: false, error: mapPairError(error) }
  }
  const expectedFp = normalizeFingerprint(link.fingerprint)
  const remoteFp = normalizeFingerprint(result.instance?.fingerprint)
  if (remoteFp.length < 16 || (expectedFp && !remoteFp.startsWith(expectedFp.slice(0, 16)))) {
    try { await transport.revokeSelf(baseUrl, result.token) } catch { /* best-effort revoke */ }
    return { ok: false, error: "fingerprint_mismatch" }
  }
  const name = result.instance?.name || link.host
  const meta: InstanceMeta = {
    id: result.instance?.id || link.host,
    name,
    tag: tagForName(name),
    kind: "remote",
    baseUrl,
    host: link.host,
    https,
    scope: result.device?.access === "read" ? "read" : "decide",
    allowHttpDecisions: false,
    version: "",
    fingerprint: remoteFp,
    misses: 0,
  }
  return { ok: true, meta, token: result.token }
}
