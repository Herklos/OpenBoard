import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { parseDomain } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

const STATE_CEILING_MS = 30_000
const WIDTHS = [1440, 820, 390] as const
const ORDER = ["new", "status", "activity", "stats", "agents", "theme", "search"]
const SCREENS = ["#screen=home", "#screen=needs", "#screen=activity", "#screen=stats", "#screen=agents", "#domain=engineering&dscreen=board"]
const ENGINEERING_TABS = (parseDomain("engineering", readFileSync(new URL("../templates/domains/engineering/domain.yaml", import.meta.url), "utf8")).screens ?? [])
  .filter((screen) => screen.builtin !== "agents" && screen.builtin !== "home")
  .map((screen) => screen.title)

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
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    chrome.kill("SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 200))
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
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
  const status = document.querySelector("[data-status]")
  const statusBox = status ? status.getBoundingClientRect() : null
  const domainBtn = document.querySelector(".domain-switch")
  const domainName = domainBtn?.querySelector(".domain-name")
  const domainShown = domainName && getComputedStyle(domainName).display !== "none" && domainName.getClientRects().length
    ? (domainName.textContent || "").trim() : ""
  const domainChip = domainBtn?.querySelector(".domain-chip")
  const bottomItems = [...document.querySelectorAll("[data-bottom] a, [data-bottom] button")].map((el) => {
    const box = el.getBoundingClientRect()
    return {
      text: (el.textContent || "").replace(/\\s+/g, " ").trim(),
      svg: Boolean(el.querySelector("svg")),
      h: Math.round(box.height),
      w: Math.round(box.width),
      current: el.getAttribute("aria-current") === "page",
    }
  })
  const tabs = [...document.querySelectorAll(".tabs-inline .tab")].map((el) => (el.textContent || "").trim())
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

test("the next shell keeps one top bar at 1440, 820 and 390", async (t) => {
  const chrome = findChrome()
  const reason = skipReason(chrome)
  if (reason) { t.skip(reason); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome!)
  try {
    const sizes: { w: number; h: number }[] = []
    for (const width of WIDTHS) {
      await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
      await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}` })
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
        await new Promise((resolve) => setTimeout(resolve, 40))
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
        assert.equal(probe.domainClipped, false, `domain clipped at ${width}: ${probe.domainShown}`)
        assert.equal(probe.domainAria, "Engineering", `domain name at ${width}`)
        if (probe.domainShown) assert.equal(probe.domainShown, probe.domainAria, `clipped domain at ${width}: ${probe.domainShown}`)
        else assert.equal(probe.domainChip, true, `domain chip at ${width}`)
        if (hash.includes("domain=engineering")) assert.deepEqual(probe.tabs, ENGINEERING_TABS, `tabs at ${width}`)
        if (width < 480) {
          assert.deepEqual(probe.bottomItems.map((item) => item.text), ["Home", "Needs me", "Activity", "Agents", "More"])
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
    assert.equal(new Set(sizes.map((box) => box.h)).size, 1, `status height ${JSON.stringify(sizes)}`)
    assert.ok(sizes[0]!.h > 0)
    assert.ok(sizes[0]!.w > sizes[0]!.h, `text pill ${JSON.stringify(sizes[0])}`)
    assert.ok(Math.abs(sizes[1]!.w - sizes[1]!.h) <= 1, `dot square ${JSON.stringify(sizes[1])}`)
    assert.ok(sizes[2]!.w > sizes[2]!.h, `short text ${JSON.stringify(sizes[2])}`)
    const themeBefore = await browser.read(`document.documentElement.dataset.theme`) as string
    const shot = async () => {
      const message = await browser.send("Page.captureScreenshot", { format: "png" }) as { result?: { data?: string } }
      assert.ok((message.result?.data?.length ?? 0) > 1000)
    }
    await shot()
    await browser.read(`document.querySelector("[data-slot='theme'] button").click(); true`)
    const themeAfter = await browser.read(`({ theme: document.documentElement.dataset.theme, stored: localStorage.getItem("openboard-scheme") })`) as { theme: string; stored: string }
    assert.notEqual(themeAfter.theme, themeBefore)
    assert.equal(themeAfter.stored, themeAfter.theme)
    assert.ok(themeAfter.theme === "light" || themeAfter.theme === "dark")
    await shot()
  } finally {
    await browser.close()
    await web.close()
  }
})
