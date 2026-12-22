import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  buildPairRoute,
  parsePairRouteParams,
  parseQrPairPayload,
} from "../../../apps/openboard/src/pair/pair-link.ts"
import { parsePairLink } from "../../../apps/openboard/src/instances/pairing.ts"
import {
  createSecureTokenStore,
  secureTokenKey,
  type SecureStoreAdapter,
} from "../../../apps/openboard/src/auth/token-store-core.ts"
import {
  addRemoteInstance,
  createRegistry,
  loadRegistry,
  saveRegistry,
  type MinimalStorage,
} from "../../../apps/openboard/src/instances/registry.ts"
import type { InstanceMeta } from "../../../apps/openboard/src/instances/store.ts"

const ROOT = join(import.meta.dirname, "../../..")
const FP = "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233"
const FP_UPPER = FP.toUpperCase()

const memoryKv = (): { kv: MinimalStorage; data: Map<string, string> } => {
  const data = new Map<string, string>()
  return {
    data,
    kv: {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => { data.set(k, v) },
    },
  }
}

const memorySecureStore = (): { adapter: SecureStoreAdapter; store: Map<string, string> } => {
  const store = new Map<string, string>()
  return {
    store,
    adapter: {
      getItemAsync: async (key) => {
        assert.match(key, /^[A-Za-z0-9._-]+$/, `invalid SecureStore key: ${key}`)
        return store.get(key) ?? null
      },
      setItemAsync: async (key, value) => {
        assert.match(key, /^[A-Za-z0-9._-]+$/, `invalid SecureStore key: ${key}`)
        store.set(key, value)
      },
      deleteItemAsync: async (key) => {
        assert.match(key, /^[A-Za-z0-9._-]+$/, `invalid SecureStore key: ${key}`)
        store.delete(key)
      },
    },
  }
}

const remoteMeta: InstanceMeta = {
  id: "inst:mac/mini",
  name: "Mac mini",
  tag: "MM",
  kind: "remote",
  baseUrl: "https://mac.tail.ts.net",
  host: "mac.tail.ts.net",
  https: true,
  scope: "decide",
  allowHttpDecisions: false,
  version: "0.13.0",
  fingerprint: FP_UPPER,
  misses: 0,
}

test("openboard://pair deep link and QR payload share single parser and refuse tokens in URL", () => {
  const dashed = `openboard://pair?h=mac.tail.ts.net:4173&c=7KQM-4F2X&fp=${FP}`
  const plain = `openboard://pair?h=mac.tail.ts.net:4173&c=7kqm4f2x&fp=${FP}`
  const expected = { host: "mac.tail.ts.net:4173", code: "7KQM4F2X", fingerprint: FP_UPPER }

  assert.deepEqual(parsePairLink(dashed), expected)
  assert.deepEqual(parsePairLink(plain), expected)
  assert.deepEqual(parseQrPairPayload(dashed), expected)
  assert.deepEqual(parseQrPairPayload(plain), expected)

  assert.equal(parsePairLink(`https://mac.tail.ts.net/pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=${FP}`), null)
  assert.equal(parsePairLink(`openboard://pair?h=&c=7KQM-4F2X&fp=${FP}`), null)
  assert.equal(parsePairLink(`openboard://pair?h=mac.tail.ts.net&c=SHORT&fp=${FP}`), null)
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=1234"), null)
  assert.equal(parseQrPairPayload("https://example.com"), null)

  assert.equal(parsePairLink(`${dashed}&t=obd_secret`), null)
  assert.equal(parsePairLink(`${dashed}&token=obd_secret`), null)
  assert.equal(parsePairLink(`${dashed}&access_token=obd_secret`), null)
  assert.equal(parsePairLink(`${dashed}&auth=obd_secret`), null)
  assert.equal(parsePairLink(`${dashed}&bearer=obd_secret`), null)
  assert.equal(parsePairLink(`${dashed}#t=obd_secret`), null)
  assert.equal(parseQrPairPayload(`${dashed}&token=obd_secret`), null)
})

test("pair route params validate deep links and refuse token parameters", () => {
  const link = parsePairRouteParams({ h: "mac.tail.ts.net:4173", c: "7KQM-4F2X", fp: FP })
  assert.deepEqual(link, { host: "mac.tail.ts.net:4173", code: "7KQM4F2X", fingerprint: FP_UPPER })

  const fromArray = parsePairRouteParams({ h: ["127.0.0.1:4173"], c: ["7kqm4f2x"], fp: [FP] })
  assert.deepEqual(fromArray, { host: "127.0.0.1:4173", code: "7KQM4F2X", fingerprint: FP_UPPER })

  assert.equal(parsePairRouteParams({ h: "mac.tail.ts.net", c: "7KQM-4F2X", fp: FP, t: "secret" }), null)
  assert.equal(parsePairRouteParams({ h: "mac.tail.ts.net", c: "7KQM-4F2X", fp: FP, token: "secret" }), null)
  assert.equal(parsePairRouteParams({ h: "user@bad", c: "7KQM-4F2X", fp: FP }), null)

  const route = buildPairRoute(link!)
  assert.ok(route.startsWith("/pair?"))
  assert.ok(!route.includes("token=") && !route.includes("&t="))
  const parsedBack = parsePairLink(`openboard:/${route}`)
  assert.deepEqual(parsedBack, link)
})

test("native SecureStore token store stores, reads, deletes per-instance tokens without leaking to KV storage", async () => {
  const { adapter, store } = memorySecureStore()
  const tokenStore = createSecureTokenStore(adapter)

  const k1 = secureTokenKey("inst:mac/mini")
  const k2 = secureTokenKey("inst_mac_mini")
  assert.notEqual(k1, k2)
  assert.match(k1, /^[A-Za-z0-9._-]+$/)

  await tokenStore.set("inst:mac/mini", "obd_secret_token_123")
  assert.equal(await tokenStore.get("inst:mac/mini"), "obd_secret_token_123")
  assert.equal(await tokenStore.get("missing"), null)
  assert.equal(store.size, 1)

  const loaded = await tokenStore.loadAll(["inst:mac/mini", "missing"])
  assert.deepEqual(loaded, { "inst:mac/mini": "obd_secret_token_123" })

  await tokenStore.remove("inst:mac/mini")
  assert.equal(await tokenStore.get("inst:mac/mini"), null)
  assert.equal(store.size, 0)

  await tokenStore.set("inst:mac/mini", "obd_secret_token_456")
  await tokenStore.set("inst:mac/mini", "")
  assert.equal(store.size, 0)

  const { kv, data } = memoryKv()
  const reg = addRemoteInstance(createRegistry(""), remoteMeta, "obd_never_in_kv")
  saveRegistry(reg, kv, { persistTokens: false })
  const raw = [...data.values()].join("\n")
  assert.ok(!raw.includes("obd_never_in_kv"), "token must never leak into KV storage")
  const reloaded = loadRegistry("", kv)
  assert.equal(reloaded.tokens[remoteMeta.id], undefined)
  assert.equal(reloaded.items.some((i) => i.id === remoteMeta.id), true)
})

test("Expo native config is prebuild-ready for local builds and web modules do not import native-only packages", () => {
  const appJson = JSON.parse(readFileSync(join(ROOT, "apps/openboard/app.json"), "utf8")) as {
    expo: {
      scheme?: string
      ios?: { bundleIdentifier?: string; infoPlist?: Record<string, string> }
      android?: { package?: string; permissions?: string[] }
      plugins?: unknown[]
    }
  }
  assert.equal(appJson.expo.scheme, "openboard")
  assert.ok(appJson.expo.ios?.bundleIdentifier)
  assert.ok(appJson.expo.ios?.infoPlist?.NSCameraUsageDescription)
  assert.ok(appJson.expo.android?.package)
  assert.ok(appJson.expo.android?.permissions?.includes("android.permission.CAMERA"))
  const pluginNames = (appJson.expo.plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p))
  assert.ok(pluginNames.includes("expo-router"))
  assert.ok(pluginNames.includes("expo-secure-store"))
  assert.ok(pluginNames.includes("expo-camera"))

  const appPkg = JSON.parse(readFileSync(join(ROOT, "apps/openboard/package.json"), "utf8")) as {
    dependencies: Record<string, string>
    scripts: Record<string, string>
  }
  assert.ok(appPkg.dependencies["expo-secure-store"])
  assert.ok(appPkg.dependencies["expo-camera"])
  assert.ok(appPkg.scripts.prebuild?.includes("expo prebuild"))
  assert.ok(appPkg.scripts["run:ios"]?.includes("expo run:ios"))
  assert.ok(appPkg.scripts["run:android"]?.includes("expo run:android"))

  const gitignore = readFileSync(join(ROOT, ".gitignore"), "utf8")
  assert.ok(gitignore.includes("apps/openboard/ios/"))
  assert.ok(gitignore.includes("apps/openboard/android/"))

  const webTokenStore = readFileSync(join(ROOT, "apps/openboard/src/auth/token-store.ts"), "utf8")
  const webQrScanner = readFileSync(join(ROOT, "apps/openboard/src/pair/QrScanner.tsx"), "utf8")
  assert.ok(!webTokenStore.includes("expo-secure-store"))
  assert.ok(!webQrScanner.includes("expo-camera"))
})

test("native token migration copies legacy KV tokens into SecureStore before scrubbing KV and propagates write failures", async () => {
  const { hydrateAndMigrateNativeTokens } = await import("../../../apps/openboard/src/auth/token-store-core.ts")
  const { adapter, store } = memorySecureStore()
  const tokenStore = createSecureTokenStore(adapter)
  const { kv, data } = memoryKv()

  const legacyReg = addRemoteInstance(createRegistry(""), remoteMeta, "obd_legacy_token")
  saveRegistry(legacyReg, kv, { persistTokens: true })
  assert.ok([...data.values()].join("\n").includes("obd_legacy_token"))

  const loaded = loadRegistry("", kv)
  let scrubbed = false
  const migrated = await hydrateAndMigrateNativeTokens(loaded, tokenStore, () => {
    scrubbed = true
    saveRegistry(loaded, kv, { persistTokens: false })
  })
  assert.equal(migrated.migrated, true)
  assert.equal(scrubbed, true)
  assert.equal(migrated.tokens[remoteMeta.id], "obd_legacy_token")
  assert.equal(await tokenStore.get(remoteMeta.id), "obd_legacy_token")
  assert.ok(![...data.values()].join("\n").includes("obd_legacy_token"), "KV scrubbed after SecureStore migration")

  const failingStore = createSecureTokenStore({
    getItemAsync: async () => null,
    setItemAsync: async () => { throw new Error("Keychain locked") },
    deleteItemAsync: async () => { throw new Error("Keychain locked") },
  })
  await assert.rejects(() => failingStore.set(remoteMeta.id, "obd_fail"), /Keychain locked/)
  await assert.rejects(() => failingStore.remove(remoteMeta.id), /Keychain locked/)

  let scrubbedOnFail = false
  const failedMig = await hydrateAndMigrateNativeTokens(loaded, failingStore, () => { scrubbedOnFail = true })
  assert.equal(failedMig.migrated, false)
  assert.equal(scrubbedOnFail, false, "KV must NOT be scrubbed if SecureStore migration failed")
  assert.equal(store.size, 1)
})

test("pairLinkKey is stable across distinct object instances with identical params", async () => {
  const { pairLinkKey } = await import("../../../apps/openboard/src/pair/pair-link.ts")
  const a = parsePairRouteParams({ h: "mac.tail.ts.net:4173", c: "7KQM-4F2X", fp: FP })
  const b = parsePairRouteParams({ h: "mac.tail.ts.net:4173", c: "7kqm4f2x", fp: FP_UPPER })
  assert.notEqual(a, b)
  assert.equal(pairLinkKey(a), pairLinkKey(b))
  assert.equal(pairLinkKey(null), "")
})

test("hydrateAndMigrateNativeTokens reports SecureStore read failures for retry and prefers SecureStore over stale KV", async () => {
  const { hydrateAndMigrateNativeTokens } = await import("../../../apps/openboard/src/auth/token-store-core.ts")
  const { adapter } = memorySecureStore()
  const tokenStore = createSecureTokenStore(adapter)
  await tokenStore.set(remoteMeta.id, "obd_keychain_wins")

  const loaded = { items: [remoteMeta], tokens: { [remoteMeta.id]: "obd_stale_kv" } }
  let scrubbed = false
  const res = await hydrateAndMigrateNativeTokens(loaded, tokenStore, () => { scrubbed = true })
  assert.equal(res.migrated, true)
  assert.deepEqual(res.failedIds, [])
  assert.equal(res.tokens[remoteMeta.id], "obd_keychain_wins")
  assert.equal(scrubbed, true)

  const readFailStore = createSecureTokenStore({
    getItemAsync: async () => { throw new Error("Keychain unavailable") },
    setItemAsync: async () => {},
    deleteItemAsync: async () => {},
  })
  let scrubbedOnReadFail = false
  const failRes = await hydrateAndMigrateNativeTokens({ items: [remoteMeta], tokens: {} }, readFailStore, () => { scrubbedOnReadFail = true })
  assert.equal(failRes.migrated, false)
  assert.deepEqual(failRes.failedIds, [remoteMeta.id])
  assert.equal(scrubbedOnReadFail, false)
})
