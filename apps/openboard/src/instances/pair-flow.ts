import { ApiError, createApiClient, type PairExchangeBody, type PairExchangeResult, type PairIdentity } from "@openboard/api"
import { baseUrlForHost, normalizeFingerprint, type PairError, type PairLink } from "./pairing.ts"
import { tagForName, type InstanceMeta } from "./store.ts"

export type PairTransport = {
  identity?: (baseUrl: string) => Promise<PairIdentity>
  exchange: (baseUrl: string, body: PairExchangeBody) => Promise<PairExchangeResult>
  revokeSelf: (baseUrl: string, token: string) => Promise<unknown>
}

const defaultTransport: PairTransport = {
  identity: (baseUrl) => createApiClient({ baseUrl }).getPairIdentity(),
  exchange: (baseUrl, body) => createApiClient({ baseUrl }).pairExchange(body),
  revokeSelf: (baseUrl, token) => createApiClient({ baseUrl, token }).postRevokeSelf(),
}

export function mapPairError(error: unknown): PairError {
  if (error instanceof ApiError || (error instanceof Error && error.name === "ApiError")) {
    const status = "status" in error && typeof error.status === "number" ? error.status : undefined
    const msg = error.message.toLowerCase()
    if (msg.includes("expired")) return "expired"
    if (msg.includes("used")) return "used"
    if (status === 409 || msg.includes("fingerprint_mismatch")) return "fingerprint_mismatch"
    if (status === 429 || msg.includes("rate_limited")) return "locked"
    if (msg.includes("tls_required") || msg.includes("host")) return "host_not_allowed"
    if (status === 400 || status === 401 || status === 404) return "invalid"
  }
  return "unreachable"
}

export type PairIdentityResult =
  | { ok: true; id: string; name: string; fingerprint: string; https: boolean }
  | { ok: false; error: PairError }

export async function fetchPairIdentity(host: string, transport?: Pick<PairTransport, "identity">): Promise<PairIdentityResult> {
  const { baseUrl, https } = baseUrlForHost(host)
  const fn = transport?.identity ?? defaultTransport.identity!
  let info: PairIdentity
  try {
    info = await fn(baseUrl)
  } catch (error) {
    return { ok: false, error: mapPairError(error) }
  }
  const fp = normalizeFingerprint(info?.fingerprint)
  const id = typeof info?.id === "string" ? info.id.trim() : ""
  if (!id || id === "local" || fp.length !== 64) return { ok: false, error: "invalid" }
  const name = typeof info?.name === "string" && info.name.trim() ? info.name.trim() : host
  return { ok: true, id, name, fingerprint: fp, https }
}

export async function preflightPairLink(
  link: PairLink,
  transport?: Pick<PairTransport, "identity">,
): Promise<PairIdentityResult> {
  const preview = await fetchPairIdentity(link.host, transport)
  if (!preview.ok) return preview
  const expected = normalizeFingerprint(link.fingerprint)
  if (expected && preview.fingerprint !== expected) return { ok: false, error: "fingerprint_mismatch" }
  return preview
}

export function mapAddInstanceError(error?: string): PairError {
  const msg = (error ?? "").toLowerCase()
  if (msg.includes("fingerprint")) return "fingerprint_mismatch"
  if (msg.includes("invalid")) return "invalid"
  return "storage_failed"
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
  const expectedFp = normalizeFingerprint(link.fingerprint)
  if (expectedFp.length !== 64) return { ok: false, error: "fingerprint_mismatch" }
  const { baseUrl, https } = baseUrlForHost(link.host)
  const transport = opts.transport ?? defaultTransport
  let result: PairExchangeResult
  try {
    result = await transport.exchange(baseUrl, {
      code: link.code,
      device_name: opts.deviceName,
      platform: opts.platform,
      expected_fingerprint: expectedFp,
      ...(opts.browserOrigin ? { origin: opts.browserOrigin } : {}),
    })
  } catch (error) {
    return { ok: false, error: mapPairError(error) }
  }
  const remoteFp = normalizeFingerprint(result?.instance?.fingerprint)
  const token = typeof result?.token === "string" ? result.token.trim() : ""
  const id = typeof result?.instance?.id === "string" ? result.instance.id.trim() : ""
  const access = result?.device?.access
  if (!token || !id || id === "local" || (access !== "read" && access !== "decide") || remoteFp.length !== 64 || remoteFp !== expectedFp) {
    if (token) { try { await transport.revokeSelf(baseUrl, token) } catch { /* best-effort revoke */ } }
    return { ok: false, error: remoteFp.length !== 64 || remoteFp !== expectedFp ? "fingerprint_mismatch" : "invalid" }
  }
  const name = typeof result.instance?.name === "string" && result.instance.name.trim() ? result.instance.name.trim() : link.host
  const meta: InstanceMeta = {
    id,
    name,
    tag: tagForName(name),
    kind: "remote",
    baseUrl,
    host: link.host,
    https,
    scope: access,
    allowHttpDecisions: false,
    version: "",
    fingerprint: remoteFp,
    misses: 0,
  }
  return { ok: true, meta, token }
}
