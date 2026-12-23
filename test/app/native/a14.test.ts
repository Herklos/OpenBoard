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

const ROOT = join(import.meta.dirname, "../../..")
const FP = "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233"
const FP_UPPER = FP.toUpperCase()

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

  const webKv = readFileSync(join(ROOT, "apps/openboard/src/instances/kv-storage.ts"), "utf8")
  const nativeKv = readFileSync(join(ROOT, "apps/openboard/src/instances/kv-storage.native.ts"), "utf8")
  const webQrScanner = readFileSync(join(ROOT, "apps/openboard/src/pair/QrScanner.tsx"), "utf8")
  assert.ok(!webKv.includes("expo-secure-store"))
  assert.ok(nativeKv.includes("expo-secure-store"))
  assert.ok(!webQrScanner.includes("expo-camera"))
})

test("pairLinkKey is stable across distinct object instances with identical params", async () => {
  const { pairLinkKey } = await import("../../../apps/openboard/src/pair/pair-link.ts")
  const a = parsePairRouteParams({ h: "mac.tail.ts.net:4173", c: "7KQM-4F2X", fp: FP })
  const b = parsePairRouteParams({ h: "mac.tail.ts.net:4173", c: "7kqm4f2x", fp: FP_UPPER })
  assert.notEqual(a, b)
  assert.equal(pairLinkKey(a), pairLinkKey(b))
  assert.equal(pairLinkKey(null), "")
})

test("shell keeps /pair and /pair/ visible for expired or revoked instances", async () => {
  const { hidesContent, isPairPath } = await import("../../../apps/openboard/src/components/shell/content-gate.ts")
  const { isPairPath: shared } = await import("../../../apps/openboard/src/pair/pair-link.ts")
  assert.equal(isPairPath, shared)
  assert.equal(hidesContent("expired", "/board"), true)
  assert.equal(hidesContent("revoked", "/board"), true)
  assert.equal(hidesContent("expired", "/pair"), false)
  assert.equal(hidesContent("revoked", "/pair"), false)
  assert.equal(hidesContent("expired", "/pair/"), false)
  assert.equal(hidesContent("revoked", "/pair/"), false)
  assert.equal(hidesContent("connected", "/board"), false)
  assert.equal(isPairPath("/pair"), true)
  assert.equal(isPairPath("/pair/"), true)
  assert.equal(isPairPath("/pairing"), false)
})

test("native registry has no usable local board and pair routes refuse fragments", async () => {
  const { forNative, createRegistry } = await import("../../../apps/openboard/src/instances/registry.ts")
  const empty = createRegistry("")
  assert.deepEqual(forNative(empty, false), empty)
  assert.equal(forNative(empty, true).items[0]?.error, "Pair a board to get started")
  const withRemote = { ...empty, items: [...empty.items, { ...empty.items[0]!, id: "r1", kind: "remote" as const }] }
  const nativeRemote = forNative(withRemote, true)
  assert.equal(nativeRemote.activeId, "r1")
  assert.equal(nativeRemote.items.find((i) => i.id === "local")?.status, "expired")
  assert.equal(nativeRemote.items.find((i) => i.id === "local")?.error, "Pair a board to get started")
  assert.equal(forNative(withRemote, false).activeId, "local")
  assert.equal(parsePairRouteParams({ h: "mac.tail.ts.net", c: "7KQM-4F2X", fp: FP, "#": "x" }), null)
  const appJson = JSON.parse(readFileSync(join(ROOT, "apps/openboard/app.json"), "utf8")) as { expo: { plugins: unknown[] } }
  const cam = appJson.expo.plugins.find((p) => Array.isArray(p) && p[0] === "expo-camera") as [string, Record<string, unknown>]
  assert.equal(cam[1].microphonePermission, false)
  assert.equal(cam[1].recordAudioAndroid, false)
})

test("web /pair never consumes a token fragment", async () => {
  const { bootWebSession } = await import("../../../apps/openboard/src/auth/hash-boot.ts")
  const saved: string[] = []
  const boot = bootWebSession({
    location: { pathname: "/pair", search: "?h=mac.tail.ts.net&c=7KQM-4F2X&fp=" + FP, hash: "#t=secret" },
    history: { replaceState: () => {} },
    storage: { getItem: () => null, setItem: (_k, v) => { saved.push(v) } },
  })
  assert.equal(boot.token, "")
  assert.ok(!saved.includes("secret"))
})

test("native removal of the active remote selects a remaining remote", async () => {
  const { forNative, createRegistry, removeRemoteInstance } = await import("../../../apps/openboard/src/instances/registry.ts")
  const base = createRegistry("")
  const r = (id: string) => ({ ...base.items[0]!, id, kind: "remote" as const })
  const reg = { ...base, activeId: "a", items: [...base.items, r("a"), r("b")] }
  assert.equal(forNative(removeRemoteInstance(reg, "a"), true).activeId, "b")
})

test("pairing routes never import hash tokens and encoded token keys are refused", async () => {
  const { bootWebSession, scrubLocationHash } = await import("../../../apps/openboard/src/auth/hash-boot.ts")
  const saved: string[] = []
  const boot = bootWebSession({
    location: { pathname: "/pair/", search: "", hash: "#t=secret" },
    history: { replaceState: () => {} },
    storage: { getItem: () => null, setItem: (_k, v) => { saved.push(v) } },
  })
  assert.equal(boot.token, "")
  const g = globalThis as { window?: unknown }
  const prev = g.window
  g.window = { location: { pathname: "/pair", search: "", hash: "#t=secret2" }, history: { state: null, replaceState: () => {} }, sessionStorage: { getItem: () => null, setItem: (_k: string, v: string) => { saved.push(v) }, removeItem: () => {} } }
  try { scrubLocationHash() } finally { g.window = prev }
  assert.ok(!saved.includes("secret") && !saved.includes("secret2"))
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=" + FP + "&%74oken=x"), null)
})

test("pair links reject malformed fields and code_used maps to used", async () => {
  const { mapPairError } = await import("../../../apps/openboard/src/instances/pair-flow.ts")
  const { ApiError } = await import("@openboard/api")
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2XZZ&fp=" + FP), null)
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=" + FP.slice(0, 62) + "zz"), null)
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=" + FP + ":"), null)
  const err = Object.assign(new Error("code_used"), { name: "ApiError", status: 409 })
  assert.equal(mapPairError(err), "used")
  void ApiError
})

test("pair links require exactly one of each field and a well-placed hyphen", () => {
  const ok = "openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=" + FP
  assert.ok(parsePairLink(ok))
  assert.equal(parsePairLink(ok + "&h=evil.example"), null)
  assert.equal(parsePairLink(ok + "&c=7KQM-4F2X"), null)
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net&c=7-KQM4F2X&fp=" + FP), null)
  assert.equal(parsePairRouteParams({ h: ["a.example", "b.example"], c: "7KQM-4F2X", fp: FP }), null)
})

test("native deep links are validated from the original URL and codes are ASCII-checked first", async () => {
  const { resolvePairParams } = await import("../../../apps/openboard/src/pair/pair-link.ts")
  const params = { h: "mac.tail.ts.net", c: "7KQM-4F2X", fp: FP }
  const url = "openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=" + FP
  assert.ok(resolvePairParams(params, url, true))
  assert.ok(resolvePairParams(params, null))
  assert.equal(resolvePairParams(params, null, true), null)
  assert.equal(resolvePairParams(params, url + "#", true), null)
  assert.equal(resolvePairParams(params, "dev.openboard.app://pair?h=mac.tail.ts.net&c=7KQM-4F2X&fp=" + FP, true), null)
  assert.equal(parsePairLink("openboard://pair?h=mac.tail.ts.net&c=7KQM-4F2%C3%9F&fp=" + FP), null)
})

test("native pair screen reads the cached incoming URL so warm-app links validate", () => {
  const src = readFileSync(join(ROOT, "apps/openboard/src/pair/PairScreen.tsx"), "utf8")
  assert.ok(src.includes("useLinkingURL()") && !/\buseURL\(/.test(src))
  assert.ok(src.includes("preflightPairLink") && src.includes("mapAddInstanceError"))
})

test("preflightPairLink checks reachability and fingerprint; mapAddInstanceError maps add failures", async () => {
  const { preflightPairLink, mapAddInstanceError } = await import("../../../apps/openboard/src/instances/pair-flow.ts")
  const other = "b1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233"
  const mismatch = await preflightPairLink(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: FP_UPPER },
    { identity: async () => ({ id: "b9", name: "Studio", fingerprint: other }) },
  )
  assert.deepEqual(mismatch, { ok: false, error: "fingerprint_mismatch" })
  const unreachable = await preflightPairLink(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: FP_UPPER },
    { identity: async () => { throw new Error("network") } },
  )
  assert.deepEqual(unreachable, { ok: false, error: "unreachable" })
  const ok = await preflightPairLink(
    { host: "mac.tail.ts.net", code: "7KQM4F2X", fingerprint: FP_UPPER },
    { identity: async () => ({ id: "b9", name: "Studio", fingerprint: FP }) },
  )
  assert.equal(ok.ok, true)
  assert.equal(mapAddInstanceError("Board fingerprint does not match the saved instance."), "fingerprint_mismatch")
  assert.equal(mapAddInstanceError("Invalid instance response."), "invalid")
  assert.equal(mapAddInstanceError("Could not securely store device credential."), "storage_failed")
  assert.equal(mapAddInstanceError(undefined), "storage_failed")
})
