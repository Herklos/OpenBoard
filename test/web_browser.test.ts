import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import vm from "node:vm"
import { loadConfig } from "../src/config.ts"
import { acquireLock } from "../src/lock.ts"
import { Board } from "../src/store.ts"
import { A, B, findChrome, tmpProject } from "./helpers.ts"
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

    assert.match(page.body, /id="app"/)
    assert.doesNotMatch(page.body, /<script(?![^>]*\ssrc=)/)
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

test("the status pill keeps short text at 390 and 360", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    assert.equal(await page.until(`document.querySelector("[data-status]")`), true)
    for (const width of [390, 360]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: true })
      const probe = await page.read(`(() => {
        const bar = document.querySelector(".bar")
        const pill = document.querySelector("[data-status]")
        const dot = pill?.querySelector(".status-dot")
        const labels = [...(pill?.querySelectorAll(".status-text, .status-short") ?? [])]
        const visible = labels.find((node) => {
          const style = getComputedStyle(node)
          return style.display !== "none" && style.visibility !== "hidden" && node.getClientRects().length > 0 && style.position !== "absolute"
        })
        const bottom = document.querySelector("[data-bottom]")
        const present = ["a.brand", ".domain", "[data-slot='status']", "[data-slot='search']", "[data-slot='new']"].map((sel) => Boolean(document.querySelector(sel)))
        return {
          text: visible?.textContent ?? "",
          label: visible ? visible.getBoundingClientRect().width : 0,
          dot: dot ? dot.getBoundingClientRect().width : 0,
          font: visible ? parseFloat(getComputedStyle(visible).fontSize) : 0,
          truncated: visible ? visible.scrollWidth > visible.clientWidth + 1 : true,
          lines: visible ? visible.getClientRects().length : 0,
          pillH: pill ? pill.getBoundingClientRect().height : 0,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          bottom: Boolean(bottom && getComputedStyle(bottom).display !== "none"),
          present,
          barW: bar ? bar.getBoundingClientRect().width : 0,
        }
      })()`) as { text: string; label: number; dot: number; font: number; truncated: boolean; lines: number; pillH: number; overflow: boolean; bottom: boolean; present: boolean[]; barW: number }
      assert.equal(probe.text, "No board server", `${width} text`)
      assert.ok(probe.label > probe.dot, `${width} label ${probe.label} dot ${probe.dot}`)
      assert.ok(probe.font >= 12, `${width} font ${probe.font}`)
      assert.equal(probe.truncated, false, `${width} truncated`)
      assert.equal(probe.lines, 1, `${width} lines`)
      assert.ok(Math.abs(probe.pillH - 44) <= 1, `${width} height ${probe.pillH}`)
      assert.equal(probe.overflow, false, `${width} overflow`)
      assert.equal(probe.bottom, true, `${width} bottom`)
      assert.deepEqual(probe.present, [true, true, true, true, true], `${width} bar`)
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    const wide = await page.read(`document.querySelector("[data-status]")?.getBoundingClientRect().height ?? 0`) as number
    assert.ok(Math.abs(wide - 40) <= 1, `wide height ${wide}`)
  } finally {
    await page.close()
    await web.close()
  }
})

