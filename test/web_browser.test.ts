import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import vm from "node:vm"
import { loadConfig } from "../src/config.ts"
import { acquireLock } from "../src/lock.ts"
import { Board } from "../src/store.ts"
import { A, B, tmpProject } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

const { startWeb } = await import("../src/web/server.ts")

// Ceiling only: polls wait for the page; the deadline is not the normal duration.
const STATE_CEILING_MS = 30_000

function publicHref(href: string): string {
  return href.replace(/([?#&])token=[^&#]*/g, "$1token=<redacted>")
}

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

test("chromeBrowserSkip runs only when Chrome exists and the shell is not sandboxed", () => {
  assert.equal(chromeBrowserSkip("/usr/bin/chromium", {}), false)
  assert.equal(chromeBrowserSkip(undefined, {}), "no Chrome")
  assert.equal(chromeBrowserSkip("/usr/bin/chromium", { [SB_PROFILE]: "(version 1)" }), "sandbox not usable")
  assert.equal(chromeBrowserSkip("/usr/bin/chromium", { [SB_ARGS]: "--unshare-pid" }), "sandbox not usable")
})

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string }

function call(port: number, path: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

function element(id: string) {
  const el: {
    id: string
    innerHTML: string
    textContent: string
    hidden: boolean
    dataset: Record<string, string>
    classList: { add: () => void }
    querySelector: (sel: string) => { textContent: string } | null
    querySelectorAll: (sel: string) => { forEach: (fn: (node: unknown) => void) => void }
    setAttribute: (name: string, value: string) => void
    getAttribute: (name: string) => string | null
    removeAttribute: (name: string) => void
    hasAttribute: (name: string) => boolean
    addEventListener: () => void
    closest: () => null
    parentElement: null
  } = {
    id,
    innerHTML: "",
    textContent: "",
    hidden: id === "detail" || id === "help" || id === "layout-probe",
    dataset: {},
    classList: { add() {} },
    querySelector(sel: string) {
      if (sel !== "h1") return null
      const found = /<h1[^>]*>([^<]*)<\/h1>/.exec(el.innerHTML)
      return found ? { textContent: found[1]! } : null
    },
    querySelectorAll() {
      return { forEach() {} }
    },
    setAttribute(name: string, value: string) {
      if (name === "hidden") el.hidden = true
      else el.dataset[name] = value
    },
    getAttribute(name: string) {
      return name === "hidden" && el.hidden ? "" : null
    },
    removeAttribute(name: string) {
      if (name === "hidden") el.hidden = false
    },
    hasAttribute(name: string) {
      return name === "hidden" && el.hidden
    },
    addEventListener() {},
    closest: () => null,
    parentElement: null,
  }
  return el
}

test("the page loads like a browser: assets open, the API needs the bearer, and the token leaves the hash", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const page = await call(web.port, "/")
    assert.equal(page.status, 200)
    assert.match(page.headers["content-type"] ?? "", /text\/html/)
    assert.match(page.body, /src="\/app\.js"/)
    const script = await call(web.port, "/app.js")
    const css = await call(web.port, "/app.css")
    assert.equal(script.status, 200)
    assert.match(script.headers["content-type"] ?? "", /javascript/)
    assert.equal(css.status, 200)
    assert.match(css.headers["content-type"] ?? "", /css/)
    const denied = await call(web.port, "/api/snapshot")
    assert.equal(denied.status, 401)
    const allowed = await call(web.port, "/api/snapshot", { authorization: `Bearer ${web.token}` })
    assert.equal(allowed.status, 200)
    const snap = JSON.parse(allowed.body) as { views: { needs?: unknown } }
    assert.ok(snap.views.needs)

    const base = `http://127.0.0.1:${web.port}/`
    const app = element("app")
    const nodes = new Map([
      ["#status", element("status")],
      ["#app", app],
      ["#detail", element("detail")],
      ["#help", element("help")],
      ["#layout-probe", element("layout-probe")],
    ])
    const location = { href: `${base}#t=${web.token}&screen=needs`, pathname: "/", search: "", hash: `#t=${web.token}&screen=needs` }
    const store = new Map<string, string>()
    const replaced: string[] = []
    const listeners = new Map<string, Array<() => void>>()
    const sandbox: Record<string, unknown> = {
      location,
      history: {
        replaceState(_data: unknown, _title: string, url: string) {
          replaced.push(url)
          const next = new URL(url, base)
          location.href = next.href
          location.pathname = next.pathname
          location.search = next.search
          location.hash = next.hash
        },
      },
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value) },
      },
      document: {
        documentElement: { dataset: {} as Record<string, string>, scrollWidth: 390 },
        querySelector: (sel: string) => nodes.get(sel) ?? null,
        querySelectorAll: () => ({ forEach() {} }),
        addEventListener() {},
      },
      fetch: async (input: string, init?: RequestInit) => {
        const url = new URL(input, base)
        const res = await fetch(url, init)
        if (url.pathname === "/api/stream") {
          await res.body?.cancel()
          return new Response(null, { status: res.status })
        }
        return res
      },
      setTimeout: () => 0,
      setInterval: () => 0,
      clearTimeout() {},
      clearInterval() {},
      URL,
      URLSearchParams,
      TextDecoder,
      AbortController,
      Headers,
      console,
      queueMicrotask,
      addEventListener: (type: string, cb: () => void) => {
        const list = listeners.get(type) ?? []
        list.push(cb)
        listeners.set(type, list)
      },
      innerWidth: 390,
      matchMedia: () => ({ matches: false }),
    }
    sandbox.window = sandbox
    sandbox.globalThis = sandbox
    const context = vm.createContext(sandbox)
    new vm.Script(script.body, { filename: "app.js" }).runInContext(context)
    const until = Date.now() + STATE_CEILING_MS
    while (Date.now() < until && !/<h1[^>]*>Needs me/.test(app.innerHTML)) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.ok(replaced.length > 0)
    assert.equal(replaced.some((url) => /[#&]t=|[#&]token=/.test(url)), false)
    assert.equal(location.hash.includes(web.token), false)
    assert.equal(store.get("openboard-token"), web.token)
    assert.match(app.innerHTML, /<h1[^>]*>Needs me/)
    const later = "ab".repeat(32)
    location.hash = `#token=${later}`
    location.href = `${base}#token=${later}`
    for (const cb of listeners.get("hashchange") ?? []) cb()
    assert.equal(store.get("openboard-token"), later)
    assert.equal(location.hash.includes(later), false)
    assert.equal(replaced.some((url) => url.includes(later)), false)
    // Ceiling only: the client has no event for "the token stayed out of the URL".
    await new Promise((resolve) => setTimeout(resolve, 500))
  } finally {
    await web.close()
  }
})

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob16-chrome-"))
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    chrome.kill("SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 200))
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* chrome may still be flushing the profile */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < STATE_CEILING_MS) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl?: string }[]
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) })
  let seq = 0
  const pending = new Map<number, (message: { result?: { result?: { value?: unknown } } }) => void>()
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id: number; result?: { result?: { value?: unknown } } }
    const done = pending.get(message.id)
    if (done) { pending.delete(message.id); done(message) }
  })
  const send = (method: string, params?: object) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send("Runtime.enable")
  await send("Page.enable")
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  const until = async (expression: string) => {
    const end = Date.now() + STATE_CEILING_MS
    while (Date.now() < end) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await close() } }
}

test("headless Chrome loads Needs me and drops the token from the address bar", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  const { send, read } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    const until = Date.now() + STATE_CEILING_MS
    let href = ""
    let heading = ""
    while (Date.now() < until) {
      href = String(await read("location.href") ?? "")
      heading = String(await read("document.querySelector('h1')?.textContent || ''") ?? "")
      if (heading.includes("Needs me") && !href.includes("token=") && !/#t=/.test(href)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const seen = `h1 ${heading} href ${publicHref(href)}`
    assert.equal(href.includes("token="), false, seen)
    assert.equal(/#t=/.test(href), false, seen)
    assert.equal(href.includes(web.token), false, seen)
    assert.match(heading, /Needs me/, seen)
    const later = "cd".repeat(32)
    await read(`location.hash = ${JSON.stringify(`#token=${later}`)}`)
    const again = Date.now() + STATE_CEILING_MS
    let after = href
    while (Date.now() < again) {
      after = String(await read("location.href") ?? "")
      const stored = String(await read(`sessionStorage.getItem("openboard-token")`) ?? "")
      if (!after.includes(later) && stored === later) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(after.includes(later), false, `h1 ${heading} href ${publicHref(after)}`)
    assert.equal(String(await read(`sessionStorage.getItem("openboard-token")`) ?? ""), later)
  } finally {
    await page.close()
    await web.close()
  }
})

test("in write mode a note draft survives a re-render, the action toast outlasts the status tick, and the scheme choice persists", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const { id } = board.file({ kind: "spec_row", title: "Needs a decision", fields: { goal: "Keep one disclosure" } }, "planner")
  board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
  board.submit("s-plan", id, { summary: "draft" })
  board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
  board.verify("s-rev", id, { verdict: "accept" })
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector('[data-act="reject"]')`), "write controls")
    assert.equal(await read(`document.querySelector("textarea[data-note]").getClientRects().length`), 0)
    await read(`document.querySelector('[data-act="reject"]').click()`)
    await read(`(() => { const note = document.querySelector('textarea[data-draft="note:${id}"]'); note.value = "keep this note"; note.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#app").firstElementChild.dataset.old = "1" })()`)
    assert.equal(await read(`document.querySelector("details.record-details").open`), false)
    await read(`document.querySelector("details.record-details > summary").click()`)
    assert.equal(await read(`document.querySelector("details.record-details").open`), true)
    board.file({ kind: "task", title: "Trigger a re-render" }, "planner")
    assert.ok(await until(`!document.querySelector("#app").firstElementChild?.dataset.old`), "re-rendered")
    assert.equal(await read(`document.querySelector("details.record-details").open`), true)
    assert.equal(await read(`document.querySelector('textarea[data-draft="note:${id}"]')?.value`), "keep this note")
    await read(`document.querySelector('[data-act="reject"]').click()`)
    assert.ok(await until(`/Reject/.test(document.querySelector("#toast")?.textContent || "")`), "toast shown")
    await new Promise((resolve) => setTimeout(resolve, 2500))
    assert.match(String(await read(`document.querySelector("#toast").textContent`)), /Reject/)
    assert.ok(readdirSync(join(boardDir, "inbox")).some((name) => name.endsWith(".json")))
    const before = String(await read("document.documentElement.dataset.theme || ''"))
    await read(`document.querySelector("[data-theme-toggle]").click()`)
    const chosen = String(await read("document.documentElement.dataset.theme || ''"))
    assert.notEqual(chosen, before)
    const stored = String(await read(`localStorage.getItem("openboard-scheme")`))
    assert.ok(stored === "light" || stored === "dark" || stored === "system")
    await send("Page.reload", {})
    assert.ok(await until(`document.readyState === "complete" && document.documentElement.dataset.theme === ${JSON.stringify(chosen)}`), "scheme persisted")
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

test("the composer ignores n while open, dedupes submits, shows network errors, and a 401 opens re-auth", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector("[data-compose-open]")`), "New button")
    await read(`(() => {
      window.errors = []
      window.calls = 0
      window.shown = 0
      window.addEventListener("error", (event) => window.errors.push(event.message))
      const show = HTMLDialogElement.prototype.showModal
      HTMLDialogElement.prototype.showModal = function () { window.shown++; return show.call(this) }
      const real = window.fetch
      window.fetch = (url, init) => {
        if (url !== "/api/action") return real(url, init)
        window.calls++
        if (window.mode === "offline") return Promise.reject(new TypeError("offline"))
        return new Promise((resolve) => { window.release = () => resolve(new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })) })
      }
      window.mode = "offline"
      document.querySelector("[data-compose-open]").click()
    })()`)
    assert.equal(await read(`document.querySelector("#composer").open`), true)
    await read(`document.querySelector("#composer").dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }))`)
    assert.deepEqual(await read(`window.errors`), [])
    assert.equal(await read(`window.shown`), 1)
    assert.equal(await read(`document.querySelector("#composer").open`), true)
    await read(`(() => {
      const form = document.querySelector("#composer form")
      form.querySelector('input[name="title"]').value = "Once"
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
    })()`)
    assert.ok(await until(`document.querySelector("[data-compose-error]").textContent === "network error"`), "network error shown")
    assert.equal(await read(`document.querySelector("[data-compose-submit]").disabled`), false)
    await read(`(() => {
      window.mode = "auth"
      window.calls = 0
      const form = document.querySelector("#composer form")
      form.querySelector('input[name="title"]').value = "Once"
      for (let i = 0; i < 2; i++) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
    })()`)
    assert.equal(await read(`window.calls`), 1)
    await read(`window.release()`)
    assert.ok(await until(`/This link is invalid or expired/.test(document.querySelector(".auth-screen")?.textContent || "")`), "re-auth screen")
    assert.equal(await read(`document.querySelector("#composer")?.open ?? false`), false)
    assert.ok(await until(`!!document.querySelector("form[data-auth-paste] input[name=url]")`), "paste field")
  } finally {
    await page.close()
    await web.close()
  }
})

test("re-auth screen and header banner Copy controls copy openboard web", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/` })
    assert.ok(await until(`!!document.querySelector(".auth-screen [data-copy]")`), "auth Copy")
    assert.ok(await until(`!!document.querySelector("#status [data-copy]")`), "status Copy")
    const authCopied = await read(`(async () => {
      const out = []
      navigator.clipboard.writeText = (text) => { out.push(text); return Promise.resolve() }
      document.querySelector(".auth-screen [data-copy]").click()
      await Promise.resolve()
      return out
    })()`)
    assert.deepEqual(authCopied, ["openboard web"], `auth: ${JSON.stringify(authCopied)}`)
    const statusCopied = await read(`(async () => {
      const out = []
      navigator.clipboard.writeText = (text) => { out.push(text); return Promise.resolve() }
      document.querySelector("#status [data-copy]").click()
      await Promise.resolve()
      return out
    })()`)
    assert.deepEqual(statusCopied, ["openboard web"], `status: ${JSON.stringify(statusCopied)}`)
  } finally {
    await page.close()
    await web.close()
  }
})

test("a 401 from /api/action or inbox DELETE kills auth and schedules no further requests", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const { id } = board.file({ kind: "spec_row", title: "Needs a decision" }, "planner")
  board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
  board.submit("s-plan", id, { summary: "draft" })
  board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
  board.verify("s-rev", id, { verdict: "accept" })
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  const furtherApi = `(window.afterAuth || []).filter((row) => /\\/api\\/(inbox|snapshot|view|stream|action)/.test(row))`
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector('[data-act="approve"]')`), "write controls")
    await read(`(() => {
      window.afterAuth = []
      window.armed = false
      window.__realFetch = window.fetch
      window.fetch = (url, init) => {
        const path = String(url)
        const method = String((init && init.method) || "GET").toUpperCase()
        if (window.armed) window.afterAuth.push(method + " " + path)
        if (path === "/api/action") {
          window.armed = true
          return Promise.resolve(new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }))
        }
        return window.__realFetch(url, init)
      }
      document.querySelector('[data-act="approve"]').click()
    })()`)
    assert.ok(await until(`/This link is invalid or expired/.test(document.querySelector(".auth-screen")?.textContent || "")`), "auth screen after action 401")
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.deepEqual(await read(furtherApi), [], `action: ${JSON.stringify(await read(furtherApi))}`)

    await read(`(() => {
      window.afterAuth = []
      window.armed = false
      window.fetch = window.__realFetch
      sessionStorage.setItem("openboard-token", ${JSON.stringify(web.token)})
      const form = document.querySelector("form[data-auth-paste]")
      const input = form.querySelector('input[name="url"]')
      input.value = ${JSON.stringify(web.url)}
      form.requestSubmit()
    })()`)
    assert.ok(await until(`!!document.querySelector('[data-act="approve"]')`), "re-authed")
    assert.equal(await read(`document.querySelector("[data-note-field]").hidden`), true)
    assert.equal(await read(`document.querySelector("[data-add-note]")?.textContent`), "Add note")
    await read(`document.querySelector("[data-add-note]").click()`)
    assert.equal(await read(`document.activeElement.matches("textarea[data-note]:optional")`), true)
    await read(`(() => {
      const note = document.querySelector("textarea[data-note]")
      note.value = "Approved with a follow-up"
      window.fetch = (url, init) => {
        if (url === "/api/action") window.approval = JSON.parse(init.body)
        return window.__realFetch(url, init)
      }
      document.querySelector('[data-act="approve"]').click()
    })()`)
    assert.ok(await until(`!!document.querySelector("[data-cancel]")`), "queued cancel")
    assert.equal(await read("window.approval?.note"), "Approved with a follow-up")
    await read(`(() => {
      window.afterAuth = []
      window.armed = false
      window.__realFetch = window.fetch
      window.fetch = (url, init) => {
        const path = String(url)
        const method = String((init && init.method) || "GET").toUpperCase()
        if (window.armed) window.afterAuth.push(method + " " + path)
        if (method === "DELETE" && path.startsWith("/api/inbox/")) {
          window.armed = true
          return Promise.resolve(new Response("", { status: 401 }))
        }
        return window.__realFetch(url, init)
      }
      document.querySelector("[data-cancel]").click()
    })()`)
    assert.ok(await until(`/This link is invalid or expired/.test(document.querySelector(".auth-screen")?.textContent || "")`), "auth screen after inbox DELETE 401")
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.deepEqual(await read(furtherApi), [], `delete: ${JSON.stringify(await read(furtherApi))}`)
    await read(`window.dispatchEvent(new Event("offline"))`)
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const header = String(await read(`document.querySelector("#status")?.innerText || ""`) ?? "")
    assert.match(header, /Link expired|invalid or expired|No token/i, header)
    assert.doesNotMatch(header, /^Offline$/m, header)
    assert.equal(/Offline/.test(header) && !/Link expired|invalid|No token/i.test(header), false, header)
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

test("Needs me only shows a count while the stream is live", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const { id } = board.file({ kind: "spec_row", title: "Needs a decision" }, "planner")
  board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
  board.submit("s-plan", id, { summary: "draft" })
  board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
  board.verify("s-rev", id, { verdict: "accept" })
  board.close()
  const lock = acquireLock(join(boardDir, "log"))
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  const { send, read, until } = page
  const statusText = `document.querySelector("#status")?.innerText || ""`
  const badgeText = `document.querySelector(".needs-badge")?.textContent`
  const mutedBadge = `document.querySelector(".needs-badge").classList.contains("offline")`
  try {
    await send("Network.enable")
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `
      const fetchFromPage = window.fetch
      const streamReady = new Promise((resolve) => { window.connectStream = resolve })
      window.fetch = async (url, init) => {
        if (String(url).startsWith("/api/stream")) await streamReady
        return fetchFromPage(url, init)
      }
    ` })
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector("h1")`), "loaded")
    assert.equal(await read(badgeText), "–", "waiting for stream")
    assert.equal(await read(mutedBadge), true)
    await read("window.connectStream()")
    assert.ok(await until(`/Live/.test(${statusText})`), `live first: ${await read(statusText)}`)
    assert.ok(await until(`${badgeText} === "1"`), "live count")
    await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    assert.ok(await until(`/Offline/.test(${statusText})`), `offline: ${await read(statusText)}`)
    assert.equal(await read(badgeText), "–")
    assert.equal(await read(mutedBadge), true)
    await send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    assert.ok(await until(`/Live/.test(${statusText})`), `live again: ${await read(statusText)}`)
    assert.ok(await until(`${badgeText} === "1"`), "reconnected count")
    lock.release()
    assert.ok(await until(`/Runner stopped/.test(${statusText})`), `stopped: ${await read(statusText)}`)
    assert.equal(await read(badgeText), "–")
    assert.equal(await read(mutedBadge), true)
  } finally {
    await page.close()
    await web.close()
    lock.release()
  }
})

test("Open <ID> after filing binds to the new record of the filed kind, not an older or other-kind one with the same title", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  board.file({ kind: "task", title: "Same title" }, "planner")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  const queueSame = async (kind: string) => {
    await read(`(() => {
      document.querySelector("[data-compose-another]")?.click()
      document.querySelector("[data-compose-open]").click()
      document.querySelector('#composer select[name="kind"]').value = "${kind}"
      document.querySelector('#composer input[name="title"]').value = "Same title"
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }))
    })()`)
    assert.ok(await until(`!document.querySelector("[data-compose-success]").hidden`), "queued state")
  }
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector("[data-compose-open]")`), "New button")
    await read(`(() => {
      const real = window.fetch
      window.fetch = (url, init) => url === "/api/action" ? Promise.resolve(new Response(JSON.stringify({ queued: "x" }), { status: 202 })) : real(url, init)
    })()`)
    await queueSame("spec_row")
    const spec = board.file({ kind: "spec_row", title: "Same title" }, "planner")
    board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
    board.submit("s-plan", spec.id, { summary: "draft" })
    board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
    board.verify("s-rev", spec.id, { verdict: "accept" })
    assert.ok(await until(`document.querySelector("[data-compose-open-id]").dataset.id === ${JSON.stringify(spec.id)}`), "spec row bound")
    await queueSame("task")
    const task = board.file({ kind: "task", title: "Same title" }, "planner")
    assert.ok(await until(`document.querySelector("[data-compose-open-id]").dataset.id === ${JSON.stringify(task.id)}`), "new task bound")
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

test("top chrome hosts nav and context filters without page overflow across the compact breakpoint and on phones", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  board.file({ kind: "spec_row", title: "Fresh spec" }, "planner")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector("#nav-host nav")`), "nav hoisted")
    assert.ok(await until(`document.querySelector("h1.sr")?.textContent?.includes("Needs me")`), "sr heading")
    await read(`document.querySelector('[data-screen="board"]')?.click()`)
    assert.ok(await until(`!!document.querySelector("#context .filters [data-kind]")`), "board filters in context")
    assert.equal(await read(`document.querySelector("#context").hidden`), false)
    assert.ok(await until(`document.querySelector("#context [data-kind][aria-pressed='true']")?.textContent?.includes("All") || document.querySelector("#context [aria-pressed='true']")?.getAttribute("data-kind") === "a"`), "defaults to All when only a spec exists")
    const needsWidths = []
    const labels = []
    for (const width of [1280, 821, 820, 390]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 })
      await new Promise((resolve) => setTimeout(resolve, 120))
      const box = await read(`(() => {
        const nav = document.querySelector("#nav-host nav")
        const visible = [...nav.children].filter((el) => el.getClientRects().length)
        const bounds = nav.getBoundingClientRect()
        const more = nav.querySelector(".more")
        return {
          scrollWidth: document.documentElement.scrollWidth,
          viewport: document.documentElement.clientWidth,
          contextHidden: document.querySelector("#context").hidden,
          fits: visible.every((el) => el.getBoundingClientRect().right <= bounds.right && el.offsetTop === visible[0].offsetTop),
          needsVisible: !!document.querySelector('.top [data-screen="needs"]').getClientRects().length,
          needsInTabs: !!nav.querySelector('[data-screen="needs"]'),
          moreVisible: visible.includes(more),
          moreItems: more.querySelector(".more-panel").childElementCount,
        }
      })()`) as { scrollWidth: number; viewport: number; contextHidden: boolean; fits: boolean; needsVisible: boolean; needsInTabs: boolean; moreVisible: boolean; moreItems: number }
      assert.equal(box.scrollWidth, box.viewport, `overflow at ${width}: ${JSON.stringify(box)}`)
      assert.equal(box.contextHidden, false, `context at ${width}`)
      assert.equal(box.fits, true, `nav fits at ${width}`)
      assert.equal(box.needsVisible, true, `Needs me in the top bar at ${width}`)
      assert.equal(box.needsInTabs, false)
      labels.push(await read(`["#project", ".needs-label"].map(selector =>
        getComputedStyle(document.querySelector(selector)).display !== "none")`))
      if (width >= 480) needsWidths.push(await read('document.querySelector("#needs-slot button").getBoundingClientRect().width'))
      assert.equal(box.moreVisible, box.moreItems > 0, `More at ${width}`)
    }
    assert.equal(new Set(needsWidths).size, 1, `Needs me widths: ${needsWidths.join(", ")}`)
    assert.deepEqual(labels, [[true, true], [true, true], [false, false], [false, false]])
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

test("Home and Needs me fit their phone header on one row", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(findChrome()!)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=home` })
    assert.ok(await until(`!!document.querySelector("[data-compose-open]")`))
    for (const [width, height] of [[390, 844], [360, 780]]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true })
      for (const screen of ["home", "needs"]) {
        await read(`document.querySelector('#utility [data-screen="${screen}"], #needs-slot [data-screen="${screen}"]').click()`)
        assert.ok(await until(`document.body.dataset.screen === "${screen}"`))
        const layout = await read(`(() => {
          const header = document.querySelector(".top")
          const project = header.querySelector("#project")
          const controls = [...header.querySelectorAll("button, summary, a, #project")]
            .filter(el => !el.closest("#utility") && el.checkVisibility())
          const boxes = controls.map(el => el.getBoundingClientRect()).sort((a, b) => a.left - b.left)
          const centers = boxes.map(box => box.top + box.height / 2)
          const newButton = header.querySelector("[data-compose-open]")
          return {
            short: header.offsetHeight <= 64,
            row: Math.max(...centers) - Math.min(...centers) <= 1,
            fits: boxes.every((box, i) => box.left >= (boxes[i - 1]?.right ?? 0) && box.right <= innerWidth),
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            project: project.checkVisibility() && getComputedStyle(project).textOverflow === "ellipsis",
            newButton: [newButton.offsetWidth, newButton.offsetHeight, /New/.test(newButton.getAttribute("aria-label"))],
            needs: document.querySelectorAll('.chrome [data-screen="needs"]').length,
            utility: [...document.querySelectorAll('#utility button')].map(button => button.getAttribute("aria-label")),
            menu: !!header.querySelector('summary[aria-label="More options"]')?.checkVisibility(),
          }
        })()`)
        assert.deepEqual(layout, {
            short: true, row: true, fits: true, overflow: false, project: false,
          newButton: [44, 44, true], needs: 1, utility: ["Home", "Activity", "Stats", "Agents"], menu: true,
        }, `${screen} at ${width}x${height}`)
      }
    }
    const key = async (key: string, windowsVirtualKeyCode: number) => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode, text: key === "Enter" ? "\r" : "" })
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode })
    }
    await send("Emulation.setFocusEmulationEnabled", { enabled: true })
    await read('document.querySelector("#status summary").focus()')
    await key("Tab", 9)
    assert.equal(await read("document.activeElement.getAttribute('aria-label')"), "More options")
    await key("Enter", 13)
    assert.equal(await read('document.querySelector("#phone-options").open'), true)
    assert.equal(await read(`(() => {
      const panel = document.querySelector(".phone-options-panel")
      const buttons = [...panel.querySelectorAll("button")]
      return buttons.length === 2 && buttons.every(button =>
        button.clientWidth === panel.clientWidth - 8 && button.scrollWidth <= button.clientWidth)
    })()`), true)
    await key("Tab", 9)
    assert.equal(await read('document.activeElement.matches("button[data-theme-toggle]")'), true)
    const theme = await read("document.documentElement.dataset.theme")
    await key("Enter", 13)
    assert.notEqual(await read("document.documentElement.dataset.theme"), theme)
    await key("Enter", 13)
    await key("Tab", 9)
    await key("Tab", 9)
    assert.equal(await read('document.activeElement.matches(`button#search-open[aria-label="Search (/)"]`)'), true)
    await key("Enter", 13)
    assert.equal(await read('document.activeElement.matches("#jump input")'), true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("multi-domain top bar stays one row at 1440 with Projects selected", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  assert.equal(p.cli(["domain", "install", "projects"]).code, 0)
  assert.equal(p.cli(["domain", "install", "product"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  board.file({ kind: "epic", title: "Ship", fields: { acceptance: "ok" } }, "roadmapper")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&domain=pm&dscreen=roadmap` })
    assert.ok(await until(`!!document.querySelector("[data-domain-switch]")`), "domain switcher")
    assert.ok(await until(`document.querySelector("[data-domain-switch] .domain-switch-label")?.textContent === "Projects"`), "Projects domain label")
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await new Promise((resolve) => setTimeout(resolve, 120))
    const row = await read(`(() => {
      const topOf = (sel) => document.querySelector(sel)?.getBoundingClientRect().top ?? null
      const identity = topOf(".identity")
      const status = topOf("#status")
      const compose = topOf("#compose-slot")
      const theme = topOf("[data-theme-toggle]")
      const switcher = topOf("[data-domain-switch]")
      const row1 = [identity, status, compose, theme].filter((n) => n != null)
      const lo = Math.min(...row1)
      const hi = Math.max(...row1)
      const summary = document.querySelector("[data-domain-switch] > summary")
      const caret = document.querySelector("[data-domain-switch] .caret")
      const sr = summary?.getBoundingClientRect()
      const cr = caret?.getBoundingClientRect()
      const caretInside = !!(sr && cr && cr.left >= sr.left - 1 && cr.right <= sr.right + 1)
      const topH = document.querySelector(".top")?.getBoundingClientRect().height ?? 0
      return { identity, status, compose, theme, switcher, sameRow: row1.length === 4 && hi - lo < 28, caretInside, topH, label: document.querySelector("[data-domain-switch] .domain-switch-label")?.textContent }
    })()`) as { sameRow: boolean; caretInside: boolean; label: string; topH: number }
    assert.equal(row.label, "Projects", JSON.stringify(row))
    assert.equal(row.sameRow, true, `1440 header row: ${JSON.stringify(row)}`)
    assert.equal(row.caretInside, true, `caret in pill: ${JSON.stringify(row)}`)
    assert.ok(row.topH <= 64, `top bar height: ${JSON.stringify(row)}`)
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

test("sticky Activity day headings clear the sticky chrome after scroll", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  for (let i = 0; i < 8; i++) {
    board.file({ kind: "task", title: `Day task ${i}` }, "builder")
  }
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector("#nav-host nav")`), "nav hoisted")
    await read(`document.querySelector('[data-screen="activity"]')?.click()`)
    assert.ok(await until(`!!document.querySelector(".screen > section > h2")`), "activity day heading")
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 330, deviceScaleFactor: 1, mobile: false })
    await new Promise((resolve) => setTimeout(resolve, 120))
    const initialTop = await read(`document.querySelector(".act-day > h2").getBoundingClientRect().top`) as number
    await read(`window.scrollTo(0, 120)`)
    await new Promise((resolve) => setTimeout(resolve, 80))
    const geom = await read(`(() => {
      const chrome = document.querySelector(".chrome")?.getBoundingClientRect()
      const heading = document.querySelector(".act-day > h2")
      const style = getComputedStyle(heading)
      return { chromeBottom: chrome?.bottom, headingTop: heading.getBoundingClientRect().top, top: style.top, position: style.position, scrollY }
    })()`) as { chromeBottom: number; headingTop: number; top: string; position: string; scrollY: number }
    assert.equal(geom.position, "sticky")
    assert.match(geom.top, /^\d+(\.\d+)?px$/)
    assert.ok(initialTop - geom.scrollY < parseFloat(geom.top) - 1, `heading must reach its sticky inset: ${JSON.stringify(geom)}`)
    assert.ok(Math.abs(geom.headingTop - parseFloat(geom.top)) <= 1, `heading did not stick: ${JSON.stringify(geom)}`)
    assert.ok(geom.headingTop + 0.5 >= geom.chromeBottom, `heading under chrome: ${JSON.stringify(geom)}`)
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

test("Home renders text safely, confirms once, and adapts with the Agents drawer", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(findChrome()!)
  const { send, read, until } = page
  const payload = '<img src=x onerror="window.__xss=1">'
  const fields = { id: "S-1", seen: { phase: "awaiting_approval", step: "Review", pendingHash: "hash" } }
  const proposals = ["Pending", "Stale", "Applied", "Queued", "Pending"].map((state, index) => ({
    id: String(index), action: "approve", domain: "engineering", kind: "spec_row",
    title: payload, fields, state, steps: ["Approve the spec"], createdAt: "2026-01-01",
  }))
  try {
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.writes = [];
      window.readOnly = false;
      const realFetch = window.fetch;
      window.fetch = async (path, init) => {
        if (path === "/api/pulse") return Response.json({domains: ["engineering", "product", "pm", "ops"].map(name => ({
          name, title: name, metric: {value: 22, label: "Records"}, context: "Project context", screen: "board", state: "Healthy", waiting: 0
        }))});
        if (path === "/api/chat" && init?.method !== "POST") return Response.json({
          write: !window.readOnly, messages: [{id: "x", role: "assistant", text: ${JSON.stringify(payload)}, at: "2026-01-01"}],
          proposals: ${JSON.stringify(proposals)}
        });
        if (init?.method === "POST") {
          window.writes.push(JSON.parse(init.body));
          return Response.json({queued: "request", requestId: "request"}, {status: 202});
        }
        return realFetch(path, init);
      };
    ` })
    await send("Page.navigate", { url: web.url })
    assert.ok(await until(`document.querySelectorAll(".pulse-tile").length === 4`))
    assert.equal(await read(`document.querySelector("#context").hidden`), true)
    assert.equal(await read(`document.querySelectorAll(".home img").length`), 0)
    assert.equal(await read(`typeof window.__xss`), "undefined")
    assert.equal(await read(`document.querySelector('[role=log] .message').textContent.includes(${JSON.stringify(payload)}) && document.querySelector(".proposal h3").textContent === ${JSON.stringify(payload)}`), true)
    assert.deepEqual(await read(`[...document.querySelectorAll("[data-confirm]")].map(b => b.disabled)`), [false, true, true, true, false])
    await read(`(() => { const b = document.querySelector("[data-confirm]"); b.click(); b.click(); })()`)
    assert.ok(await until(`window.writes.length === 1`))
    assert.deepEqual(await read("window.writes"), [{ action: "approve", ...fields, via: "web", proposalId: "0" }])
    await read(`document.querySelector(".proposal:last-child [data-dismiss]").click()`)
    assert.equal(await read(`document.querySelectorAll(".proposal").length`), 4)
    assert.equal(await read(`window.writes.length`), 1)
    await read(`window.readOnly = true; location.hash = "screen=home"`)
    assert.ok(await until(`document.querySelector(".chat-compose textarea").disabled`))
    assert.equal(await read(`[...document.querySelectorAll("[data-confirm]")].every(b => b.disabled)`), true)
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
    await read(`document.querySelector("[data-agents-open]").focus(); document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "A", bubbles: true}))`)
    assert.ok(await until(`document.querySelector("#agents-drawer")?.open`))
    await read(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key: "Tab", shiftKey: true, bubbles: true}))`)
    assert.equal(await read(`document.querySelector("#agents-drawer").contains(document.activeElement)`), true)
    for (const theme of ["dark", "light"]) {
      await read(`document.documentElement.dataset.theme = "${theme}"`)
      for (const width of [1440, 820, 390]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 })
        assert.ok(await until(`innerWidth === ${width}`))
        const layout = await read(`(() => {
          const pulse = getComputedStyle(document.querySelector(".pulse"));
          const drawer = document.querySelector("#agents-drawer");
          const motions = [drawer, document.querySelector(".pulse-tile")].map(el => [getComputedStyle(el).transitionDuration, getComputedStyle(el).animationDuration]);
          const controls = [...document.querySelectorAll(".identity, #status, #compose-slot, [data-agents-open], [data-theme-toggle]")].map(el => el.getBoundingClientRect());
          const headerFits = controls.every((a, i) => a.left >= 0 && a.right <= innerWidth && controls.slice(i + 1).every(b => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
          return [document.documentElement.scrollWidth === document.documentElement.clientWidth, pulse.gridTemplateColumns.split(" ").filter(track => parseFloat(track) > 0).length, pulse.scrollSnapType, drawer.offsetWidth, motions, headerFits];
        })()`)
        assert.deepEqual(layout, [true, width === 820 ? 2 : 4, width === 390 ? "x mandatory" : "none", width === 390 ? 390 : 420, [["0s", "0s"], ["0s", "0s"]], true])
      }
    }
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    assert.ok(await until(`!document.querySelector("#agents-drawer")?.open && document.activeElement.matches("[data-agents-open]")`))
    await read(`location.hash = "screen=agents"`)
    assert.ok(await until(`document.querySelector("#agents-drawer").open && document.querySelector(".home")`))
  } finally {
    await page.close()
    await web.close()
    rmSync(p.dir, { recursive: true, force: true })
  }
})

function contrastRatio(fg: string, bg: string): number {
  const channels = (color: string) => {
    const srgb = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(color)
    if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255]
    return (color.match(/[\d.]+/g)?.map(Number) ?? []).slice(0, 3)
  }
  const lin = (channel: number) => {
    const s = channel / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const lum = (color: string) => channels(color).reduce((sum, channel, i) => sum + lin(channel) * [0.2126, 0.7152, 0.0722][i]!, 0)
  const a = lum(fg)
  const b = lum(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function refuseInbox(root: string) {
  const dir = join(root, ".board", "inbox", "rejected")
  mkdirSync(dir, { recursive: true })
  const item = (id: string, target: string, message: string) => JSON.stringify({
    id, action: "approve", args: { id: target }, error: { code: "stale_approval", message },
  })
  writeFileSync(join(dir, "a.json"), item("0123456789abcdef", "T-1", "stale decision"))
  writeFileSync(join(dir, "b.json"), item("fedcba9876543210", "T-2", "locked record"))
}

test("Needs me keeps the same edges when the status pill warns, and that pill stays one square", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const page = await openChrome(browser)
  const { send, read, until } = page
  const edges = new Map<string, { left: number; right: number }>()
  const measure = `(() => {
    const button = document.querySelector("#needs-slot button").getBoundingClientRect()
    const pill = document.querySelector("#status .status-pill")
    const box = pill.getBoundingClientRect()
    const summary = pill.querySelector("summary")
    const project = document.querySelector("#project")
    return {
      left: button.left, right: button.right,
      pills: document.querySelectorAll("#status .status-pill").length,
      pillW: box.width, pillH: box.height,
      topH: document.querySelector(".top").getBoundingClientRect().height,
      label: summary.getAttribute("aria-label"),
      fg: getComputedStyle(summary).color,
      bg: getComputedStyle(pill).backgroundColor,
      project: getComputedStyle(project).display,
      title: project.getAttribute("title"),
      named: project.getAttribute("aria-label"),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })()`
  try {
    const modes: { name: string; start: () => Promise<{ url: string; close: () => Promise<void> }> }[] = [
      { name: "clear", start: async () => {
        const p = tmpProject()
        assert.equal(p.cli(["init"]).code, 0)
        return startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
      } },
      { name: "refused", start: async () => {
        const p = tmpProject()
        assert.equal(p.cli(["init"]).code, 0)
        refuseInbox(p.dir)
        return startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
      } },
      { name: "drift", start: async () => {
        const p = tmpProject()
        assert.equal(p.cli(["init"]).code, 0)
        return startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true, version: "9.9.9", plugin: Buffer.from("drift") })
      } },
    ]
    for (const mode of modes) {
      const web = await mode.start()
      try {
        await send("Page.navigate", { url: web.url })
        const menu = mode.name === "refused" ? "stale decision" : mode.name === "drift" ? "openboard doctor --fix" : "Runner stopped"
        assert.ok(await until(`(document.querySelector("#status")?.textContent ?? "").includes(${JSON.stringify(menu)})`), mode.name)
        for (const theme of ["dark", "light"]) {
          await read(`document.documentElement.dataset.theme = "${theme}"`)
          for (const width of [1440, 820, 390]) {
            await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 })
            await new Promise((resolve) => setTimeout(resolve, 140))
            const box = await read(measure) as {
              left: number; right: number; pills: number; pillW: number; pillH: number; topH: number
              label: string; fg: string; bg: string; project: string; title: string; named: string; overflow: number
            }
            assert.equal(box.pills, 1, `${mode.name} ${theme} ${width}`)
            assert.equal(box.label, "Runner stopped")
            assert.ok(Math.abs(box.pillW - box.pillH) <= 1, `pill ${box.pillW}x${box.pillH}`)
            assert.ok(box.topH <= 64, `header ${box.topH}`)
            assert.equal(box.overflow, 0)
            assert.ok(contrastRatio(box.fg, box.bg) >= 4.5, `${mode.name} ${theme} ${box.fg} on ${box.bg}`)
            assert.equal(box.project === "none", width <= 820, `${width} project ${box.project}`)
            if (width <= 820) assert.equal(box.title, box.named)
            const key = `${theme}:${width}`
            const prev = edges.get(key)
            if (prev) {
              assert.ok(Math.abs(prev.left - box.left) <= 0.5 && Math.abs(prev.right - box.right) <= 0.5, `${key} ${mode.name} ${box.left},${box.right} vs ${prev.left},${prev.right}`)
            } else edges.set(key, { left: box.left, right: box.right })
          }
        }
      } finally {
        await web.close()
      }
    }
  } finally {
    await page.close()
  }
})

test("the rejected notice keeps Copy on one row at 820 and 390", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  refuseInbox(p.dir)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector(".notice .copy button")`))
    for (const width of [820, 390]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 })
      await new Promise((resolve) => setTimeout(resolve, 140))
      const row = await read(`(() => {
        const button = document.querySelector(".notice .copy button")
        const icon = button.querySelector("svg").getBoundingClientRect()
        const text = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
        const range = document.createRange()
        range.selectNodeContents(text)
        const label = range.getBoundingClientRect()
        const box = button.getBoundingClientRect()
        return {
          sameRow: Math.abs((icon.top + icon.bottom) / 2 - (label.top + label.bottom) / 2) < 2 && label.left > icon.left,
          oneLine: label.height <= 24 && box.height <= 48,
          height: box.height,
          labelH: label.height,
        }
      })()`) as { sameRow: boolean; oneLine: boolean; height: number; labelH: number }
      assert.equal(row.sameRow, true, `${width} ${JSON.stringify(row)}`)
      assert.equal(row.oneLine, true, `${width} ${JSON.stringify(row)}`)
    }
  } finally {
    await page.close()
    await web.close()
  }
})
