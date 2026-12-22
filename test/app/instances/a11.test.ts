import assert from "node:assert/strict"
import { test } from "node:test"
import { ApiError } from "@openboard/api"
import rootPkg from "../../../package.json" with { type: "json" }
import {
  APP_VERSION,
  canDecide,
  nextTryMs,
  onFailure,
  showsData,
  stateOf,
  statusBadge,
  type InstanceMeta,
  type InstanceStatus,
} from "../../../apps/openboard/src/instances/store.ts"
import {
  CODE_LENGTH,
  PAIR_ERROR,
  formatCode,
  isSameOrigin,
  isValidPairHost,
  parsePairLink,
  showFingerprint,
} from "../../../apps/openboard/src/instances/pairing.ts"
import { executePairFlow } from "../../../apps/openboard/src/instances/pair-flow.ts"
import {
  addRemoteInstance,
  createRegistry,
  loadRegistry,
  removeRemoteInstance,
  saveRegistry,
  switchActiveInstance,
} from "../../../apps/openboard/src/instances/registry.ts"

const baseMeta = (over: Partial<InstanceMeta> = {}): InstanceMeta => ({
  id: "inst-1",
  name: "Mac mini",
  tag: "MM",
  kind: "remote",
  baseUrl: "https://mac.tail.ts.net",
  host: "mac.tail.ts.net",
  https: true,
  scope: "decide",
  allowHttpDecisions: false,
  version: "0.13.0",
  misses: 0,
  ...over,
})

test("stateOf resolves all 8 instance states with documented precedence", () => {
  assert.equal(stateOf(baseMeta(), "0.13.1"), "connected")
  assert.equal(stateOf(baseMeta({ misses: 1 }), "0.13.0"), "reconnecting")
  assert.equal(stateOf(baseMeta({ misses: 4 }), "0.13.0"), "unreachable")
  assert.equal(stateOf(baseMeta({ https: false }), "0.13.0"), "read_only_http")
  assert.equal(stateOf(baseMeta({ https: false, allowHttpDecisions: true }), "0.13.0"), "connected")
  assert.equal(stateOf(baseMeta({ scope: "read" }), "0.13.0"), "read_only_scope")
  assert.equal(stateOf(baseMeta({ ended: "revoked", misses: 5 }), "0.13.0"), "revoked")
  assert.equal(stateOf(baseMeta({ ended: "expired", version: "0.11.0" }), "0.13.0"), "expired")
  assert.equal(APP_VERSION, rootPkg.version)
  assert.ok(APP_VERSION.length > 0 && APP_VERSION !== "dev")
  assert.equal(stateOf(baseMeta({ version: rootPkg.version }), APP_VERSION), "connected")
  assert.equal(stateOf(baseMeta({ version: "0.12.6", https: false }), "0.13.0"), "version_mismatch")
  assert.equal(stateOf(baseMeta({ kind: "local", https: false, scope: "read" }), "0.13.0"), "connected")
})

test("canDecide, showsData, nextTryMs, onFailure and statusBadge cover all 8 states", () => {
  const all: InstanceStatus[] = [
    "connected", "reconnecting", "unreachable", "read_only_http",
    "read_only_scope", "revoked", "expired", "version_mismatch",
  ]
  for (const status of all) {
    const badge = statusBadge(status)
    assert.ok(badge.label.length > 0)
    assert.ok(badge.glyph.length > 0)
    assert.equal(canDecide(status), status === "connected")
    assert.equal(showsData(status), status !== "revoked" && status !== "expired")
  }
  assert.equal(nextTryMs(baseMeta({ misses: 0 })), 30_000)
  assert.equal(nextTryMs(baseMeta({ misses: 1 })), 2_000)
  assert.equal(nextTryMs(baseMeta({ misses: 2 })), 8_000)
  assert.equal(nextTryMs(baseMeta({ misses: 3 })), 20_000)
  assert.equal(nextTryMs(baseMeta({ misses: 4 })), 60_000)
  assert.equal(nextTryMs(baseMeta({ ended: "revoked" })), null)

  assert.equal(onFailure(baseMeta(), 401, "revoked").ended, "revoked")
  assert.equal(onFailure(baseMeta(), 401, "expired").ended, "expired")
  assert.equal(onFailure(baseMeta(), 401, "device_revoked").ended, "revoked")
  assert.equal(onFailure(baseMeta(), 401, "device_expired").ended, "expired")
  assert.equal(onFailure(baseMeta(), 403, "scope").scope, "read")
  assert.equal(onFailure(baseMeta(), 403, "scope_read").scope, "read")
  assert.equal(onFailure(baseMeta(), 0).misses, 1)
})

test("pairing helpers validate hostnames/IPv6, format codes, parse links, and format fingerprints", () => {
  assert.equal(CODE_LENGTH, 8)
  assert.equal(formatCode("7kqm4f2x"), "7KQM-4F2X")
  assert.equal(formatCode("01ilo7kqm4f2x99"), "7KQM-4F2X")
  assert.equal(showFingerprint("a1b2c3d4e5f6071899aabbcc"), "A1B2 C3D4 E5F6 0718 99AA BBCC")

  assert.equal(isValidPairHost("mac.tail.ts.net:3000"), true)
  assert.equal(isValidPairHost("[::1]:4173"), true)
  assert.equal(isValidPairHost("user@mac.tail.ts.net"), false)
  assert.equal(isValidPairHost("mac.tail.ts.net/path"), false)
  assert.equal(isValidPairHost("mac.tail.ts.net:99999"), false)
  assert.equal(isSameOrigin("https://mac.tail.ts.net", "https://Mac.Tail.Ts.Net:443"), true)
  assert.equal(isSameOrigin("http://127.0.0.1", "http://127.0.0.1:80"), true)
  assert.equal(isSameOrigin("https://a.ts.net", "https://b.ts.net"), false)

  const parsed = parsePairLink("openboard://pair?h=mac.tail.ts.net:3000&c=7kqm-4f2x&fp=a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233")
  assert.deepEqual(parsed, { host: "mac.tail.ts.net:3000", code: "7KQM4F2X", fingerprint: "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233" })
  const ipv6 = parsePairLink("openboard://pair?h=%5B%3A%3A1%5D%3A4173&c=7kqm-4f2x&fp=a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233")
  assert.deepEqual(ipv6, { host: "[::1]:4173", code: "7KQM4F2X", fingerprint: "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233" })
  assert.equal(parsePairLink("https://example.com"), null)
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net:3000&c=7kqm-4f2x&fp=a1b2c3d4e5f60718"), null)
  assert.equal(parsePairLink("openboard://pair?h=user@bad.host&c=7KQM4F2X&fp=a1b2c3d4e5f60718"), null)
  assert.ok(PAIR_ERROR.expired.copy.length > 0)
  assert.ok(PAIR_ERROR.cross_origin.copy.length > 0)
})

test("executePairFlow enforces fail-closed fingerprint binding, revokes on mismatch, and supports cross-origin web pair", async () => {
  const revoked: string[] = []
  const okRes = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233" },
    {
      platform: "ios",
      deviceName: "Phone",
      transport: {
        exchange: async () => ({
          token: "obd_tok1",
          device: { id: "d1", name: "Phone", platform: "ios", access: "decide" },
          instance: { id: "b1", name: "Fiance", fingerprint: "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233" },
        }),
        revokeSelf: async (_u, tok) => { revoked.push(tok) },
      },
    },
  )
  assert.equal(okRes.ok, true)
  if (okRes.ok) {
    assert.equal(okRes.meta.name, "Fiance")
    assert.equal(okRes.token, "obd_tok1")
  }

  // Empty remote fingerprint fails closed and revokes token
  const missingFp = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233" },
    {
      platform: "ios",
      deviceName: "Phone",
      transport: {
        exchange: async () => ({
          token: "obd_tok2",
          device: { id: "d2", name: "Phone", platform: "ios", access: "decide" },
          instance: { id: "b1", name: "Fiance", fingerprint: "" },
        }),
        revokeSelf: async (_u, tok) => { revoked.push(tok) },
      },
    },
  )
  assert.deepEqual(missingFp, { ok: false, error: "fingerprint_mismatch" })
  assert.deepEqual(revoked, ["obd_tok2"])

  // Manual host+code without link fp still fails closed when remote fingerprint is missing
  const manualMissingFp = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: "" },
    {
      platform: "ios",
      deviceName: "Phone",
      transport: {
        exchange: async () => ({
          token: "obd_tok3",
          device: { id: "d3", name: "Phone", platform: "ios", access: "decide" },
          instance: { id: "b1", name: "Fiance", fingerprint: "" },
        }),
        revokeSelf: async (_u, tok) => { revoked.push(tok) },
      },
    },
  )
  assert.deepEqual(manualMissingFp, { ok: false, error: "fingerprint_mismatch" })
  assert.deepEqual(revoked, ["obd_tok2", "obd_tok3"])

  // Full fingerprint mismatch after the first 16 chars fails closed and revokes
  const tailMismatch = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233" },
    {
      platform: "ios",
      deviceName: "Phone",
      transport: {
        exchange: async () => ({
          token: "obd_tok4",
          device: { id: "d4", name: "Phone", platform: "ios", access: "decide" },
          instance: { id: "b1", name: "Fiance", fingerprint: "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112234" },
        }),
        revokeSelf: async (_u, tok) => { revoked.push(tok) },
      },
    },
  )
  assert.deepEqual(tailMismatch, { ok: false, error: "fingerprint_mismatch" })
  assert.deepEqual(revoked, ["obd_tok2", "obd_tok3", "obd_tok4"])

  // Cross-origin browser pairing succeeds and binds the browser origin for per-origin CORS
  let sentOrigin: string | undefined
  const crossOrigin = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233" },
    {
      platform: "web",
      deviceName: "OpenBoard Web",
      browserOrigin: "http://127.0.0.1:4173",
      transport: {
        exchange: async (_url, body) => {
          sentOrigin = body.origin
          return {
            token: "obd_tok_cross",
            device: { id: "d-cross", name: "OpenBoard Web", platform: "web", access: "decide" },
            instance: { id: "b-remote", name: "RemoteBoard", fingerprint: "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233" },
          }
        },
        revokeSelf: async () => {},
      },
    },
  )
  assert.equal(crossOrigin.ok, true)
  assert.equal(sentOrigin, "http://127.0.0.1:4173")

  // Rate-limited error maps to locked
  const locked = await executePairFlow(
    { host: "127.0.0.1:4173", code: "7KQM4F2X", fingerprint: "" },
    {
      platform: "web",
      deviceName: "OpenBoard Web",
      browserOrigin: "http://127.0.0.1:4173",
      transport: {
        exchange: async () => { throw new ApiError("http", false, "rate_limited", 429) },
        revokeSelf: async () => {},
      },
    },
  )
  assert.deepEqual(locked, { ok: false, error: "locked" })
})

test("multi-instance registry adds, switches, persists ended status across reload, and removes remote boards", () => {
  let reg = createRegistry("http://127.0.0.1:4173")
  assert.equal(reg.activeId, "local")
  assert.equal(reg.items.length, 1)

  const remote = baseMeta({ id: "board-mac", name: "Fiance", host: "mac.tail.ts.net" })
  reg = addRemoteInstance(reg, remote, "tok-secret")
  assert.equal(reg.items.length, 2)
  assert.equal(reg.activeId, "board-mac")
  assert.equal(reg.tokens["board-mac"], "tok-secret")

  reg = switchActiveInstance(reg, "local")
  assert.equal(reg.activeId, "local")

  const mem = new Map<string, string>()
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) } }
  const endedReg = { ...reg, items: reg.items.map((i) => i.id === "board-mac" ? { ...i, ended: "revoked" as const, status: "revoked" as const } : i) }
  saveRegistry(endedReg, storage)
  const reloaded = loadRegistry("http://127.0.0.1:4173", storage)
  assert.equal(reloaded.items.find((i) => i.id === "board-mac")?.status, "revoked")

  reg = switchActiveInstance(reg, "board-mac")
  reg = removeRemoteInstance(reg, "board-mac")
  assert.equal(reg.items.length, 1)
  assert.equal(reg.activeId, "local")
  assert.equal(reg.tokens["board-mac"], undefined)
})
