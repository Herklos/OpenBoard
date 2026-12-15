import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
const WIDTHS = [1280, 820, 390] as const

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-needs-chrome-"))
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
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  return { send, read, close: async () => { ws.close(); await close() } }
}

test("needs me, search and composer fit 1280, 820 and 390", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome)
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=needs` })
        const readyAt = Date.now()
        let title = ""
        while (Date.now() - readyAt < 30_000) {
          title = String(await browser.read(`document.querySelector("[data-needs-title]")?.textContent ?? ""`) ?? "")
          if (title.includes("Needs me")) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.match(title, /Needs me/, `${theme} ${width}`)
        await browser.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); true`)
        const probe = await browser.read(`(() => {
          const unnamed = [...document.querySelectorAll("button, a")].filter((el) => {
            const text = (el.textContent || "").replace(/\\s+/g, " ").trim()
            const iconic = Boolean(el.querySelector("svg")) && text.length === 0
            return iconic && (!el.getAttribute("aria-label") || !el.getAttribute("title"))
          }).length
          return {
            count: (document.querySelector("[data-needs-count]")?.textContent || "").trim(),
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
            unnamed,
            bottom: getComputedStyle(document.querySelector("[data-bottom]")).display !== "none",
          }
        })()`) as { count: string; overflow: boolean; unnamed: number; bottom: boolean }
        assert.equal(probe.count, "0")
        assert.equal(probe.overflow, false, `overflow ${theme} ${width}`)
        assert.equal(probe.unnamed, 0, `names ${theme} ${width}`)
        assert.equal(probe.bottom, width < 480)
      }
    }
    await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true })); true`)
    const search = String(await browser.read(`document.querySelector("[data-search]")?.textContent ?? ""`) ?? "")
    assert.match(search, /Searching/)
    await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    assert.equal(await browser.read(`Boolean(document.querySelector("[data-search]"))`), false)
    await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })); true`)
    const composer = String(await browser.read(`document.querySelector("[data-composer]")?.textContent ?? ""`) ?? "")
    assert.match(composer, /File/)
    assert.match(composer, /What and why/)
  } finally {
    await browser.close()
    await web.close()
  }
})
