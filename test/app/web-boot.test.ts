import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { ApiError } from "../../packages/api/src/index.ts"
import { DROP_FILTERS, bootWebSession, consumeRedirect, hashToAppPath, takeHashToken } from "../../apps/openboard/src/auth/hash-boot.ts"
import { createLocalClient, createLocalInstance, mapStatusFromError, statusBadge } from "../../apps/openboard/src/instances/store.ts"
import { attachChromePage, findChrome, openChromeSession, tmpProject, waitFor } from "../helpers.ts"
import { loadConfig } from "../../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { Board } from "../../src/store.ts"

test("takeHashToken extracts and strips #t= and #token= while preserving path and params", () => {
  assert.deepEqual(takeHashToken("#t=secret123"), { token: "secret123", hash: "" })
  assert.deepEqual(takeHashToken("#token=tok_abc"), { token: "tok_abc", hash: "" })
  assert.deepEqual(takeHashToken("#/board&t=sec&q=hello"), { token: "sec", hash: "#/board&q=hello" })
  assert.deepEqual(takeHashToken("#/needs?token=sec&filter=open"), { token: "sec", hash: "#/needs&filter=open" })
  assert.deepEqual(takeHashToken("#/activity"), { token: "", hash: "#/activity" })
  assert.deepEqual(takeHashToken(""), { token: "", hash: "" })
})

test("hashToAppPath maps legacy hash routes to Expo Router paths", () => {
  const rows: [string, string | null][] = [
    ["#/board", "/board"], ["#/needs", "/needs"], ["#/activity", "/activity"], ["#/agents", "/agents"],
    ["#/settings", "/settings"], ["#/", "/home"], ["#/board/roadmap", "/board?view=roadmap"],
    ["#/board/roadmap&card=T-1", "/board?card=T-1&view=roadmap"], ["#t=secret&card=T-1", "/board?card=T-1"],
    ["#t=secret&record=T-1", "/board?card=T-1"], ["#t=secret&screen=needs", "/needs"],
    ["#t=secret&screen=activity&range=7d&filter=all", "/activity?range=7d&filter=all"],
    ["#t=secret&screen=agents", "/agents"], ["#t=secret&screen=settings", "/settings"],
    ["#t=secret&screen=home", "/home"], ["#/home", "/home"], ["#screen=home", "/home"],
    ["#t=secret&domain=general&dscreen=context", "/product/context?domain=general"],
    ["#t=secret&domain=engineering&dscreen=board&card=T-1", "/board?domain=engineering&card=T-1"],
    ["#/product", "/product/signals"], ["#/product/signals", "/product/signals"],
    ["#/product/decisions", "/product/decisions"], ["#/product/context", "/product/context"],
    ["#/product/signals&card=S-1", "/product/signals?card=S-1"], ["#/stats", "/stats"],
    ["#/stats?since=30d", "/stats?since=30d"], ["#/stats&since=7d", "/stats?since=7d"],
    ["#/log/ses_1", "/activity?session=ses_1"], ["#/log/ses%2F1", "/activity?session=ses%2F1"],
    ["#/log/ses_1&card=T-1", "/activity?card=T-1&session=ses_1"],
    ["#/board&session=abc", "/activity?session=abc"], ["#/board&session=abc&card=T-1", "/activity?session=abc&card=T-1"],
    ["#/needs&session=ses_1", "/activity?session=ses_1"], ["#/needs&session=ses_1&card=T-1", "/activity?session=ses_1&card=T-1"],
    ["#screen=home&session=ses_1", "/activity?session=ses_1"], ["#screen=home&session=ses_1&card=T-1", "/activity?session=ses_1&card=T-1"],
    ["#/agents&session=ses_1", "/activity?session=ses_1"], ["#/settings&session=ses_1", "/activity?session=ses_1"],
    ["#/activity&session=ses_1", "/activity?session=ses_1"], ["#session=ses_1", "/activity?session=ses_1"],
    ["#/board&q=bug&scope=bugs", "/board?q=bug&scope=bugs"], ["#/needs?filter=approvals", "/needs?filter=approvals"],
    ["", null], ["#t=onlytoken", null],
  ]
  for (const [hash, path] of rows) assert.equal(hashToAppPath(hash), path)
})

test("prototype screen names do not throw and only a board boot query is stored", () => {
  assert.equal(hashToAppPath("#token=secret&screen=constructor"), null)
  assert.equal(hashToAppPath("#token=secret&dscreen=toString"), "/board")
  const previous = (globalThis as { window?: unknown }).window
  const bootAt = (hash: string) => {
    const store = new Map<string, string>([["ob-boot-query", "stale"]])
    const loc = { pathname: "/", search: "", hash }
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) }, removeItem: (key: string) => { store.delete(key) } }
    const win = { location: loc, sessionStorage: storage, history: { replaceState: (_data: unknown, _title: string, url: string) => { const next = new URL(url || "/", "http://local"); loc.pathname = next.pathname; loc.search = next.search; loc.hash = next.hash } } }
    ;(globalThis as { window?: unknown }).window = win
    return { boot: bootWebSession({ location: loc, history: win.history, storage }), store, loc }
  }
  try {
    const proto = bootAt("#token=secret&screen=constructor")
    assert.equal(proto.boot.token, "secret")
    assert.equal(proto.boot.redirectPath, null)
    assert.equal(proto.loc.hash, "")
    assert.equal(proto.store.get("openboard-token"), "secret")
    const text = bootAt("#token=secret&dscreen=toString")
    assert.equal(text.boot.token, "secret")
    assert.equal(`${text.loc.hash}|${text.store.get("openboard-token")}`, "|secret")
    const activity = bootAt("#t=tok&screen=activity&q=deploy")
    assert.equal(activity.boot.redirectPath, "/activity?q=deploy")
    assert.equal(activity.store.has("ob-boot-query"), false)
    assert.equal(activity.store.get("openboard-token"), "tok")
    const board = bootAt("#t=tok&domain=engineering&dscreen=board&scope=features")
    assert.equal(board.boot.redirectPath?.split("?")[0], "/board")
    assert.match(board.store.get("ob-boot-query") ?? "", /scope=features/)
    assert.equal(board.store.get("openboard-token"), "tok")
  } finally {
    if (previous === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previous
  }
})

test("scrubLocationHash drops stale board filters on an explicit path and keeps overlay filters", async () => {
  const store = new Map<string, string>()
  const loc = { pathname: "/board", search: "", hash: "" }
  const win = {
    location: loc,
    history: {
      state: null,
      replaceState: (_data: unknown, _title: string, url: string) => {
        const next = new URL(url || "/", "http://local")
        loc.pathname = next.pathname
        loc.search = next.search
        loc.hash = next.hash
      },
    },
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    },
  }
  const previous = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = win
  try {
    const { scrubLocationHash } = await import("../../apps/openboard/src/auth/hash-boot.ts?scrub-filters=1")
    loc.pathname = "/board"
    loc.search = "?q=stale&blocked=1"
    loc.hash = "#/board?scope=ops"
    assert.equal(scrubLocationHash(), "/board?scope=ops")
    assert.equal(loc.search, "")
    loc.pathname = "/product/signals"
    loc.search = "?filter=recent&filter=queued"
    loc.hash = "#record=S-1"
    assert.equal(scrubLocationHash(), "/product/signals?card=S-1")
    assert.equal(loc.search, "?filter=recent&filter=queued")
    loc.hash = "#card=T-1"
    assert.equal(scrubLocationHash(), "/product/signals?card=T-1")
    assert.equal(loc.search, "?filter=recent&filter=queued")
  } finally {
    if (previous === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previous
  }
})

test("scrubLocationHash drops same-path filter keys when the hash has none", async () => {
  const store = new Map<string, string>()
  const loc = { pathname: "/board", search: "", hash: "" }
  const win = {
    location: loc,
    history: {
      state: null,
      replaceState: (_data: unknown, _title: string, url: string) => {
        const next = new URL(url || "/", "http://local")
        loc.pathname = next.pathname
        loc.search = next.search
        loc.hash = next.hash
      },
    },
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    },
  }
  const previous = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = win
  try {
    const { scrubLocationHash } = await import(`../../apps/openboard/src/auth/hash-boot.ts?scrub-scope=1`)
    loc.search = "?scope=ops"
    loc.hash = "#/board"
    assert.equal(scrubLocationHash(), "/board")
    assert.equal(loc.pathname, "/board")
    assert.equal(loc.search, "")
    assert.equal(loc.hash, "")
    loc.pathname = "/stats"
    loc.search = "?since=30d"
    loc.hash = "#/stats"
    assert.equal(scrubLocationHash(), "/stats")
    assert.equal(loc.search, "")
  } finally {
    if (previous === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previous
  }
})

test("bootWebSession keeps card when /product aliases /product/signals", () => {
  const store = new Map<string, string>()
  const replaced: string[] = []
  const env = {
    location: { pathname: "/product", search: "?card=S-123", hash: "#/product&t=tok" },
    history: { replaceState: (_data: unknown, _title: string, url: string) => { replaced.push(url) } },
    storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } },
  }
  const boot = bootWebSession(env)
  assert.equal(boot.token, "tok")
  assert.equal(boot.redirectPath, "/product/signals")
  assert.equal(replaced[0], "/product?card=S-123")
})

test("cold boot drops location filters for another screen and when the hash supplies its own", () => {
  const run = (pathname: string, search: string, hash: string) => {
    const replaced: string[] = []
    const boot = bootWebSession({
      location: { pathname, search, hash },
      history: { replaceState: (_d: unknown, _t: string, url: string) => { replaced.push(url) } },
      storage: { getItem: () => null, setItem: () => {} },
    })
    return { boot, url: replaced[0] }
  }
  const cross = run("/board", "?q=unrelated", "#/activity?range=7d")
  assert.equal(cross.boot.redirectPath, "/activity?range=7d")
  assert.equal(cross.url, "/board")
  const own = run("/board", "?q=stale&blocked=1", "#/board?scope=ops")
  assert.equal(own.boot.redirectPath, "/board?scope=ops")
  assert.equal(own.url, "/board")
  const card = run("/board", "?q=release&view=roadmap", "#card=T-1")
  assert.equal(card.url, "/board?q=release&view=roadmap")
  assert.equal(run("/board", "?q=stale", "#/board?scope=ops").url, "/board")
  assert.ok(DROP_FILTERS.includes("since"))
  const layout = readFileSync(new URL("../../apps/openboard/src/app/_layout.tsx", import.meta.url), "utf8")
  assert.match(layout, /new Set<string>\(DROP_FILTERS\)/)
})

test("bootWebSession keeps same-screen query params that the redirect preserved", () => {
  const store = new Map<string, string>()
  const replaced: string[] = []
  const env = {
    location: { pathname: "/activity", search: "?range=30d&q=builder", hash: "#screen=activity&t=tok" },
    history: { replaceState: (_data: unknown, _title: string, url: string) => { replaced.push(url) } },
    storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } },
  }
  const boot = bootWebSession(env)
  assert.equal(boot.token, "tok")
  assert.equal(boot.redirectPath, "/activity")
  assert.equal(replaced[0], "/activity?range=30d&q=builder")
})

test("bootWebSession saves hash token, strips it from URL, and resolves redirect path", () => {
  const store = new Map<string, string>()
  const replaced: string[] = []
  const env = {
    location: { pathname: "/", search: "", hash: "#/needs&t=my-token&filter=open" },
    history: { replaceState: (_data: unknown, _title: string, url: string) => { replaced.push(url) } },
    storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } },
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
    storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } },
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

test("scrubBootHash strips only a restored boot hash and scrubLocationHash keeps pathname", async () => {
  const store = new Map<string, string>()
  const loc = { pathname: "/board", search: "?x=1", hash: "#/needs&t=boot-tok" }
  const initial = loc.hash
  const win = {
    location: loc,
    history: {
      state: { idx: 1 },
      replaceState: (_data: unknown, _title: string, url: string) => {
        const next = new URL(url || "/", "http://local")
        loc.pathname = next.pathname
        loc.search = next.search
        loc.hash = next.hash
      },
    },
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
      removeItem: (key: string) => { store.delete(key) },
    },
  }
  const previous = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = win
  try {
    const mod = await import(`../../apps/openboard/src/auth/hash-boot.ts?scrub-boot=1`)
    const boot = mod.bootWebSession()
    assert.equal(boot.token, "boot-tok")
    assert.equal(boot.redirectPath, "/needs")
    assert.equal(loc.pathname, "/board")
    assert.equal(loc.hash, "")
    loc.hash = initial
    assert.equal(mod.scrubBootHash(), true)
    assert.equal(loc.hash, "")
    assert.equal(loc.pathname, "/board")
    assert.equal(loc.search, "?x=1")
    loc.hash = "#/product/context"
    assert.equal(mod.scrubBootHash(), false)
    assert.equal(loc.hash, "#/product/context")
    assert.equal(loc.pathname, "/board")
    assert.equal(mod.scrubLocationHash(), "/product/context")
    assert.equal(loc.pathname, "/board")
    assert.equal(loc.search, "?x=1")
    assert.equal(loc.hash, "")
    loc.search = "?scope=features&x=1"
    loc.hash = "#/board"
    assert.equal(mod.scrubLocationHash(), "/board")
    assert.equal(loc.search, "?x=1")
    assert.equal(loc.hash, "")
    loc.pathname = "/needs"
    loc.search = "?scope=features&x=1"
    loc.hash = "#/board"
    assert.equal(mod.scrubLocationHash(), "/board")
    assert.equal(loc.pathname, "/needs")
    assert.equal(loc.search, "?x=1")
    loc.hash = "#token=later-tok"
    assert.equal(mod.scrubLocationHash(), null)
    assert.equal(loc.hash, "")
    loc.hash = "#token=later-tok"
    assert.equal(mod.scrubBootHash(), true)
    assert.equal(loc.hash, "")
  } finally {
    if (previous === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previous
  }
})

test("local instance store defaults and error status mapping", () => {
  const local = createLocalInstance("")
  assert.equal(local.id, "local")
  assert.equal(local.name, "localhost")
  assert.notEqual(local.name, "This board")
  assert.equal(local.kind, "local")
  assert.equal(local.status, "connecting")

  assert.equal(mapStatusFromError(new ApiError("revoked", false, "revoked", 401)), "revoked")
  assert.equal(mapStatusFromError(new ApiError("expired", false, "expired", 401)), "expired")
  assert.equal(mapStatusFromError(new ApiError("http_decisions_disabled", false, "http", 403)), "read_only_http")
  assert.equal(mapStatusFromError(new ApiError("scope", false, "scope", 403)), "read_only_scope")
  assert.equal(mapStatusFromError(new ApiError("forbidden", false, "forbidden", 403)), "unreachable")
  assert.equal(mapStatusFromError(new ApiError("network", true, "offline")), "unreachable")

  const badge = statusBadge("connected")
  assert.ok(badge.label.length > 0)
  assert.ok(badge.glyph.length > 0)
})

test("runtime hash navigation drops stale board filters and keeps a card overlay query", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] || !findChrome() ? "no Chrome" : false }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await attachChromePage(browser, "expo-hash-filters")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/board?q=stale&blocked=1#t=${web.token}` })
    assert.equal(await waitFor(async () => String(await read("document.querySelector('h1')?.textContent || ''")).includes("Board"), { timeout: 30_000, interval: 50 }), true)
    await read(`location.hash = "#/board?scope=ops"; true`)
    assert.equal(await waitFor(async () => {
      const search = String(await read("location.search"))
      return search.includes("scope=ops") && !search.includes("q=") && !search.includes("blocked=")
    }, { timeout: 8_000, interval: 50 }), true)
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/product/signals?filter=recent&filter=queued#t=${web.token}` })
    assert.equal(await waitFor(async () => String(await read("location.pathname")).includes("/product/signals"), { timeout: 30_000, interval: 50 }), true)
    await read(`location.hash = "#record=S-1"; true`)
    assert.equal(await waitFor(async () => {
      const search = String(await read("location.search"))
      return search.includes("filter=recent") && search.includes("filter=queued") && search.includes("card=S-1")
    }, { timeout: 8_000, interval: 50 }), true)
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("a fresh hash token recovers an already-open expired tab", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] || !findChrome() ? "no Chrome" : false }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await attachChromePage(browser, "expo-token-recover")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/` })
    assert.equal(await waitFor(async () => String(await read("document.body?.innerText || ''")).includes("Expired"), { timeout: 30_000, interval: 50 }), true)
    await read(`location.hash = ${JSON.stringify(`#t=${web.token}`)}`)
    assert.equal(await waitFor(async () => {
      const text = String(await read("document.body?.innerText || ''"))
      const hash = String(await read("location.hash"))
      const label = String(await read("document.querySelector('[data-testid=instance-switcher]')?.getAttribute('aria-label') || ''"))
      return (text.includes("Connected") || label.includes("Connected")) && !hash.includes("t=")
    }, { timeout: 30_000, interval: 50 }), true)
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("a legacy #/log/<session> link opens the transcript on /", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] || !findChrome() ? "no Chrome" : false }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const dir = join(project.dir, ".board", "state", "sessions")
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "s-a10.ndjson"), `${JSON.stringify({ ts: "2026-01-01T00:00:00.000Z", id: "1", type: "tool", tool: "bash", status: "completed", target: "transcript-marker-a10" })}\n`)
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await attachChromePage(browser, "expo-log-hash")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/log/s-a10&t=${web.token}` })
    assert.equal(await waitFor(async () => {
      const search = String(await read("location.pathname + location.search"))
      const text = String(await read(`document.querySelector("[data-testid='session-log']")?.innerText || ""`))
      return search.startsWith("/activity") && search.includes("session=s-a10") && text.includes("transcript-marker-a10")
    }, { timeout: 30_000, interval: 50 }), true)
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("opening a board card keeps the hash token out of the URL", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] || !findChrome() ? "no Chrome" : false }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  board.file({ kind: "task", title: "Ship the ledger" }, "owner")
  board.close()
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await attachChromePage(browser, "expo-card-token")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/board#token=${web.token}` })
    assert.equal(await waitFor(async () => {
      const text = String(await read("document.body?.innerText || ''"))
      const href = String(await read("location.href"))
      return text.includes("Ship the ledger") && !href.includes(web.token) && !href.includes("token=")
    }, { timeout: 30_000, interval: 50 }), true)
    await read(`document.querySelector("a.st")?.click(); true`)
    assert.equal(await waitFor(async () => String(await read(`document.querySelector("[data-testid='card-detail']")?.innerText || ""`)).includes("Ship the ledger"), { timeout: 30_000, interval: 50 }), true)
    const href = String(await read("location.href"))
    assert.equal(href.includes(web.token) || href.includes("token="), false)
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("legacy card links open the drawer on Needs me and Product", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] || !findChrome() ? "no Chrome" : false }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const card = board.file({ kind: "task", title: "Drawer from hash" }, "owner")
  board.close()
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await attachChromePage(browser, "expo-card-hash")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/needs&card=${card.id}&t=${web.token}` })
    assert.equal(await waitFor(async () => String(await read(`document.querySelector("[data-testid='card-detail']")?.innerText || ""`)).includes("Drawer from hash"), { timeout: 30_000, interval: 50 }), true)
    await read(`location.hash = ${JSON.stringify(`#/product/context&record=${card.id}`)}; true`)
    assert.equal(await waitFor(async () => {
      const where = String(await read("location.pathname"))
      const text = String(await read(`document.querySelector("[data-testid='card-detail']")?.innerText || ""`))
      return where.includes("/product/context") && text.includes("Drawer from hash")
    }, { timeout: 30_000, interval: 50 }), true)
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("a missing card at phone width can be closed", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] || !findChrome() ? "no Chrome" : false }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await attachChromePage(browser, "expo-missing-card")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/board?card=T-999999#t=${web.token}` })
    assert.equal(await waitFor(async () => {
      const text = String(await read(`document.querySelector("[data-testid='card-detail']")?.innerText || ""`))
      const close = await read(`Boolean(document.querySelector(".drawer [aria-label='Close']"))`)
      return text.includes("This card was not found.") && close === true
    }, { timeout: 30_000, interval: 50 }), true)
    await read(`document.querySelector(".drawer [aria-label='Close']")?.click(); true`)
    assert.equal(await waitFor(async () => await read(`!document.querySelector(".drawer")`) === true, { timeout: 8_000, interval: 50 }), true)
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("tokenless local client fails with a terminal expired error", async () => {
  const client = createLocalClient("", "")
  await assert.rejects(
    () => client.getActivity(),
    (error: unknown) => error instanceof ApiError && error.kind === "expired" && error.message === "This link has expired",
  )
})

test("expo metro keeps console.error and stubs unused web router modules", () => {
  const metro = readFileSync(new URL("../../apps/openboard/metro.config.js", import.meta.url), "utf8")
  assert.match(metro, /drop_console:\s*\[[^\]]*["']log["']/)
  assert.match(metro, /["']warn["']/)
  assert.doesNotMatch(metro, /drop_console:\s*true\b/)
  assert.doesNotMatch(metro, /drop_console:\s*\[[^\]]*["']error["']/)
  assert.match(metro, /StackClient/)
  assert.match(metro, /WEB_UNUSED_EXPORTS/)
  assert.match(metro, /\.\/views\/Splash/)
  assert.match(metro, /metro-screens-stub|react-native-screens/)
})
