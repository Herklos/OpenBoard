import assert from "node:assert/strict"
import { test } from "node:test"
import { ApiError } from "@openboard/api"
import { applyRemoteFailure, isAuthStop } from "../../../apps/openboard/src/instances/probe-helpers.ts"
import rootPkg from "../../../package.json" with { type: "json" }
import {
  APP_VERSION,
  canDecide,
  createUnverifiedClient,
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
  isValidPairHost,
  parsePairLink,
  showFingerprint,
} from "../../../apps/openboard/src/instances/pairing.ts"
import { executePairFlow, fetchPairIdentity } from "../../../apps/openboard/src/instances/pair-flow.ts"
import {
  addRemoteInstance,
  createRegistry,
  loadRegistry,
  reconcileSharedRemotes,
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
  assert.equal(showFingerprint("a1b2c3d4e5f6071899aabbcc"), "A1B2 C3D4 E5F6 0718")

  assert.equal(isValidPairHost("mac.tail.ts.net:3000"), true)
  assert.equal(isValidPairHost("[::1]:4173"), true)
  assert.equal(isValidPairHost("user@mac.tail.ts.net"), false)
  assert.equal(isValidPairHost("mac.tail.ts.net/path"), false)
  assert.equal(isValidPairHost("mac.tail.ts.net:99999"), false)

  const parsed = parsePairLink("openboard://pair?h=mac.tail.ts.net:3000&c=7kqm-4f2x&fp=a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233")
  assert.deepEqual(parsed, { host: "mac.tail.ts.net:3000", code: "7KQM4F2X", fingerprint: "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233" })
  const ipv6 = parsePairLink("openboard://pair?h=%5B%3A%3A1%5D%3A4173&c=7kqm-4f2x&fp=a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233")
  assert.deepEqual(ipv6, { host: "[::1]:4173", code: "7KQM4F2X", fingerprint: "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233" })
  assert.equal(parsePairLink("https://example.com"), null)
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net:3000&c=7kqm-4f2x&fp=a1b2c3d4e5f60718"), null)
  assert.equal(parsePairLink("openboard://pair?h=user@bad.host&c=7KQM4F2X&fp=a1b2c3d4e5f60718"), null)
  assert.ok(PAIR_ERROR.expired.copy.length > 0)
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

  // Confirmed expected fp fails closed and revokes when remote fingerprint is missing
  const missingRemoteFp = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233" },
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
  assert.deepEqual(missingRemoteFp, { ok: false, error: "fingerprint_mismatch" })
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
    { host: "127.0.0.1:4173", code: "7KQM4F2X", fingerprint: "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233" },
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
  const endedReg = {
    ...reg,
    items: reg.items.map((i) => i.id === "board-mac" ? { ...i, ended: "revoked" as const, status: "revoked" as const } : i),
    credentials: { ...reg.credentials, "board-mac": { ...reg.credentials["board-mac"]!, ended: "revoked" as const } },
  }
  saveRegistry(endedReg, storage, storage)
  const reloaded = loadRegistry("http://127.0.0.1:4173", storage, storage)
  assert.equal(reloaded.items.find((i) => i.id === "board-mac")?.status, "revoked")

  reg = switchActiveInstance(reg, "board-mac")
  reg = removeRemoteInstance(reg, "board-mac")
  assert.equal(reg.items.length, 1)
  assert.equal(reg.activeId, "local")
  assert.equal(reg.tokens["board-mac"], undefined)
})

test("fetchPairIdentity previews identity without redeeming code and executePairFlow rejects local id", async () => {
  const fp = "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233"
  const ok = await fetchPairIdentity("mac.tail.ts.net", {
    identity: async () => ({ id: "b9", name: "Studio", fingerprint: fp }),
  })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.id, "b9")
    assert.equal(ok.name, "Studio")
    assert.equal(showFingerprint(ok.fingerprint), "A1B2 C3D4 E5F6 0718")
  }
  const badLocal = await fetchPairIdentity("mac.tail.ts.net", {
    identity: async () => ({ id: "local", name: "Fake", fingerprint: fp }),
  })
  assert.deepEqual(badLocal, { ok: false, error: "invalid" })

  const revoked: string[] = []
  const rejected = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: fp.toUpperCase() },
    {
      platform: "web",
      deviceName: "Web",
      transport: {
        exchange: async () => ({
          token: "obd_bad_local",
          device: { id: "d1", name: "Web", platform: "web", access: "decide" },
          instance: { id: "local", name: "Spoof", fingerprint: fp },
        }),
        revokeSelf: async (_u, tok) => { revoked.push(tok) },
      },
    },
  )
  assert.deepEqual(rejected, { ok: false, error: "invalid" })
  assert.deepEqual(revoked, ["obd_bad_local"])
})

test("registry separates tokens from metadata storage, reserves local id, and guards removal by token", () => {
  const metaMap = new Map<string, string>()
  const tokMap = new Map<string, string>()
  const metaStore = { getItem: (k: string) => metaMap.get(k) ?? null, setItem: (k: string, v: string) => { metaMap.set(k, v) } }
  const tokStore = { getItem: (k: string) => tokMap.get(k) ?? null, setItem: (k: string, v: string) => { tokMap.set(k, v) } }

  let reg = createRegistry("")
  reg = addRemoteInstance(reg, { ...baseMeta(), id: "local" }, "obd_nope")
  assert.equal(reg.items.length, 1)

  reg = addRemoteInstance(reg, { ...baseMeta(), id: "b1", name: "Alpha" }, "obd_old")
  saveRegistry(reg, metaStore, tokStore)
  const rawMeta = [...metaMap.values()].join("")
  assert.equal(rawMeta.includes("obd_old"), false)
  const loaded = loadRegistry("", metaStore, tokStore)
  assert.equal(loaded.tokens["b1"], "obd_old")

  // Re-pair b1 with a new token; stale removal carrying old token must not delete b1
  const repaired = addRemoteInstance(loaded, { ...baseMeta(), id: "b1", name: "Alpha" }, "obd_new")
  const afterStale = removeRemoteInstance(repaired, "b1", "obd_old")
  assert.equal(afterStale.tokens["b1"], "obd_new")
  const afterMatch = removeRemoteInstance(afterStale, "b1", "obd_new")
  assert.equal(afterMatch.tokens["b1"], undefined)
})

test("executePairFlow requires a confirmed 64-hex fingerprint before sending code", async () => {
  let called = false
  const res = await executePairFlow(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: "" },
    {
      platform: "web",
      deviceName: "Web",
      transport: {
        exchange: async () => { called = true; throw new Error("should not call") },
        revokeSelf: async () => {},
      },
    },
  )
  assert.deepEqual(res, { ok: false, error: "fingerprint_mismatch" })
  assert.equal(called, false)
})

test("multi-tab saveRegistry merges shared metadata without erasing another tab's board", () => {
  const shared = new Map<string, string>()
  const tab1Tok = new Map<string, string>()
  const tab2Tok = new Map<string, string>()
  const sharedStore = { getItem: (k: string) => shared.get(k) ?? null, setItem: (k: string, v: string) => { shared.set(k, v) } }
  const t1 = { getItem: (k: string) => tab1Tok.get(k) ?? null, setItem: (k: string, v: string) => { tab1Tok.set(k, v) } }
  const t2 = { getItem: (k: string) => tab2Tok.get(k) ?? null, setItem: (k: string, v: string) => { tab2Tok.set(k, v) } }

  let reg1 = addRemoteInstance(createRegistry(""), { ...baseMeta(), id: "b1", name: "One" }, "obd_1")
  saveRegistry(reg1, sharedStore, t1, { upsertId: "b1" })
  let reg2 = addRemoteInstance(createRegistry(""), { ...baseMeta(), id: "b2", name: "Two" }, "obd_2")
  saveRegistry(reg2, sharedStore, t2, { upsertId: "b2" })

  // Tab 1 switches active board; must not erase b2 from shared metadata
  reg1 = switchActiveInstance(reg1, "local")
  saveRegistry(reg1, sharedStore, t1)
  const loadedByTab2 = loadRegistry("", sharedStore, t2)
  assert.deepEqual(loadedByTab2.items.map((i) => i.id).sort(), ["b1", "b2", "local"])
  assert.equal(loadedByTab2.activeId, "b2")
})

test("credential binds baseUrl/fingerprint and isolates terminal status per tab", () => {
  const shared = new Map<string, string>()
  const tab1Tok = new Map<string, string>()
  const tab2Tok = new Map<string, string>()
  const sharedStore = { getItem: (k: string) => shared.get(k) ?? null, setItem: (k: string, v: string) => { shared.set(k, v) } }
  const t1 = { getItem: (k: string) => tab1Tok.get(k) ?? null, setItem: (k: string, v: string) => { tab1Tok.set(k, v) } }
  const t2 = { getItem: (k: string) => tab2Tok.get(k) ?? null, setItem: (k: string, v: string) => { tab2Tok.set(k, v) } }

  const fp = "A1B2C3D4E5F60718DEADBEEF00112233445566778899AABBCCDDEEFF00112233"
  const meta = { ...baseMeta(), id: "b1", name: "Alpha", baseUrl: "https://mac.tail.ts.net", fingerprint: fp }
  const r1 = addRemoteInstance(createRegistry(""), meta, "obd_tab1")
  const r2 = addRemoteInstance(createRegistry(""), meta, "obd_tab2")
  saveRegistry(r1, sharedStore, t1, { upsertId: "b1" })
  saveRegistry(r2, sharedStore, t2, { upsertId: "b1" })

  // Mark tab 1 revoked (session-only); tab 2 must remain unaffected
  const r1Revoked = { ...r1, credentials: { ...r1.credentials, b1: { ...r1.credentials.b1!, ended: "revoked" as const } } }
  saveRegistry(r1Revoked, sharedStore, t1, { skipShared: true })
  const load1 = loadRegistry("", sharedStore, t1)
  const load2 = loadRegistry("", sharedStore, t2)
  assert.equal(load1.items.find((i) => i.id === "b1")?.status, "revoked")
  assert.equal(load2.items.find((i) => i.id === "b1")?.status, "connecting")
  assert.equal(load2.tokens["b1"], "obd_tab2")

  // Pairing via a second hostname in another tab (or tampered shared URL) must keep tab 2 bound to its own credential URL without expiring it
  sharedStore.setItem("ob.instances.v1", JSON.stringify({ remotes: [{ ...meta, baseUrl: "https://second-host.example", host: "second-host.example" }] }))
  const reconciled2 = reconcileSharedRemotes(r2, sharedStore)
  assert.equal(reconciled2.tokens["b1"], "obd_tab2")
  assert.equal(reconciled2.items.find((i) => i.id === "b1")?.baseUrl, "https://mac.tail.ts.net")
  assert.equal(reconciled2.items.find((i) => i.id === "b1")?.status, "connecting")
  const loadSecond = loadRegistry("", sharedStore, t2)
  assert.equal(loadSecond.tokens["b1"], "obd_tab2")
  assert.equal(loadSecond.items.find((i) => i.id === "b1")?.baseUrl, "https://mac.tail.ts.net")
  assert.equal(loadSecond.items.find((i) => i.id === "b1")?.status, "connecting")
  // Mismatched fingerprint in shared metadata still expires tab 2
  sharedStore.setItem("ob.instances.v1", JSON.stringify({ remotes: [{ ...meta, fingerprint: "f".repeat(64) }] }))
  const loadWrongFp = loadRegistry("", sharedStore, t2)
  assert.equal(loadWrongFp.tokens["b1"], undefined)
  assert.equal(loadWrongFp.items.find((i) => i.id === "b1")?.status, "expired")
})

test("failed initial probe (404, 429, generic 403) never marks board connected or stops retries", () => {
  const reg = addRemoteInstance(createRegistry(""), { ...baseMeta(), id: "b1", https: true, scope: "decide" }, "obd_tok")
  for (const err of [
    new ApiError("not_found", false, "not found", 404),
    new ApiError("rate_limited", true, "slow down", 429),
    new ApiError("forbidden", false, "proxy denied", 403),
    new ApiError("unauthorized", false, "generic 401", 401),
  ]) {
    assert.equal(isAuthStop(err), false)
    const { next } = applyRemoteFailure(reg, "b1", err, "0.13.0")
    const item = next.items.find((i) => i.id === "b1")!
    assert.equal(item.status, "reconnecting")
    assert.equal(item.misses, 1)
    assert.equal(item.scope, "decide")
  }
})

test("removing a board in one tab keeps independently paired tabs connected on reconcile and reload", () => {
  const shared = new Map<string, string>()
  const tab1Tok = new Map<string, string>()
  const tab2Tok = new Map<string, string>()
  const sharedStore = { getItem: (k: string) => shared.get(k) ?? null, setItem: (k: string, v: string) => { shared.set(k, v) } }
  const t1 = { getItem: (k: string) => tab1Tok.get(k) ?? null, setItem: (k: string, v: string) => { tab1Tok.set(k, v) } }
  const t2 = { getItem: (k: string) => tab2Tok.get(k) ?? null, setItem: (k: string, v: string) => { tab2Tok.set(k, v) } }

  const fp = "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233"
  const meta = { ...baseMeta(), id: "b1", name: "Alpha", baseUrl: "https://mac.tail.ts.net", fingerprint: fp }
  const r1 = addRemoteInstance(createRegistry(""), meta, "obd_tab1")
  const r2 = addRemoteInstance(createRegistry(""), meta, "obd_tab2")
  saveRegistry(r1, sharedStore, t1, { upsertId: "b1", strictTokens: true })
  saveRegistry(r2, sharedStore, t2, { upsertId: "b1", strictTokens: true })

  // Tab 1 removes b1
  const r1Removed = removeRemoteInstance(r1, "b1", "obd_tab1")
  saveRegistry(r1Removed, sharedStore, t1, { removeId: "b1" })

  // Tab 2 reconciles storage event and reloads: b1 must remain intact with obd_tab2
  const reconciled = reconcileSharedRemotes(r2, sharedStore)
  assert.equal(reconciled.tokens["b1"], "obd_tab2")
  assert.equal(reconciled.items.find((i) => i.id === "b1")?.status, "connecting")
  const reloaded2 = loadRegistry("", sharedStore, t2)
  assert.equal(reloaded2.tokens["b1"], "obd_tab2")
  assert.equal(reloaded2.items.find((i) => i.id === "b1")?.status, "connecting")
  const reloaded1 = loadRegistry("", sharedStore, t1)
  assert.equal(reloaded1.items.some((i) => i.id === "b1"), false)
})

test("strictTokens requires both stores to succeed and rolls back shared metadata on token failure", async () => {
  const shared = new Map<string, string>()
  const sharedStore = { getItem: (k: string) => shared.get(k) ?? null, setItem: (k: string, v: string) => { shared.set(k, v) } }
  const failingStore = { getItem: () => null, setItem: () => { throw new Error("quota") } }
  const reg = addRemoteInstance(createRegistry(""), { ...baseMeta(), id: "b1" }, "obd_tok")

  assert.throws(() => saveRegistry(reg, null, sharedStore, { upsertId: "b1", strictTokens: true }))
  assert.throws(() => saveRegistry(reg, sharedStore, null, { upsertId: "b1", strictTokens: true }))
  assert.throws(() => saveRegistry(reg, failingStore, sharedStore, { upsertId: "b1", strictTokens: true }))
  assert.throws(() => saveRegistry(reg, sharedStore, failingStore, { upsertId: "b1", strictTokens: true }))
  assert.equal(JSON.parse(shared.get("ob.instances.v1") ?? '{"remotes":[]}').remotes.length, 0)

  const unverified = createUnverifiedClient("https://evil.example")
  await assert.rejects(() => unverified.getHealth(), /not verified/)
})

test("strictTokens rolls back both credential keys when active-id write fails during re-pair", () => {
  const shared = new Map<string, string>()
  const tok = new Map<string, string>()
  const sharedStore = { getItem: (k: string) => shared.get(k) ?? null, setItem: (k: string, v: string) => { shared.set(k, v) } }
  let failActive = false
  const tokStore = {
    getItem: (k: string) => tok.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (failActive && k === "ob.active.instance.v1") throw new Error("quota")
      tok.set(k, v)
    },
  }
  const initial = addRemoteInstance(createRegistry(""), { ...baseMeta(), id: "b1", name: "Alpha" }, "obd_old")
  saveRegistry(initial, sharedStore, tokStore, { upsertId: "b1", strictTokens: true })

  failActive = true
  const repaired = addRemoteInstance(initial, { ...baseMeta(), id: "b1", name: "Alpha" }, "obd_new")
  assert.throws(() => saveRegistry(repaired, sharedStore, tokStore, { upsertId: "b1", strictTokens: true }))

  failActive = false
  const reloaded = loadRegistry("", sharedStore, tokStore)
  assert.equal(reloaded.tokens["b1"], "obd_old")
  assert.equal(reloaded.activeId, "b1")
})

test("applyInstanceProbe preserves decide scope on read-only server and tracks serverCanDecide", async () => {
  const { applyInstanceProbe, isMissingEndpointError } = await import("../../../apps/openboard/src/instances/probe-helpers.ts")
  const { ApiError } = await import("../../../packages/api/src/index.ts")
  const reg = addRemoteInstance(createRegistry(""), {
    id: "rem-ro",
    name: "RO Server",
    tag: "RS",
    kind: "remote",
    baseUrl: "https://ro.example.com",
    host: "ro.example.com",
    https: true,
    scope: "decide",
    allowHttpDecisions: false,
    version: "0.13.0",
    fingerprint: "a".repeat(64),
    misses: 0,
  }, "obd_tok")
  const next = applyInstanceProbe(reg, "rem-ro", "remote", {
    id: "rem-ro",
    name: "RO Server",
    version: "0.13.0",
    fingerprint: "a".repeat(64),
    capabilities: { write: false, decide: false, http_decisions: false, remote_hosts: true, pairing: true, device_tokens: true, notifications: false },
  }, "0.13.0", "decide")
  const item = next.items.find((i) => i.id === "rem-ro")!
  assert.equal(item.scope, "decide")
  assert.equal(item.status, "connected")
  assert.equal(item.serverCanDecide, false)

  assert.equal(isMissingEndpointError(new ApiError("http", false, "Not found", 404)), true)
  assert.equal(isMissingEndpointError(new ApiError("http", false, "Method not allowed", 405)), true)
  assert.equal(isMissingEndpointError(new ApiError("http", false, "Not implemented", 501)), true)
  assert.equal(isMissingEndpointError(new ApiError("http", false, "Server error", 500)), false)
  assert.equal(isMissingEndpointError(new ApiError("unauthorized", false, "Unauthorized", 401)), false)
})
