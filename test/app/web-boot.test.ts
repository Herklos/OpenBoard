import assert from "node:assert/strict"
import { test } from "node:test"
import { ApiError } from "../../packages/api/src/index.ts"
import { bootWebSession, consumeRedirect, hashToAppPath, takeHashToken } from "../../apps/openboard/src/auth/hash-boot.ts"
import { createLocalClient, createLocalInstance, mapStatusFromError, statusBadge } from "../../apps/openboard/src/instances/store.ts"

test("takeHashToken extracts and strips #t= and #token= while preserving path and params", () => {
  assert.deepEqual(takeHashToken("#t=secret123"), { token: "secret123", hash: "" })
  assert.deepEqual(takeHashToken("#token=tok_abc"), { token: "tok_abc", hash: "" })
  assert.deepEqual(takeHashToken("#/board&t=sec&q=hello"), { token: "sec", hash: "#/board&q=hello" })
  assert.deepEqual(takeHashToken("#/needs?token=sec&filter=open"), { token: "sec", hash: "#/needs&filter=open" })
  assert.deepEqual(takeHashToken("#/activity"), { token: "", hash: "#/activity" })
  assert.deepEqual(takeHashToken(""), { token: "", hash: "" })
})

test("hashToAppPath maps legacy hash routes to Expo Router paths", () => {
  assert.equal(hashToAppPath("#/board"), "/board")
  assert.equal(hashToAppPath("#/needs"), "/needs")
  assert.equal(hashToAppPath("#/activity"), "/activity")
  assert.equal(hashToAppPath("#/agents"), "/agents")
  assert.equal(hashToAppPath("#/settings"), "/settings")
  assert.equal(hashToAppPath("#/"), "/board")
  assert.equal(hashToAppPath("#/board/roadmap"), "/board?view=roadmap")
  assert.equal(hashToAppPath("#/board/roadmap&card=T-1"), "/board?card=T-1&view=roadmap")
  assert.equal(hashToAppPath("#t=secret&card=T-1"), "/board?card=T-1")
  assert.equal(hashToAppPath("#t=secret&record=T-1"), "/board?card=T-1")
  assert.equal(hashToAppPath("#t=secret&screen=needs"), "/needs")
  assert.equal(hashToAppPath("#t=secret&screen=activity&range=7d&filter=all"), "/activity?range=7d&filter=all")
  assert.equal(hashToAppPath("#t=secret&screen=agents"), "/agents")
  assert.equal(hashToAppPath("#t=secret&screen=settings"), "/settings")
  assert.equal(hashToAppPath("#t=secret&screen=home"), "/board")
  assert.equal(hashToAppPath("#t=secret&domain=general&dscreen=context"), "/product/context?domain=general")
  assert.equal(hashToAppPath("#t=secret&domain=engineering&dscreen=board&card=T-1"), "/board?domain=engineering&card=T-1")
  assert.equal(hashToAppPath("#/product"), "/product/signals")
  assert.equal(hashToAppPath("#/product/signals"), "/product/signals")
  assert.equal(hashToAppPath("#/product/decisions"), "/product/decisions")
  assert.equal(hashToAppPath("#/product/context"), "/product/context")
  assert.equal(hashToAppPath("#/product/signals&card=S-1"), "/product/signals?card=S-1")
  assert.equal(hashToAppPath("#/stats"), "/stats")
  assert.equal(hashToAppPath("#/stats?since=30d"), "/stats?since=30d")
  assert.equal(hashToAppPath("#/stats&since=7d"), "/stats?since=7d")
  assert.equal(hashToAppPath("#/board&q=bug&scope=bugs"), "/board?q=bug&scope=bugs")
  assert.equal(hashToAppPath("#/needs?filter=approvals"), "/needs?filter=approvals")
  assert.equal(hashToAppPath(""), null)
  assert.equal(hashToAppPath("#t=onlytoken"), null)
})

test("bootWebSession saves hash token, strips it from URL, and resolves redirect path", () => {
  const store = new Map<string, string>()
  const replaced: string[] = []
  const env = {
    location: { pathname: "/", search: "", hash: "#/needs&t=my-token&filter=open" },
    history: { replaceState: (_data: unknown, _title: string, url: string) => { replaced.push(url) } },
    storage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    },
  }
  const boot = bootWebSession(env)
  assert.equal(boot.token, "my-token")
  assert.equal(store.get("openboard-token"), "my-token")
  assert.equal(boot.redirectPath, "/needs?filter=open")
  assert.deepEqual(replaced, ["/"])
})

test("bootWebSession falls back to stored token when hash has no token", () => {
  const store = new Map<string, string>([["openboard-token", "saved-tok"]])
  const replaced: string[] = []
  const env = {
    location: { pathname: "/board", search: "", hash: "" },
    history: { replaceState: (_data: unknown, _title: string, url: string) => { replaced.push(url) } },
    storage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    },
  }
  const boot = bootWebSession(env)
  assert.equal(boot.token, "saved-tok")
  assert.equal(boot.redirectPath, null)
  assert.deepEqual(replaced, [])
})

test("bootWebSession keeps the in-memory token when storage and history throw", () => {
  const env = {
    location: { pathname: "/", search: "?a=1", hash: "#/board&t=mem-token" },
    history: { replaceState: () => { throw new Error("security") } },
    storage: {
      getItem: () => { throw new Error("denied") },
      setItem: () => { throw new Error("quota") },
    },
  }
  const boot = bootWebSession(env)
  assert.equal(boot.token, "mem-token")
  assert.equal(boot.redirectPath, "/board")
})

test("bootWebSession extracts and strips the hash token when sessionStorage throws", async () => {
  const replaced: string[] = []
  const win = {
    location: { pathname: "/", search: "", hash: "#/needs&t=locked-token" },
    history: {
      replaceState: (_data: unknown, _title: string, url: string) => { replaced.push(url) },
    },
    get sessionStorage(): Storage {
      throw new Error("storage locked")
    },
  }
  const previous = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = win
  try {
    // Fresh module instance so this boot does not share the cached browser session.
    const { bootWebSession: bootFresh } = await import(`../../apps/openboard/src/auth/hash-boot.ts?storage-throw=1`)
    const boot = bootFresh()
    assert.equal(boot.token, "locked-token")
    assert.equal(boot.redirectPath, "/needs")
    assert.deepEqual(replaced, ["/"])
  } finally {
    if (previous === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previous
  }
})

test("browser boot is once and redirect survives until consumeRedirect", () => {
  const store = new Map<string, string>()
  const hash = { value: "#/needs&t=once-token" }
  let reads = 0
  const win = {
    location: {
      pathname: "/",
      search: "",
      get hash() { return hash.value },
    },
    history: {
      replaceState: (_data: unknown, _title: string, url: string) => {
        if (url === "/") hash.value = ""
      },
    },
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); reads += 1 },
    },
  }
  const previous = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = win
  try {
    const first = bootWebSession()
    const second = bootWebSession()
    assert.equal(first.token, "once-token")
    assert.equal(second.redirectPath, "/needs")
    assert.equal(reads, 1)
    assert.equal(consumeRedirect(), "/needs")
    assert.equal(bootWebSession().redirectPath, null)
    assert.equal(bootWebSession().token, "once-token")
    assert.equal(consumeRedirect(), null)
  } finally {
    if (previous === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previous
  }
})

test("local instance store defaults and error status mapping", () => {
  const local = createLocalInstance("")
  assert.equal(local.id, "local")
  assert.equal(local.name, "This board")
  assert.equal(local.kind, "local")
  assert.equal(local.status, "connecting")

  assert.equal(mapStatusFromError(new ApiError("revoked", false, "revoked", 401)), "revoked")
  assert.equal(mapStatusFromError(new ApiError("expired", false, "expired", 401)), "expired")
  assert.equal(mapStatusFromError(new ApiError("http_decisions_disabled", false, "http", 403)), "read_only_http")
  assert.equal(mapStatusFromError(new ApiError("forbidden", false, "scope", 403)), "read_only_scope")
  assert.equal(mapStatusFromError(new ApiError("network", true, "offline")), "unreachable")

  const badge = statusBadge("connected")
  assert.ok(badge.label.length > 0)
  assert.ok(badge.glyph.length > 0)
})

test("tokenless local client fails with a terminal expired error", async () => {
  const client = createLocalClient("", "")
  await assert.rejects(
    () => client.getActivity(),
    (error: unknown) => error instanceof ApiError && error.kind === "expired" && error.message === "This link has expired",
  )
})
