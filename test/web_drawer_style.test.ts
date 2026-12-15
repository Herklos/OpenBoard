import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { findChrome, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-drawer-style-"))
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

const ORDER = ["new", "status", "activity", "stats", "agents", "theme", "search"]

const DRAWER = `(() => {
  const drawer = document.querySelector(".drawer")
  const close = drawer?.querySelector(".drawer-head button[aria-label='Close']")
  const text = drawer?.innerText ?? ""
  return {
    head: Boolean(drawer?.querySelector(".drawer-head")),
    body: Boolean(drawer?.querySelector(".drawer-body")),
    foot: Boolean(drawer?.querySelector(".drawer-foot")),
    title: drawer?.querySelector(".drawer-body h2")?.textContent ?? "",
    close: Boolean(close?.querySelector("svg")),
    closeLabel: close?.getAttribute("title") ?? "",
    closePx: close ? Math.round(close.getBoundingClientRect().width) : 0,
    text,
    state: /State open/.test(text),
    step: /Step /.test(text),
    na: /n\\/a criteria|n\\/a tokens/.test(text),
  }
})()`

test("board and task lists open the styled card drawer", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome || !existsSync(chrome)) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  board.file({ kind: "task", title: "Drawer card", body: "Testing task" }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(chrome)
  try {
    const openCard = async (hash: string, selector: string) => {
      await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&${hash}` })
      const until = Date.now() + 20_000
      let shown = false
      while (Date.now() < until) {
        shown = Boolean(await page.read(`Boolean(document.querySelector(${JSON.stringify(selector)}))`))
        if (shown) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.equal(shown, true, selector)
      await page.read(`document.querySelector(${JSON.stringify(selector)})?.click(); true`)
      const drawerAt = Date.now()
      let probe: { head?: boolean; title?: string } = {}
      while (Date.now() - drawerAt < 8_000) {
        probe = await page.read(DRAWER) as typeof probe
        if (probe.head && probe.title === "Drawer card") break
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      return probe as {
        head: boolean
        body: boolean
        foot: boolean
        title: string
        close: boolean
        closeLabel: string
        closePx: number
        text: string
        state: boolean
        step: boolean
        na: boolean
      }
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    const fromBoard = await openCard("domain=engineering&dscreen=board", ".bcard")
    assert.equal(fromBoard.head, true)
    assert.equal(fromBoard.body, true)
    assert.equal(fromBoard.foot, true)
    assert.equal(fromBoard.title, "Drawer card")
    assert.equal(fromBoard.close, true)
    assert.equal(fromBoard.closeLabel, "Close")
    assert.equal(fromBoard.closePx, 36)
    assert.equal(fromBoard.state, false)
    assert.equal(fromBoard.step, false)
    assert.equal(fromBoard.na, false)
    const layout = await page.read(`(() => {
      const slots = [...document.querySelectorAll("[data-cluster='right'] [data-slot]")].map((node) => node.getAttribute("data-slot"))
      const bottom = document.querySelector("[data-bottom]")
      return { slots, bottom: Boolean(bottom && getComputedStyle(bottom).display !== "none"), rail: Boolean(document.querySelector("aside.rail, nav.rail, [data-sidebar], .sidebar")) }
    })()`) as { slots: string[]; bottom: boolean; rail: boolean }
    assert.deepEqual(layout.slots, ORDER)
    assert.equal(layout.bottom, false)
    assert.equal(layout.rail, false)
    await page.read(`document.querySelector(".drawer-head button[aria-label='Close']")?.click(); true`)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    const fromList = await openCard("domain=engineering&dscreen=tasks", ".row")
    assert.equal(fromList.head, true)
    assert.equal(fromList.body, true)
    assert.equal(fromList.title, "Drawer card")
    assert.equal(fromList.close, true)
    assert.equal(fromList.state, false)
    assert.equal(fromList.step, false)
    const phone = await page.read(`(() => {
      const bottom = document.querySelector("[data-bottom]")
      return Boolean(bottom && getComputedStyle(bottom).display !== "none")
    })()`)
    assert.equal(phone, true)
  } finally {
    await page.close()
    await web.close()
  }
})
