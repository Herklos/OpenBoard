import assert from "node:assert/strict"
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import vm from "node:vm"
import { ChatStore } from "../src/chat.ts"
import { loadConfig } from "../src/config.ts"
import { addAgentNote } from "../src/context.ts"
import { acquireLock } from "../src/lock.ts"
import { Board } from "../src/store.ts"
import { A, B, approvedSpecAndTask, attachChromePage, findChrome, stylesReadySource, themeReadySource, tmpProject, openChromeSession, waitForMounted } from "./helpers.ts"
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
    assert.match(page.body, /\/_expo\/static\/js\/web\//)
    const src = page.body.match(/src="(\/_expo\/static\/js\/web\/[^"]+)"/)?.[1]
    assert.ok(src)
    const script = await call(web.port, src!)
    assert.equal(script.status, 200)
    assert.match(script.headers["content-type"] ?? "", /javascript/)
    const legacy = await call(web.port, "/legacy")
    assert.match(legacy.body, /src="\/app\.js"/)
    const denied = await call(web.port, "/api/snapshot")
    assert.equal(denied.status, 401)
    const allowed = await call(web.port, "/api/snapshot", { authorization: `Bearer ${web.token}` })
    assert.equal(allowed.status, 200)
    const snap = JSON.parse(allowed.body) as { views: { needs?: unknown } }
    assert.ok(snap.views.needs)
  } finally {
    await web.close()
  }
})

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "web-browser")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  const until = async (expression: string) => {
    const end = Date.now() + STATE_CEILING_MS
    while (Date.now() < end) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await page.close() } }
}

test("headless Chrome loads Needs me and drops the token from the address bar", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  const { send, read } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    const until = Date.now() + STATE_CEILING_MS
    let href = ""
    let heading = ""
    while (Date.now() < until) {
      href = String(await read("location.href") ?? "")
      heading = String(await read("document.querySelector('[role=heading]')?.textContent || ''") ?? "")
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

test("the two surfaces use the new shell at 1280 and 390", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; location.hash = "#/"; true`)
        assert.equal(await page.until(`document.querySelector("h1")?.textContent?.includes("Home")`), true, `${theme} ${width}`)
        const bar = await page.read(`(() => {
          const vis = (node) => { const copy = node.cloneNode(true); copy.querySelectorAll(".vh").forEach((n) => n.remove()); return (copy.textContent || "").replace(/\\s+/g, " ").trim() }
          const links = [...document.querySelectorAll(".nav-links a")]
          const nav = links.map(vis)
          const bottom = document.querySelector("[data-bottom]")
          const bottomShown = Boolean(bottom && getComputedStyle(bottom).display !== "none")
          const bottomItems = [...document.querySelectorAll("[data-bottom] a, [data-bottom] button")].map(vis)
          const slots = [...document.querySelectorAll("[data-slot]")].map((node) => node.getAttribute("data-slot"))
          const needs = (links.find((a) => (a.textContent || "").includes("Needs me"))?.textContent || "").replace(/\\s+/g, " ").trim()
          return { nav, bottomShown, bottomItems, domain: Boolean(document.querySelector(".domain, .domain-switch")), slots, current: document.querySelector("a.brand")?.getAttribute("aria-current") ?? "", needs }
        })()`) as { nav: string[]; bottomShown: boolean; bottomItems: string[]; domain: boolean; slots: string[]; current: string; needs: string }
        assert.deepEqual(bar.nav, ["Product", "Board", "Needs me"], `${theme} ${width}`)
        assert.match(bar.needs, /^Needs me: \d+ stuck now, \d+ approvals, \d+ rejected files?/)
        assert.equal(bar.domain, false, `${theme} ${width}`)
        assert.equal(bar.slots.includes("activity"), false, `${theme} ${width}`)
        assert.equal(bar.slots.includes("stats"), false, `${theme} ${width}`)
        assert.equal(bar.current, "page", `${theme} ${width}`)
        assert.equal(bar.bottomShown, width < 480, `${theme} ${width}`)
        if (width < 480) assert.deepEqual(bar.bottomItems, ["Home", "Product", "Board", "Needs me", "More"], `${theme} ${width}`)
        await page.read(axeSource)
        await page.read(stylesReadySource)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width}`)
      }
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    const today = await page.read(`document.querySelector("a.today .vh")?.textContent?.trim()`) as string
    const activity = await page.read(`document.querySelector("a.home-activity .vh")?.textContent?.trim()`) as string
    assert.equal(today, "Today, open Stats")
    assert.equal(activity, "Activity, open Activity")
    await page.read(`document.querySelector("a.today")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("h1")?.textContent === "Stats"`), true)
    assert.equal(await page.read(`document.querySelector(".back-home")?.textContent`), "‹ Home")
    assert.match(String(await page.read(`document.body.innerText`)), /Opened from Home/)
    assert.equal(await page.read(`document.querySelector(".nav-links a[aria-current='page']")`), null)
    await page.read(`document.querySelector(".back-home")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    await page.read(`document.querySelector("a.home-activity")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("h1")?.textContent === "Activity"`), true)
    assert.match(String(await page.read(`location.hash`)), /\/activity/)
    await page.read(`location.hash = "#/product/signals"; true`)
    assert.equal(await page.until(`document.querySelector("[role='tab'][aria-selected='true']")?.textContent === "Signals"`), true)
    await page.read(`document.querySelector("[role='tablist'] a[href='#/product/decisions']")?.click(); true`)
    assert.equal(await page.until(`location.hash.includes("/product/decisions")`), true)
    await page.read(`location.hash = "#/"; true`)
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    await page.read(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true })); true`)
    assert.equal(await page.until(`location.hash.includes("/board") && document.querySelector("h1")?.textContent === "Board"`), true)
    const label = await page.read(`document.querySelector("[data-slot='new'] button")?.getAttribute("aria-label")`) as string
    assert.equal(label, "New task")
  } finally {
    await page.close()
    await web.close()
  }
})

test("the agents pill stays a control under 820", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await page.until(`document.querySelector("[data-slot='agents'] button")`), true)
    for (const width of [390, 360]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: true })
      const probe = await page.read(`(() => {
        const bar = document.querySelector(".bar")
        const pill = document.querySelector("[data-slot='agents'] button")
        const words = pill?.querySelector(".agents-words")
        const wordStyle = words ? getComputedStyle(words) : null
        const wordsHidden = Boolean(wordStyle && wordStyle.position === "absolute")
        const bottom = document.querySelector("[data-bottom]")
        const present = ["a.brand", "[data-slot='agents']", "[data-slot='search']", "[data-slot='new']"].map((sel) => Boolean(document.querySelector(sel)))
        const settings = document.querySelector("[data-slot='settings']")
        const settingsShown = Boolean(settings && getComputedStyle(settings).display !== "none")
        return {
          name: pill?.getAttribute("aria-label") ?? "",
          wordsHidden,
          pillH: pill ? pill.getBoundingClientRect().height : 0,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          bottom: Boolean(bottom && getComputedStyle(bottom).display !== "none"),
          present,
          settingsShown,
          domain: Boolean(document.querySelector(".domain")),
          barW: bar ? bar.getBoundingClientRect().width : 0,
        }
      })()`) as { name: string; wordsHidden: boolean; pillH: number; overflow: boolean; bottom: boolean; present: boolean[]; settingsShown: boolean; domain: boolean; barW: number }
      assert.equal(probe.name, "No board server", `${width} name`)
      assert.equal(probe.wordsHidden, true, `${width} words`)
      assert.ok(probe.pillH >= 32, `${width} height ${probe.pillH}`)
      assert.equal(probe.overflow, false, `${width} overflow`)
      assert.equal(probe.bottom, true, `${width} bottom`)
      assert.equal(probe.domain, false, `${width} domain`)
      assert.equal(probe.settingsShown, false, `${width} settings`)
      assert.deepEqual(probe.present, [true, true, true, true], `${width} bar`)
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    const wide = await page.read(`document.querySelector("[data-slot='agents'] button")?.getBoundingClientRect().height ?? 0`) as number
    assert.ok(Math.abs(wide - 36) <= 2, `wide height ${wide}`)
  } finally {
    await page.close()
    await web.close()
  }
})

const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

test("the orchestrator footer, proposal header and bubbles match the artboard", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  const boardDir = join(project.dir, ".board")
  try {
    const chat = new ChatStore(boardDir)
    const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try {
      const now = new Date()
      chat.message("user", "Cancel S-1\nplease", now)
      chat.message("assistant", "1. Leave it\n2. Nothing else", now)
      chat.propose(board, { action: "cancel", fields: { id: "S-1", note: "duplicate" }, title: "Cancel S-1", steps: ["Cancel S-1"] }, now)
      for (let n = 0; n < 24; n++) chat.message("assistant", `Line ${n}\nkeeps its break and stays long enough to scroll the log`, new Date(now.getTime() + n))
    } finally { board.close() }
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='app-shell']")) && (document.body?.innerText || "").includes("Board")`), true)
    await page.read(`(() => {
      const event = new KeyboardEvent("keydown", { key: "j", code: "KeyJ", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true })
      window.dispatchEvent(event)
      document.dispatchEvent(event)
      return true
    })()`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='orchestrator'], [data-orchestrator]"))`), true)
    assert.equal(await page.until(`(document.querySelector("[data-testid='orchestrator']")?.innerText || document.querySelector("[data-orchestrator]")?.innerText || document.querySelector(".drawer")?.innerText || "").includes("Board · Cancel S-1") && [...document.querySelectorAll(".orch-foot p")].some((node) => /to send/.test(node.textContent || ""))`), true)
    await page.read(stylesReadySource)
    await page.read(axeSource)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 700, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        const layout = await page.read(`(() => {
          const box = document.querySelector(".orch-foot textarea")
          const send = [...document.querySelectorAll(".orch-foot button")].find((node) => node.textContent.trim() === "Send")
          const hint = [...document.querySelectorAll(".orch-foot p")].find((node) => /to send|opens this panel|J to close/.test(node.textContent || ""))
          const bubble = document.querySelector(".bubble-assistant")
          const log = document.querySelector(".drawer-body")
          const a = box.getBoundingClientRect()
          const b = send.getBoundingClientRect()
          return {
            row: a.right <= b.left + 1 && a.top < b.bottom && b.top < a.bottom && Math.abs(a.bottom - b.bottom) <= 8,
            hint: hint ? getComputedStyle(hint).textAlign : "",
            wrap: bubble ? getComputedStyle(bubble).whiteSpace : "",
            tab: log ? log.getAttribute("tabindex") : "",
            name: log ? log.getAttribute("aria-label") : "",
            scroll: log ? log.scrollHeight > log.clientHeight : false,
          }
        })()`) as { row: boolean; hint: string; wrap: string; tab: string; name: string; scroll: boolean }
        assert.equal(layout.row, true, `${width} ${theme}`)
        assert.equal(layout.hint, "left", `${width} ${theme}`)
        assert.equal(layout.wrap, "pre-wrap", `${width} ${theme}`)
        assert.equal(layout.tab, "0")
        assert.ok(layout.name)
        assert.equal(layout.scroll, true, `${width} ${theme}`)
        await page.read(stylesReadySource)
        const axe = await page.read(`axe.run(document.querySelector("[data-testid='orchestrator']") || document.querySelector(".drawer"), { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await page.until(`document.querySelector("h1")?.textContent?.includes("Home")`), true)
    await page.read(`document.querySelector(".ask-bar")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".drawer")?.innerText?.includes("Board · Cancel S-1")`), true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("styles ready waits until finite animations and transitions finish", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: "about:blank" })
    assert.equal(await page.until(`document.body`), true)
    await page.read(`(() => {
      const style = document.createElement("style")
      style.textContent = "@keyframes fade { from { opacity: 0 } to { opacity: 1 } } #fade { animation: fade 500ms linear forwards } #spin { animation: fade 500ms linear infinite }"
      document.head.append(style)
      const fade = document.createElement("p")
      fade.id = "fade"
      fade.textContent = "fade"
      const spin = document.createElement("p")
      spin.id = "spin"
      spin.textContent = "spin"
      document.body.append(fade, spin)
      fade.style.transition = "color 400ms linear"
      fade.style.color = "rgb(0, 0, 0)"
      return true
    })()`)
    assert.equal(await page.until(`document.getAnimations().some((anim) => anim.playState === "running" && anim.effect && anim.effect.getTiming && anim.effect.getTiming().iterations !== Infinity)`), true)
    const started = Date.now()
    await page.read(stylesReadySource)
    const elapsed = Date.now() - started
    const state = await page.read(`(() => {
      const finite = document.getAnimations().filter((anim) => !(anim.effect && anim.effect.getTiming && anim.effect.getTiming().iterations === Infinity))
      return { finiteRunning: finite.some((anim) => anim.playState === "running"), infinite: document.getAnimations().some((anim) => anim.playState === "running") }
    })()`) as { finiteRunning: boolean; infinite: boolean }
    assert.equal(state.finiteRunning, false)
    assert.equal(state.infinite, true)
    assert.ok(elapsed >= 300 && elapsed < 1500, `elapsed ${elapsed}`)
  } finally {
    await page.close()
  }
})

test("the orchestrator drawer is above the bar and axe-clean at 1280 and 390", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  const boardDir = join(project.dir, ".board")
  const reset = () => { rmSync(join(boardDir, "chat/primary.ndjson"), { force: true }); return new ChatStore(boardDir) }
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.querySelector(".ask-bar")) && (document.body?.innerText || "").includes("Board")`), true)
    await page.read(`document.querySelector(".ask-bar")?.click(); true`)
    assert.equal(await page.until(`document.activeElement?.tagName === "TEXTAREA"`), true)
    await page.read(`document.querySelector("[data-slot='search'] button")?.click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[role='dialog'] input, [role='dialog'] textarea"))`), true)
    await page.read(`(() => { document.querySelector("[role='dialog'] input, [role='dialog'] textarea")?.focus(); window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true })); return true })()`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-orchestrator]")) && document.activeElement?.tagName === "TEXTAREA"`), true)
    const hit = await page.read(`(() => {
      const close = document.querySelector("[data-testid='orchestrator'] [aria-label='Close'], .drawer [aria-label='Close']")
      const bar = document.querySelector("[data-testid='app-shell'], header.shell")
      const drawer = document.querySelector("[data-testid='orchestrator'], .drawer")
      const stack = (node) => { let z = 0; for (let cur = node; cur && cur !== document.body; cur = cur.parentElement) { const value = Number(getComputedStyle(cur).zIndex); if (Number.isFinite(value) && value > z) z = value } return z }
      const rect = close.getBoundingClientRect()
      const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return { hit: close.contains(top) || top === close, bar: stack(bar), drawer: stack(drawer) }
    })()`) as { hit: boolean; bar: number; drawer: number }
    assert.equal(hit.hit, true)
    assert.ok(hit.drawer > hit.bar)
    await page.read(stylesReadySource)
    await page.read(axeSource)
    const scenes = ["empty", "reply", "states", "limit"] as const
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        for (const scene of scenes) {
          const chat = reset()
          const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
          try {
            if (scene === "reply") chat.message("user", "hello orchestrator", new Date())
            if (scene === "states" || scene === "limit") {
              const now = new Date()
              chat.message("user", "plan", now)
              chat.message("assistant", "here", now)
              if (scene === "states") {
                const filed = board.file({ kind: "decision", title: "Keep" }, "owner")
                chat.propose(board, { action: "runner_stop", fields: {}, title: "Stop the runner", steps: ["Stop it"] }, now)
                const expired = chat.propose(board, { action: "runner_resume", fields: {}, title: "Resume later", steps: ["Resume it"] }, new Date(now.getTime() - 86_400_001))
                assert.ok(expired)
                const rejected = chat.propose(board, { action: "runner_stop", fields: {}, title: "Do not stop", steps: ["Leave it"] }, now)
                chat.resolve(rejected.id, "Rejected")
                const applied = chat.propose(board, { action: "requeue", fields: { id: filed.id }, title: "Send back", steps: ["Requeue it"] }, now)
                chat.resolve(applied.id, "Applied")
              } else {
                for (let n = 1; n <= 6; n++) chat.propose(board, { action: "runner_stop", fields: {}, title: `Stop ${n}`, steps: ["Stop it"] }, now)
              }
            }
          } finally { board.close() }
          const needle = scene === "empty" ? "Ask about the board" : scene === "reply" ? "Writing a reply" : scene === "limit" ? "Limit reached: 6 proposals this turn" : "Resume later"
          assert.equal(await page.until(`document.querySelector(".drawer")?.innerText?.includes(${JSON.stringify(needle)})`), true, `${scene} ${theme} ${width}`)
          if (scene === "states") {
            const buttons = String(await page.read(`document.querySelector(".drawer")?.innerText || ""`) ?? "")
            assert.match(buttons, /Confirm/)
            assert.match(buttons, /Ask again/)
            assert.equal(await page.read(`Boolean(document.querySelector(".drawer button[aria-label='Stop']"))`), false)
          }
          await page.read(stylesReadySource)
          assert.equal(await page.until(themeReadySource(theme)), true, `${scene} ${theme} ${width} theme`)
          const axe = await page.read(`axe.run(document.querySelector(".drawer"), { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id + " " + item.help + " " + item.nodes.slice(0, 2).map((node) => node.target.join(" ")).join(" | ")))`) as string[]
          assert.deepEqual(axe, [], `${scene} ${theme} ${width} ${axe?.join("; ")}`)
          const contrast = await page.read(`(() => {
            const lum = (rgb) => {
              const parts = String(rgb).match(/\\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0]
              const channel = (value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
              return 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
            }
            const failures = []
            for (const node of document.querySelectorAll(".drawer *")) {
              if (![...node.childNodes].some((child) => child.nodeType === 3 && (child.textContent || "").trim())) continue
              const style = getComputedStyle(node)
              const fg = lum(style.color)
              let bgNode = node
              let bg = style.backgroundColor
              while (bgNode && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) { bgNode = bgNode.parentElement; bg = bgNode ? getComputedStyle(bgNode).backgroundColor : bg }
              const ratio = (Math.max(fg, lum(bg)) + 0.05) / (Math.min(fg, lum(bg)) + 0.05)
              if (ratio < 4.5) failures.push((node.textContent || "").trim().slice(0, 40) + " " + ratio.toFixed(2))
            }
            return failures
          })()`) as string[]
          assert.deepEqual(contrast, [], `${scene} ${theme} ${width}`)
        }
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("a card or record hash keeps the Board on screen", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const store = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  const filed = store.file({ kind: "task", title: "Stay on board", body: "Testing task" }, "owner")
  store.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  const boardUp = `[...document.querySelectorAll("[role='tab']")].some((el) => (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-selected") === "selected") && (el.textContent || "").trim() === "Board") && (document.querySelector("[data-testid='card-detail']")?.innerText || "").includes(${JSON.stringify(filed.id)})`
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board&card=${encodeURIComponent(filed.id)}` })
    assert.equal(await page.until(boardUp), true)
    await page.read(`location.hash = ${JSON.stringify(`record=${filed.id}`)}; true`)
    assert.equal(await page.until(boardUp), true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("a finished checklist keeps its header and Context type matches the artboard", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "engineering"]).code, 0)
  const boardDir = join(project.dir, ".board")
  writeFileSync(join(boardDir, "context.yaml"), "pitch: Turns open-source crypto trading strategies into bots anyone can run.\nstage: MVP\nfocus: Ship the 0.5 mobile app\nguidance: Prefer small specs.\n")
  addAgentNote(boardDir, "planner", "How the build works", "esbuild bundles src/web into generated.ts; run npm run build before tests. The note body is long enough to wrap onto a second line in the card.")
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  board.note("server_started", { pid: 1 })
  board.file({ kind: "spec_row", title: "First spec" }, "owner")
  board.note("runner_started", { role: "builder", session: "ses-1" })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  const axeRun = `axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`
  const measure = `(() => {
    const px = (value) => Math.round(parseFloat(value))
    const fields = [...document.querySelectorAll(".context-form .field")]
    const rows = fields.map((field) => {
      const line = field.querySelector(".field-line") || field.querySelector(":scope > span")
      const label = line?.querySelector("label") || line
      const control = field.querySelector("input, textarea, .segmented")
      const count = line?.querySelector(".count, .hot")
      if (!label || !control) return null
      const labelStyle = getComputedStyle(label)
      const countStyle = count ? getComputedStyle(count) : null
      return {
        name: (label.textContent || "").trim(),
        size: px(labelStyle.fontSize),
        weight: Number(labelStyle.fontWeight),
        gap: Math.round(control.getBoundingClientRect().top - line.getBoundingClientRect().bottom),
        countSize: countStyle ? px(countStyle.fontSize) : null,
        countColor: countStyle ? countStyle.color : null,
        controlBottom: control.getBoundingClientRect().bottom,
      }
    }).filter(Boolean)
    const gaps = []
    for (let i = 1; i < rows.length; i++) gaps.push(Math.round(fields[i].getBoundingClientRect().top - rows[i - 1].controlBottom))
    const callout = document.querySelector(".context-info .callout > span:not(.callout-title)")
    const body = px(getComputedStyle(document.body).fontSize)
    const note = document.querySelector(".note-row")
    const title = note?.querySelector("strong")
    const meta = note?.querySelector(".meta")
    const text = note?.querySelector(".clamp")
    const del = note?.querySelector("button")
    const probe = document.createElement("i")
    probe.style.color = "var(--ink-3)"
    document.body.append(probe)
    const ink3 = getComputedStyle(probe).color
    probe.remove()
    return {
      rows,
      gaps,
      callout: callout ? px(getComputedStyle(callout).fontSize) : 0,
      body,
      title: title ? { size: px(getComputedStyle(title).fontSize), weight: Number(getComputedStyle(title).fontWeight) } : null,
      meta: meta ? px(getComputedStyle(meta).fontSize) : 0,
      text: text ? { size: px(getComputedStyle(text).fontSize), clamp: getComputedStyle(text).webkitLineClamp } : null,
      deletePaths: del ? [...del.querySelectorAll("path")].map((path) => path.getAttribute("d")) : [],
      ink3,
    }
  })()`
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await page.until(`document.querySelector("[data-setup='done'] .callout")?.textContent?.includes("All set")`), true)
    const setup = await page.read(`(() => {
      const card = document.querySelector("[data-setup='done']")
      const bar = card?.querySelector("[role='progressbar']")
      return {
        title: card?.querySelector("h2")?.textContent || "",
        count: card?.querySelector(".setup-count")?.textContent || "",
        dismiss: Boolean(card?.querySelector("button[aria-label='Dismiss']")),
        now: bar?.getAttribute("aria-valuenow") || "",
        segments: bar?.querySelectorAll("i").length || 0,
        on: bar?.querySelectorAll("i.on").length || 0,
        rows: card?.querySelectorAll(".setup-row").length || 0,
        close: Boolean(card?.querySelector("button[aria-label='Close checklist']")),
      }
    })()`) as { title: string; count: string; dismiss: boolean; now: string; segments: number; on: number; rows: number; close: boolean }
    assert.equal(setup.title, "Set up this board")
    assert.match(setup.count, /5 of 5/)
    assert.equal(setup.dismiss, true)
    assert.equal(setup.now, "5")
    assert.equal(setup.segments, 5)
    assert.equal(setup.on, 5)
    assert.equal(setup.rows, 0)
    assert.equal(setup.close, true)
    await page.read(stylesReadySource)
    await page.read(axeSource)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        const axe = await page.read(axeRun) as string[]
        assert.deepEqual(axe, [], `checklist ${theme} ${width}`)
      }
    }
    const contextReady = `document.querySelector("h1")?.textContent === "Product" && document.querySelector("[data-context] h2")?.textContent === "Context" && Boolean(document.querySelector(".note-row")) && document.querySelector("main")?.getAttribute("data-dim") !== "true"`
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy?v=context#t=${web.token}&domain=general&dscreen=context` })
    assert.equal(await waitForMounted(page, contextReady, { search: "?v=context", timeout: 30_000 }), true)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        assert.equal(await waitForMounted(page, contextReady, { search: "?v=context", timeout: 15_000 }), true, `context ${theme} ${width} ready`)
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        assert.equal(await page.until(themeReadySource(theme)), true, `context ${theme} ${width} theme`)
        const box = await page.read(measure) as {
          rows: { name: string; size: number; weight: number; gap: number; countSize: number | null; countColor: string | null; controlBottom: number }[]
          gaps: number[]
          callout: number
          body: number
          title: { size: number; weight: number }
          meta: number
          text: { size: number; clamp: string }
          deletePaths: string[]
          ink3: string
        }
        assert.deepEqual(box.rows.map((row) => row.name), ["Pitch", "Stage", "Current focus", "Agent guidance"], `${theme} ${width}`)
        for (const row of box.rows) {
          assert.equal(row.size, 14, `${theme} ${width} ${row.name}`)
          assert.equal(row.weight, 500, row.name)
          assert.equal(row.gap, 6, `${theme} ${width} ${row.name}`)
          if (row.countSize != null) {
            assert.equal(row.countSize, 12, row.name)
            assert.equal(row.countColor, box.ink3, row.name)
          }
        }
        for (const gap of box.gaps) assert.equal(gap, 20, `${theme} ${width} group`)
        assert.ok(box.callout >= 13 && box.callout <= 14, String(box.callout))
        assert.notEqual(box.callout, box.body)
        assert.equal(box.title.size, 14)
        assert.ok(box.title.weight >= 600)
        assert.equal(box.meta, 12)
        assert.equal(box.text.size, 13)
        assert.equal(box.text.clamp, "2")
        assert.deepEqual(box.deletePaths, ["M18 6 6 18", "m6 6 12 12"])
        if (!await page.read(`typeof window.axe === "object"`)) await page.read(axeSource)
        const axe = await page.read(axeRun) as string[]
        assert.deepEqual(axe, [], `context ${theme} ${width}`)
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("rejected inbox files open Needs me from the Agents popover and Retry and Dismiss update the list", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const rejected = join(boardDir, "inbox", "rejected")
  mkdirSync(rejected, { recursive: true })
  const dismissId = "aaaaaaaaaaaaaaaa"
  const retryId = "bbbbbbbbbbbbbbbb"
  const writeRejected = (id: string, action: string) => {
    writeFileSync(join(rejected, `20260601T120000000Z-${id}.json`), JSON.stringify({
      version: 1, id, created_at: "2026-06-01T12:00:00.000Z", by: { user: "u" },
      action, args: { id: "S-1" }, error: { code: "stale_approval", message: "The card changed.", next: "Open it again." },
    }) + "\n")
  }
  writeRejected(dismissId, "approve")
  writeRejected(retryId, "requeue")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const lock = acquireLock(join(boardDir, "log"))
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("[data-status]")?.tagName === "BUTTON"`), true)
    assert.equal(String(await page.read(`document.querySelector("[data-status]")?.textContent || ""`)).includes("rejected"), false)
    await page.read(`document.querySelector("[data-status]").click(); true`)
    assert.equal(await page.until(`(document.querySelector("[data-agents-pop] .ap-strip")?.textContent || "").includes("rejected inbox file")`), true)
    await page.read(`document.querySelector("[data-agents-pop] .ap-strip").click(); true`)
    assert.equal(await page.until(`location.hash.includes("/needs") && (document.querySelector("[data-rejected-files]")?.innerText || "").includes("The card changed.")`), true)
    const text = String(await page.read(`document.querySelector("[data-rejected-files]")?.innerText || ""`) ?? "")
    assert.match(text, /Rejected inbox files/)
    assert.match(text, /approve/)
    assert.match(text, /S-1/)
    assert.match(text, /Open it again/)
    assert.match(text, /\.board\/inbox\/rejected\//)
    await page.read(`(() => { const row = [...document.querySelectorAll("[data-rejected-files] li")].find((item) => item.innerText.includes("approve")); row.querySelector("[aria-label='Dismiss']").click(); return true })()`)
    assert.equal(await page.until(`!(document.querySelector("[data-rejected-files]")?.innerText || "").includes("approve")`), true)
    await page.read(`(() => { const row = [...document.querySelectorAll("[data-rejected-files] li")].find((item) => item.innerText.includes("requeue")); row.querySelector("[aria-label='Retry']").click(); return true })()`)
    assert.equal(await page.until(`!document.querySelector("[data-rejected-files]")`), true)
    const waiting = readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json"))
    assert.equal(waiting.length, 1)
    const queued = JSON.parse(readFileSync(join(boardDir, "inbox", waiting[0]!), "utf8")) as { action: string; error?: unknown }
    assert.equal(queued.action, "requeue")
    assert.equal(queued.error, undefined)
    assert.equal(readdirSync(rejected).some((name) => name.includes(retryId)), false)
  } finally {
    lock?.release()
    await page.close()
    await web.close()
  }
})

test("an agent card opens filtered activity and its timeline link opens the drawer", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  const { s } = approvedSpecAndTask({ board } as never)
  const card = board.file({ kind: "task", title: "Build the ledger", cites: [s.id] }, "planner")
  board.claim("builder", A, card.id)
  board.note("runner_started", { role: "builder", session: A.session })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=agents` })
    assert.equal(await page.until(`document.querySelector("[data-agent='builder']")`), true)
    const gap = await page.read(`(() => {
      const kids = [...document.querySelector("[data-agents]").children].filter((node) => node.matches(".metrics, .card"))
      let min = Infinity
      for (let i = 1; i < kids.length; i++) min = Math.min(min, kids[i].getBoundingClientRect().top - kids[i - 1].getBoundingClientRect().bottom)
      return min
    })()`) as number
    assert.ok(gap > 0, String(gap))
    assert.equal(await page.until(`document.querySelector("[data-idle] [data-agent]")`), true)
    await page.read(readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8"))
    const listViolations = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.id === "list").map((item) => item.id + " " + item.nodes.map((node) => node.target.join(" ")).join(" | ")))`) as string[]
    assert.deepEqual(listViolations, [], listViolations?.join("; "))
    const idleRole = String(await page.read(`document.querySelector("[data-idle] [data-agent]").getAttribute("data-agent")`) ?? "")
    await page.read(`(() => {
      const row = document.querySelector("[data-idle] [data-agent='" + ${JSON.stringify(idleRole)} + "']")
      const target = row.querySelector("button, a")
      target.focus()
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      return true
    })()`)
    assert.equal(await page.until(`location.hash.includes("/activity") && location.hash.includes(${JSON.stringify("q=" + idleRole)})`), true)
    await page.read(`location.hash = "#/agents"; true`)
    assert.equal(await page.until(`document.querySelector("[data-idle] [data-agent='${idleRole}'] button, [data-idle] [data-agent='${idleRole}'] a")`), true)
    await page.read(`document.querySelector("[data-idle] [data-agent='${idleRole}'] button, [data-idle] [data-agent='${idleRole}'] a").click(); true`)
    assert.equal(await page.until(`location.hash.includes("/activity") && location.hash.includes("q=${idleRole}")`), true)
    await page.read(`location.hash = "#/agents"; true`)
    assert.equal(await page.until(`document.querySelector("[data-agent='builder']")`), true)
    await page.read(`(() => {
      const card = document.querySelector("[data-agent='builder']")
      card.focus()
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      return true
    })()`)
    assert.equal(await page.until(`location.hash.includes("/activity") && location.hash.includes("q=builder") && document.querySelector("input[aria-label='Filter by role, card or tag']")?.value === "builder"`), true)
    await page.read(`location.hash = "#/agents"; true`)
    assert.equal(await page.until(`document.querySelector("[data-agent='builder'] a")`), true)
    await page.read(`document.querySelector("[data-agent='builder'] a").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".drawer"))`), true)
    const hash = String(await page.read(`location.hash`) ?? "")
    assert.equal(hash.includes("/activity"), false)
  } finally {
    await page.close()
    await web.close()
  }
})

