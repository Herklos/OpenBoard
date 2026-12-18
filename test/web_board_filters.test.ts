import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { findChrome, readyTask, tmpProject, chromePageList } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

function chromeBrowserSkip(): string | false {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) return "sandbox not usable"
  if (!findChrome()) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-filter-chrome-"))
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    chrome.kill("SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 200))
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* profile */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await chromePageList(port)
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  try { await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) }) } catch (error) { await close(); throw error }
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

test("epic menu apply and escape, chips, and the phone filters sheet", { skip: chromeBrowserSkip() }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  const feature = readyTask({ board } as never, "Ship the ledger")
  board.link(feature, { type: "part_of", target: epic.id })
  const loose = readyTask({ board } as never, "Loose card")
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (await page.read(`document.querySelector("[data-filter='epic']")`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(await page.read(`Boolean(document.querySelector("[data-filter='epic']"))`), true)
    const openMenu = async (name: string) => {
      const until = Date.now() + 5_000
      let text = ""
      while (Date.now() < until) {
        text = String(await page.read(`(() => { if (!document.querySelector("[data-menu='${name}']")) document.querySelector("[data-filter='${name}']")?.click(); return document.querySelector("[data-menu='${name}']")?.innerText || "" })()`))
        if (text) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      return text
    }
    assert.match(await openMenu("epic"), /No epic/)
    await page.read(`document.querySelector("[data-menu='epic'] [data-option='${epic.id}']")?.click()`)
    await page.read(`document.querySelector("[data-menu='epic']").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(String(await page.read("location.hash")).includes("epic="), false)
    await openMenu("epic")
    await page.read(`document.querySelector("[data-menu='epic'] [data-option='${epic.id}']")?.click()`)
    await page.read(`document.querySelector("[data-menu='epic'] [data-apply]")?.click()`)
    const hashed = Date.now() + 8_000
    while (Date.now() < hashed && !String(await page.read("location.hash")).includes("epic=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.match(String(await page.read("location.hash")), new RegExp(`epic=${epic.id}`))
    const cards = Date.now() + 8_000
    let text = ""
    while (Date.now() < cards) {
      text = String(await page.read(`document.querySelector("[data-board]")?.innerText || ""`))
      if (text.includes("Ship the ledger") && !text.includes("Loose card")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(text, /Ship the ledger/)
    assert.doesNotMatch(text, /Loose card/)
    assert.match(String(await page.read(`document.querySelector("[data-board-count]")?.textContent || ""`)), /of \d+ cards/)
    const label = String(await page.read(`document.querySelector("[data-filter-chips] button")?.getAttribute("aria-label") || ""`))
    assert.match(label, /^Remove filter /)
    await page.read(`document.querySelector("[data-filter-chips] button")?.click()`)
    const cleared = Date.now() + 8_000
    while (Date.now() < cleared && String(await page.read("location.hash")).includes("epic=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(String(await page.read("location.hash")).includes("epic="), false)
    assert.match(await openMenu("agent"), /builder/)
    await page.read(`document.querySelector("[data-menu='agent'] [data-option='builder']")?.click()`)
    await page.read(`document.querySelector("[data-menu='agent'] [data-apply]")?.click()`)
    const agent = Date.now() + 8_000
    while (Date.now() < agent && !String(await page.read("location.hash")).includes("agent=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.match(String(await page.read("location.hash")), /agent=builder/)
    await page.read(`document.querySelector("[data-clear-filters]")?.click()`)
    const gone = Date.now() + 8_000
    while (Date.now() < gone && String(await page.read("location.hash")).includes("agent=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(String(await page.read("location.hash")).includes("agent="), false)
    assert.match(String(await page.read(`document.querySelector("[data-board-count]")?.textContent || ""`)), /\d+ cards/)
    assert.match(String(await page.read(`document.querySelector("[data-done-line]")?.textContent || ""`)), /Last 7 days|No cards done yet/)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const phone = await page.read(`(() => ({
      filters: Boolean(document.querySelector("[data-board-filters]")),
      menus: getComputedStyle(document.querySelector("[data-board-menus]") || document.body).display,
      page: document.documentElement.scrollWidth,
      inner: window.innerWidth,
      chips: getComputedStyle(document.querySelector("[data-filter-chips]") || document.body).overflowX,
    }))()`) as { filters: boolean; menus: string; page: number; inner: number; chips: string }
    assert.equal(phone.filters, true)
    assert.equal(phone.menus, "none")
    assert.ok(phone.page <= phone.inner + 1, `overflow ${phone.page}`)
    await page.read(`document.querySelector("[data-board-filters]")?.click()`)
    const sheet = Date.now() + 5_000
    while (Date.now() < sheet && !await page.read(`document.querySelector("[data-filter-sheet]")`)) await new Promise((resolve) => setTimeout(resolve, 50))
    const sheetText = String(await page.read(`document.querySelector("[data-filter-sheet]")?.innerText || ""`))
    assert.match(sheetText, /Epic/)
    assert.match(sheetText, /Agent/)
    assert.match(sheetText, /Blocked/)
    assert.match(sheetText, /Type/)
    await page.read(`document.querySelector("[data-filter-sheet] [data-option='${epic.id}']")?.click()`)
    await page.read(`document.querySelector("[data-filter-sheet] [data-apply]")?.click()`)
    const applied = Date.now() + 8_000
    while (Date.now() < applied && !String(await page.read("location.hash")).includes("epic=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.match(String(await page.read("location.hash")), new RegExp(epic.id))
    assert.equal(loose.startsWith("T-"), true)
  } finally {
    await page?.close()
    await web.close()
  }
})

test("epic, agent and filter menus stay inside 1280 and 820", { skip: chromeBrowserSkip() }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  board.link(readyTask({ board } as never, "Ship the ledger"), { type: "part_of", target: epic.id })
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (await page.read(`document.querySelector("[data-filter='epic']")`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    for (const width of [1280, 820]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false })
      for (const name of ["epic", "agent", "filter"]) {
        await page.read(`document.querySelector("[data-filter='${name}']")?.click()`)
        const box = await page.read(`(() => {
          const menu = document.querySelector("[data-menu='${name}']")?.closest(".pick-menu")
          if (!menu) return null
          const rect = menu.getBoundingClientRect()
          const view = document.documentElement.clientWidth
          return { left: rect.left, right: rect.right, view, overflow: document.documentElement.scrollWidth > view + 1 }
        })()`) as { left: number; right: number; view: number; overflow: boolean } | null
        assert.ok(box, `${name} at ${width}`)
        assert.equal(box.overflow, false, `${name} overflow at ${width}`)
        assert.ok(box.left >= -1 && box.right <= box.view + 1, `${name} box ${box.left}-${box.right} view ${box.view}`)
        await page.read(`document.querySelector("[data-filter='${name}']")?.click()`)
      }
    }
  } finally {
    await page?.close()
    await web.close()
  }
})
