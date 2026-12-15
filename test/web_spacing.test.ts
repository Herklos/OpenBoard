import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { findChrome, tmpProject } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

const { startWeb } = await import("../src/web/server.ts")
const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-accept-"))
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
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 30))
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
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  return { send, read, close: async () => { ws.close(); await close() } }
}

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

test("findChrome checks the default macOS Chrome install", () => {
  if (existsSync(MAC_CHROME)) assert.equal(findChrome({}), MAC_CHROME)
})

const ORDER = ["new", "status", "activity", "stats", "agents", "theme", "search"]

test("the new app fits 1280, 820 and 390 in both themes", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 820, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
        const until = Date.now() + 20_000
        let ready = false
        while (Date.now() < until) {
          if (theme === "light") await page.read(`localStorage.setItem("openboard-scheme", "light"); document.documentElement.dataset.theme = "light"`)
          if (theme === "dark") await page.read(`localStorage.setItem("openboard-scheme", "dark"); document.documentElement.dataset.theme = "dark"`)
          const heading = String(await page.read(`document.querySelector("h1")?.textContent || ""`) ?? "")
          const got = String(await page.read(`document.documentElement.dataset.theme || ""`) ?? "")
          if (heading.includes("Home") && got === theme) { ready = true; break }
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        assert.equal(ready, true, `${theme} ${width}`)
        const probe = await page.read(`(() => {
          const slots = [...document.querySelectorAll("[data-cluster='right'] [data-slot]")].map((node) => node.getAttribute("data-slot"))
          const bottom = document.querySelector("[data-bottom]")
          const bottomShown = Boolean(bottom && getComputedStyle(bottom).display !== "none")
          const rail = document.querySelector("aside.rail, nav.rail, [data-sidebar], .sidebar")
          const unnamed = [...document.querySelectorAll("button")].filter((node) => !node.getAttribute("aria-label") && !node.textContent?.trim()).map((node) => node.className)
          const transition = getComputedStyle(document.querySelector(".shell") || document.body).transitionDuration
          return {
            slots,
            bottomShown,
            rail: Boolean(rail),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            unnamed,
            transition,
          }
        })()`) as { slots: string[]; bottomShown: boolean; rail: boolean; overflow: boolean; unnamed: string[]; transition: string }
        assert.deepEqual(probe.slots, ORDER, `${theme} ${width}`)
        assert.equal(probe.bottomShown, width < 480, `${theme} ${width} bottom`)
        assert.equal(probe.rail, false)
        assert.equal(probe.overflow, false, `${theme} ${width} overflow`)
        assert.deepEqual(probe.unnamed, [])
        assert.equal(probe.transition, "0s")
      }
    }
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=states` })
    const until = Date.now() + 15_000
    let sheet = ""
    while (Date.now() < until) {
      sheet = String(await page.read(`document.querySelector("[data-states]")?.innerText || ""`) ?? "")
      if (sheet.includes("Nothing needs you") && sheet.includes("Commit failed")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    for (const line of ["Nothing needs you", "No cards yet", "No sessions yet", "Could not load the board", "Retry", "Offline", "Retry now", "Server restarted", "This link has expired", "Stopped: usage limit", "Resume until 00:00", "rejected", "Approve queued", "Stalled", "Running", "Idle", "Runner paused", "No board server", "openboard up", "Committing", "Committed", "Commit failed"]) {
      assert.match(sheet, new RegExp(line), line)
    }
    await page.read(axeSource)
    const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
    assert.deepEqual(axe, [])
  } finally {
    await page.close()
    await web.close()
  }
})
