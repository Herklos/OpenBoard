import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { tmpProject, chromePageList, openChromeSession, stopChrome, chromeArgs } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

const STATE_CEILING_MS = 30_000
const WIDTHS = [1440, 820, 390] as const
const ORDER = ["search", "new", "agents", "settings"]
const SCREENS = ["#screen=home", "#screen=needs", "#screen=activity", "#screen=stats", "#screen=agents", "#domain=engineering&dscreen=board"]

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

function skipReason(chrome: string | undefined): string | false {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-next-chrome-"))
  const chrome = spawn(browser, chromeArgs(profile), { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    await stopChrome(chrome)
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < STATE_CEILING_MS) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await chromePageList(port)
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const { ws, send, read } = await openChromeSession(target.webSocketDebuggerUrl, close)
  return {
    send,
    read,
    close: async () => { ws.close(); await close() },
  }
}

const PROBE = `(() => {
  const rail = document.querySelector("aside, [data-rail], [data-sidebar], .sidebar, .rail, nav.rail")
  const slots = [...document.querySelectorAll("[data-cluster='right'] [data-slot]")].map((node) => node.getAttribute("data-slot"))
  const bottom = document.querySelector("[data-bottom]")
  const bottomShown = Boolean(bottom && getComputedStyle(bottom).display !== "none" && bottom.getBoundingClientRect().height > 0)
  const needs = document.querySelector("[data-needs]")
  const status = document.querySelector("[data-slot='agents'] button")
  const statusBox = status ? status.getBoundingClientRect() : null
  const domainBtn = document.querySelector(".domain-switch")
  const domainName = domainBtn?.querySelector(".domain-name")
  const domainShown = domainName && getComputedStyle(domainName).display !== "none" && domainName.getClientRects().length
    ? (domainName.textContent || "").trim() : ""
  const domainChip = domainBtn?.querySelector(".domain-chip")
  const bottomItems = [...document.querySelectorAll("[data-bottom] a, [data-bottom] button")].map((el) => {
    const box = el.getBoundingClientRect()
    const copy = el.cloneNode(true); copy.querySelectorAll(".vh, .ob-tab-icon").forEach((n) => n.remove())
    return {
      text: (copy.textContent || "").replace(/\\s+/g, " ").trim(),
      svg: Boolean(el.querySelector("svg")),
      h: Math.round(box.height),
      w: Math.round(box.width),
      current: el.getAttribute("aria-current") === "page",
    }
  })
  const tabs = [...document.querySelectorAll(".tabs-inline .tab")].map((el) => { const copy = el.cloneNode(true); copy.querySelectorAll(".ob-tab-icon").forEach((n) => n.remove()); return (copy.textContent || "").trim() })
  const unnamed = [...document.querySelectorAll("button, a")].filter((el) => {
    const text = (el.textContent || "").replace(/\\s+/g, " ").trim()
    const iconic = Boolean(el.querySelector("svg")) && text.length === 0
    if (!iconic) return false
    return !el.getAttribute("aria-label") || !el.getAttribute("title")
  }).map((el) => el.outerHTML.slice(0, 180))
  return {
    rail: Boolean(rail),
    slots,
    bottomShown,
    needsX: needs ? Math.round(needs.getBoundingClientRect().x) : null,
    statusW: statusBox ? Math.round(statusBox.width) : null,
    statusH: statusBox ? Math.round(statusBox.height) : null,
    domainAria: domainBtn?.getAttribute("aria-label") ?? "",
    domainShown,
    domainChip: Boolean(domainChip && getComputedStyle(domainChip).display !== "none" && domainChip.getClientRects().length),
    domainClipped: Boolean(domainShown && domainName && domainName.scrollWidth > domainName.clientWidth + 1),
    tabs,
    bottomItems,
    theme: document.documentElement.dataset.theme ?? "",
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    unnamed,
    screen: document.querySelector("[data-screen-name]")?.textContent ?? "",
  }
})()`

test("the expo shell holds at 1440, 820 and 390", async (t) => {
  const chrome = findChrome()
  const reason = skipReason(chrome)
  if (reason) { t.skip(reason); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let browser: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    browser = await openChrome(chrome!)
    const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    const readyAt = Date.now()
    while (Date.now() - readyAt < STATE_CEILING_MS && !await browser.read(`document.querySelector("[data-testid='app-shell']") && !location.href.includes(${JSON.stringify(web.token)})`)) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(String(await browser.read(`location.href`)).includes(web.token), false)
    for (const width of WIDTHS) {
      await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 })
      await new Promise((resolve) => setTimeout(resolve, 40))
      const probe = await browser.read(`(() => {
        const tabs = [...document.querySelectorAll("[role='tab']")].map((el) => { const copy = el.cloneNode(true); copy.querySelectorAll(".vh, .ob-tab-icon").forEach((n) => n.remove()); return { text: (copy.textContent || "").replace(/\\s+/g, " ").trim(), top: el.getBoundingClientRect().top } })
        const bottom = tabs.some((tab) => tab.top > window.innerHeight - 140);
        const more = [...document.querySelectorAll("[data-bottom] button[aria-label='More']")].filter((el) => el.getBoundingClientRect().right <= window.innerWidth).map((el) => "More")
        const nav = tabs.filter((tab) => bottom ? tab.top > window.innerHeight - 140 : tab.top < 72).map((tab) => tab.text)
        return {
          tabs: bottom ? [...nav, ...more] : nav,
          bottom,
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          product: Boolean([...document.querySelectorAll("a, button, [role='link'], [role='button']")].find((el) => (el.getAttribute("aria-label") || el.textContent || "").trim() === "Product")),
          brand: Boolean([...document.querySelectorAll("button, [role='button']")].find((el) => (el.getAttribute("aria-label") || "").trim().split(",")[0] === "OpenBoard")),
        }
      })()`) as { tabs: string[]; bottom: boolean; overflow: boolean; product: boolean; brand: boolean }
      assert.equal(probe.overflow, false, String(width))
      assert.equal(probe.brand, true, String(width))
      assert.equal(probe.bottom, width < 600, String(width))
      assert.deepEqual(probe.tabs, width < 600 ? ["Product", "Board", "Needs me", "Ask", "More"] : ["Product", "Board", "Needs me"])
      if (width >= 600) assert.equal(probe.product, true)
    }
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await new Promise((resolve) => setTimeout(resolve, 40))
    await browser.read(`(document.querySelector("[data-testid='util-settings']") || [...document.querySelectorAll("[role='tab'], [role='link'], button")].find((el) => (el.textContent || "").trim() === "Settings"))?.click()`)
    const settingsAt = Date.now()
    while (Date.now() - settingsAt < STATE_CEILING_MS && !await browser.read(`[...document.querySelectorAll("[role='heading']")].some((el) => (el.textContent || "").trim() === "Settings")`)) {
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    await browser.read(`[...document.querySelectorAll("[aria-label='Theme'] [role='radio'], [aria-label='Theme'] [role='button']")].find((el) => (el.textContent || "").trim() === "Light")?.click()`)
    assert.equal(await browser.read(`localStorage.getItem("openboard-scheme")`), "light")
    assert.equal(await browser.read(`document.documentElement.dataset.theme`), "light")
    await browser.read(`[...document.querySelectorAll("[aria-label='Density'] [role='radio'], [aria-label='Density'] [role='button']")].find((el) => (el.textContent || "").trim() === "Compact")?.click()`)
    assert.equal(await browser.read(`localStorage.getItem("openboard-density")`), "compact")
    assert.equal(await browser.read(`document.documentElement.dataset.density`), "compact")
    await browser.send("Page.reload", { ignoreCache: true })
    const keptAt = Date.now()
    let kept = ""
    while (Date.now() - keptAt < STATE_CEILING_MS) {
      kept = String(await browser.read(`[...document.querySelectorAll("[aria-label='Theme'] [role='radio'], [aria-label='Theme'] [role='button']")].find((el) => el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true")?.textContent || ""`) ?? "")
      if (kept.trim() === "Light") break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(kept.trim(), "Light")
    await browser.read(axeSource)
    for (const theme of ["dark", "light"]) {
      await browser.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); true`)
      await browser.send("Page.reload", { ignoreCache: true })
      const themeAt = Date.now()
      while (Date.now() - themeAt < STATE_CEILING_MS && String(await browser.read(`document.documentElement.dataset.theme`)) !== theme) {
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      if (!await browser.read(`typeof axe === "function" || typeof axe === "object"`)) await browser.read(axeSource)
      const axe = await browser.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id))`) as string[]
      assert.deepEqual(axe, [], `${theme} ${axe?.join("; ")}`)
    }
  } finally {
    await browser?.close()
    await web.close()
  }
})

test("the next shell keeps one top bar at 1440, 820 and 390", async (t) => {
  const chrome = findChrome()
  const reason = skipReason(chrome)
  if (reason) { t.skip(reason); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let browser: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    browser = await openChrome(chrome!)
    const sizes: { w: number; h: number }[] = []
    for (const width of WIDTHS) {
      await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
      await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}` })
      const readyAt = Date.now()
      let ready = false
      while (Date.now() - readyAt < STATE_CEILING_MS) {
        ready = Boolean(await browser.read("Boolean(document.querySelector(\"[data-cluster='right'] [data-slot]\"))"))
        if (ready) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.ok(ready, `shell at ${width}`)
      const needsX: number[] = []
      for (const hash of SCREENS) {
        await browser.read(`location.hash = ${JSON.stringify(hash)}; true`)
        const screenAt = Date.now()
        while (Date.now() - screenAt < STATE_CEILING_MS && !(await browser.read(`Boolean(document.querySelector("[data-screen-name]")?.textContent?.trim())`))) {
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        const probe = await browser.read(PROBE) as {
          rail: boolean
          slots: string[]
          bottomShown: boolean
          needsX: number | null
          statusW: number | null
          statusH: number | null
          domainAria: string
          domainShown: string
          domainChip: boolean
          domainClipped: boolean
          tabs: string[]
          bottomItems: { text: string; svg: boolean; h: number; w: number; current: boolean }[]
          theme: string
          overflow: boolean
          unnamed: string[]
          screen: string
        }
        assert.equal(probe.rail, false, `rail at ${width} ${hash}`)
        assert.deepEqual(probe.slots, ORDER, `order at ${width} ${hash}`)
        assert.equal(probe.bottomShown, width < 480, `bottom at ${width} ${hash}`)
        assert.equal(probe.overflow, false, `overflow at ${width} ${hash}`)
        assert.deepEqual(probe.unnamed, [], `names at ${width} ${hash}`)
        assert.ok(probe.screen.length > 0, `placeholder at ${width} ${hash}`)
        assert.equal(probe.domainAria, "", `no domain selector at ${width}`)
        const surfaces = await browser.read(`[...document.querySelectorAll(".nav-links a")].map((node) => { const copy = node.cloneNode(true); copy.querySelectorAll(".vh, .ob-tab-icon").forEach((n) => n.remove()); return (copy.textContent || "").replace(/\\s+/g, " ").trim() })`) as string[]
        assert.deepEqual(surfaces, ["Product", "Board", "Needs me"], `surfaces at ${width} ${hash}`)
        const needsName = String(await browser.read(`([...document.querySelectorAll(".nav-links a")].find((a) => (a.textContent || "").includes("Needs me"))?.textContent || "").replace(/\\s+/g, " ").trim()`) ?? "")
        assert.match(needsName, /^Needs me: \d+ stuck now, \d+ approvals, \d+ rejected files?/, `needs name at ${width} ${hash}`)
        if (width < 480) {
          assert.deepEqual(probe.bottomItems.map((item) => item.text), ["Home", "Product", "Board", "Needs me", "More"])
          for (const item of probe.bottomItems) {
            assert.equal(item.svg, true, item.text)
            assert.ok(item.h >= 44 && item.w >= 44, `${item.text} ${item.w}x${item.h}`)
          }
          const current = probe.bottomItems.find((item) => item.current)
          assert.equal(current?.text, hash.includes("screen=home") ? "Home" : current?.text)
        }
        if (width === 1440 && probe.needsX !== null) needsX.push(probe.needsX)
        if (hash === SCREENS[0]) sizes.push({ w: probe.statusW ?? 0, h: probe.statusH ?? 0 })
      }
      if (width === 1440) assert.equal(new Set(needsX).size, 1, `Needs me x ${needsX.join(",")}`)
    }
    assert.ok(sizes[0]!.h >= 32, `pill ${JSON.stringify(sizes[0])}`)
    assert.ok(sizes[0]!.w > sizes[0]!.h, `text pill ${JSON.stringify(sizes[0])}`)
    assert.ok(sizes[1]!.w < sizes[0]!.w && sizes[1]!.h >= 32, `compact at 820 ${JSON.stringify(sizes[1])}`)
    assert.ok(sizes[2]!.w < sizes[0]!.w && sizes[2]!.h >= 32, `compact at 390 ${JSON.stringify(sizes[2])}`)
    const themeBefore = await browser.read(`document.documentElement.dataset.theme`) as string
    await browser.read(`document.querySelector("[data-slot='settings'] button").click(); true`)
    const readyAt = Date.now()
    let settings = false
    while (Date.now() - readyAt < STATE_CEILING_MS) {
      settings = Boolean(await browser.read(`document.querySelector("[data-settings]")`))
      if (settings) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(settings, true)
    await browser.read(`[...document.querySelectorAll("[aria-label='Theme'] [role='radio'], [aria-label='Theme'] button")].find((el) => (el.textContent || "").trim() === "Light")?.click(); true`)
    const themeAfter = await browser.read(`({ theme: document.documentElement.dataset.theme, stored: localStorage.getItem("openboard-scheme") })`) as { theme: string; stored: string }
    assert.notEqual(themeAfter.theme, themeBefore)
    assert.equal(themeAfter.stored, "light")
    assert.equal(themeAfter.theme, "light")
    assert.equal(await browser.read(`document.querySelector("[data-slot='theme']")`), null)
    await browser.read(`window.__obReloadGuard = 1; location.reload(); true`)
    const keptAt = Date.now()
    let kept = ""
    while (Date.now() - keptAt < STATE_CEILING_MS) {
      try {
        const reloaded = await browser.read(`!window.__obReloadGuard`)
        if (reloaded) {
          kept = String(await browser.read(`document.querySelector("[data-settings] [aria-label='Theme'] [aria-checked='true'], [data-settings] [aria-label='Theme'] [aria-pressed='true']")?.textContent || ""`) ?? "")
          if (kept === "Light") break
        }
      } catch { /* reload in flight */ }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(kept, "Light")
    assert.equal(await browser.read(`localStorage.getItem("openboard-scheme")`), "light")
    await browser.read(`[...document.querySelectorAll("[aria-label='Density'] [role='radio'], [aria-label='Density'] button")].find((el) => (el.textContent || "").trim() === "Compact")?.click(); true`)
    assert.equal(await browser.read(`localStorage.getItem("openboard-density")`), "compact")
    assert.equal(await browser.read(`document.documentElement.dataset.density`), "compact")
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await browser.read(`location.hash = "#/"; true`)
    const order = await browser.read(`(() => {
      const nodes = [...document.querySelectorAll("[data-cluster='right'] [data-slot]")].filter((node) => getComputedStyle(node).display !== "none")
      return nodes.map((node) => ({ slot: node.getAttribute("data-slot"), x: Math.round(node.getBoundingClientRect().x) })).sort((a, b) => a.x - b.x).map((row) => row.slot)
    })()`) as string[]
    assert.deepEqual(order, ["search", "new", "agents", "settings"])
    await browser.read(`document.querySelector("[data-slot='agents'] button").click(); true`)
    for (let i = 0; i < 100 && !(await browser.read(`document.querySelector("[data-agents-pop]")?.innerText`)); i++) await new Promise((resolve) => setTimeout(resolve, 50))
    const pop = String(await browser.read(`document.querySelector("[data-agents-pop]")?.innerText || ""`) ?? "")
    assert.match(pop, /All agents/)
    assert.match(pop, /Pause all/)
    assert.equal(await browser.read(`document.querySelector("[data-slot='agents'] button")?.getAttribute("aria-expanded")`), "true")
    await browser.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    assert.equal(await browser.read(`document.querySelector("[data-agents-pop]")`), null)
    await browser.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true })); true`)
    const searchAt = Date.now()
    let searchOn = false
    while (Date.now() - searchAt < 2000) {
      searchOn = Boolean(await browser.read(`document.activeElement?.id === "search-q"`))
      if (searchOn) break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.equal(searchOn, true)
    await browser.read(`document.getElementById("search-q")?.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true })); true`)
    assert.equal(await browser.read(`document.getElementById("search-q")?.value ?? ""`), "")
    await browser.read(`document.querySelector(".dialog-back")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); true`)
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await browser.read(`document.querySelector("[data-bottom] button[aria-label='More']").click(); true`)
    const more = await browser.read(`[...document.querySelectorAll(".menu [role='menuitemradio']")].map((node) => (node.textContent || "").trim())`) as string[]
    assert.deepEqual(more, ["Activity", "Stats", "Settings"])
    await browser.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
    for (const theme of ["dark", "light"]) {
      await browser.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
      await browser.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
      await browser.read(axeSource)
      const axe = await browser.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
      assert.deepEqual(axe, [], theme)
    }
  } finally {
    await browser?.close()
    await web.close()
  }
})
