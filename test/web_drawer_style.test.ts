import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { findChrome, tmpProject, chromePageList } from "./helpers.ts"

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

const ORDER = ["search", "new", "agents", "settings"]

const DRAWER = `(() => {
  const drawer = document.querySelector(".drawer")
  const close = drawer?.querySelector(".drawer-head button[aria-label='Close (Esc)']")
  const text = drawer?.innerText ?? ""
  return {
    head: Boolean(drawer?.querySelector(".drawer-head")),
    body: Boolean(drawer?.querySelector(".drawer-body")),
    foot: Boolean(drawer?.querySelector(".drawer-foot")),
    title: drawer?.querySelector(".drawer-title")?.textContent ?? "",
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
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(chrome)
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
    assert.equal(fromBoard.closeLabel, "Close (Esc)")
    assert.equal(fromBoard.closePx, 36)
    assert.equal(fromBoard.state, false)
    assert.match(fromBoard.text, /Step \d+ of 4/)
    const gap = Number(await page.read(`(() => {
      const head = document.querySelector(".drawer-head")
      const body = document.querySelector(".drawer-body")
      const first = body?.firstElementChild
      if (!head || !body) return -1
      const top = first ? first.getBoundingClientRect().top : body.getBoundingClientRect().top
      return Math.round(top - head.getBoundingClientRect().bottom)
    })()`))
    assert.equal(gap, 16)
    assert.equal(fromBoard.na, false)
    const layout = await page.read(`(() => {
      const slots = [...document.querySelectorAll("[data-cluster='right'] [data-slot]")].map((node) => node.getAttribute("data-slot"))
      const bottom = document.querySelector("[data-bottom]")
      return { slots, bottom: Boolean(bottom && getComputedStyle(bottom).display !== "none"), rail: Boolean(document.querySelector("aside.rail, nav.rail, [data-sidebar], .sidebar")) }
    })()`) as { slots: string[]; bottom: boolean; rail: boolean }
    assert.deepEqual(layout.slots, ORDER)
    assert.equal(layout.bottom, false)
    assert.equal(layout.rail, false)
    await page.read(`document.querySelector(".drawer-head button[aria-label='Close (Esc)']")?.click(); true`)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    const fromList = await openCard("domain=engineering&dscreen=tasks", ".bcard")
    assert.equal(fromList.head, true)
    assert.equal(fromList.body, true)
    assert.equal(fromList.title, "Drawer card")
    assert.equal(fromList.close, true)
    assert.equal(fromList.state, false)
    assert.match(fromList.text, /Step \d+ of \d+/)
    const phone = await page.read(`(() => {
      const bottom = document.querySelector("[data-bottom]")
      const drawer = document.querySelector(".drawer")
      const buttons = [...(drawer?.querySelectorAll("button") ?? [])].map((node) => Math.round(node.getBoundingClientRect().height))
      return {
        bottom: Boolean(bottom && getComputedStyle(bottom).display !== "none"),
        width: drawer ? Math.round(drawer.getBoundingClientRect().width) : 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        buttons,
      }
    })()`) as { bottom: boolean; width: number; overflow: boolean; buttons: number[] }
    assert.equal(phone.bottom, true)
    assert.equal(phone.width, 390)
    assert.equal(phone.overflow, false)
    assert.ok(phone.buttons.length > 0 && phone.buttons.every((height) => height >= 44))
    await page.read(`document.querySelector(".drawer-head button[aria-label='Close (Esc)']")?.click(); true`)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    const measure = `(() => {
      const drawer = document.querySelector(".drawer")
      if (!drawer) return null
      const style = getComputedStyle(drawer)
      return { width: Math.round(drawer.getBoundingClientRect().width), bg: style.backgroundColor, font: style.fontFamily }
    })()`
    const openFrom = async (hash: string, selector: string) => {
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
      let box: { width?: number; bg?: string; font?: string } | null = null
      while (Date.now() - drawerAt < 8_000) {
        box = await page.read(measure) as typeof box
        if (box?.width) break
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      return box
    }
    const fromNeeds = await openFrom("screen=needs", "[data-needs-page] [data-row]")
    const fromHome = await openFrom("screen=home", "[data-home-need]")
    const fromActivity = await openFrom("screen=activity&range=7d&filter=all", ".linkish")
    assert.ok(fromNeeds && fromHome && fromActivity)
    assert.equal(fromNeeds.width, 480)
    assert.equal(fromHome.width, fromNeeds.width)
    assert.equal(fromActivity.width, fromNeeds.width)
    assert.equal(fromHome.bg, fromNeeds.bg)
    assert.equal(fromActivity.bg, fromNeeds.bg)
    assert.equal(fromHome.font, fromNeeds.font)
    const armedAt = Date.now()
    let armed = false
    while (Date.now() - armedAt < 4_000) {
      armed = Boolean(await page.read(`document.querySelector(".drawer")?.contains(document.activeElement)`))
      if (armed) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(armed, true)
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    const shutAt = Date.now()
    let shut = false
    while (Date.now() - shutAt < 4_000) {
      shut = Boolean(await page.read(`!document.querySelector(".drawer")`))
      if (shut) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(shut, true)
    const openerAt = Date.now()
    let opener = false
    while (Date.now() - openerAt < 4_000) {
      opener = Boolean(await page.read(`(() => {
        const node = document.querySelector(".linkish")
        node?.focus()
        return document.activeElement === node
      })()`))
      if (opener) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(opener, true)
    await page.read(`document.querySelector(".linkish")?.click(); true`)
    const focusAt = Date.now()
    let titled = false
    while (Date.now() - focusAt < 8_000) {
      titled = Boolean(await page.read(`document.activeElement?.id === "card-title"`))
      if (titled) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(titled, true)
    await page.read(`(() => {
      const dialog = document.querySelector(".drawer")
      const list = [...dialog.querySelectorAll("button, [href], input, select, textarea")].filter((node) => !node.disabled)
      list[list.length - 1].focus()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
      return true
    })()`)
    const cycled = await page.read(`document.activeElement === document.querySelector(".drawer button, .drawer [href], .drawer input, .drawer select, .drawer textarea")`)
    assert.equal(cycled, true)
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    const backAt = Date.now()
    let returned = false
    while (Date.now() - backAt < 4_000) {
      returned = Boolean(await page.read(`!document.querySelector(".drawer") && document.activeElement?.classList?.contains("linkish")`))
      if (returned) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(returned, true)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&card=${encodeURIComponent("T-1")}` })
    const hashAt = Date.now()
    let hashed = false
    while (Date.now() - hashAt < 8_000) {
      hashed = Boolean(await page.read(`document.querySelector(".drawer-title")?.textContent === "Drawer card"`))
      if (hashed) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(hashed, true, "hash open")
    await page.read(`history.back(); true`)
    const closedAt = Date.now()
    let closed = false
    while (Date.now() - closedAt < 4_000) {
      closed = Boolean(await page.read(`!document.querySelector(".drawer")`))
      if (closed) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(closed, true, "back closes")
    const contrastOf = `(() => {
      const lum = (rgb) => {
        const parts = rgb.match(/\\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0]
        const channel = (value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
        return 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
      }
      const failures = []
      const nodes = [...document.querySelectorAll(".drawer *")].filter((node) => [...node.childNodes].some((child) => child.nodeType === 3 && (child.textContent || "").trim()))
      for (const node of nodes) {
        const style = getComputedStyle(node)
        const fg = lum(style.color)
        let bgNode = node
        let bg = getComputedStyle(bgNode).backgroundColor
        while (bgNode && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) { bgNode = bgNode.parentElement; bg = bgNode ? getComputedStyle(bgNode).backgroundColor : bg }
        const ratio = (Math.max(fg, lum(bg)) + 0.05) / (Math.min(fg, lum(bg)) + 0.05)
        if (ratio < 4.5) failures.push(node.textContent.trim().slice(0, 40) + " " + ratio.toFixed(2))
      }
      const motion = getComputedStyle(document.querySelector(".drawer")).animationDuration
      return { failures, motion }
    })()`
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
    const shownAt = Date.now()
    let cardShown = false
    while (Date.now() - shownAt < 8_000) {
      cardShown = Boolean(await page.read(`Boolean(document.querySelector(".bcard"))`))
      if (cardShown) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(cardShown, true, "board for contrast")
    await page.read(`document.querySelector(".bcard")?.click(); true`)
    const openAt = Date.now()
    while (Date.now() - openAt < 8_000) {
      if (await page.read(`Boolean(document.querySelector(".drawer-title"))`)) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    for (const theme of ["dark", "light"]) {
      await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
      const contrast = await page.read(contrastOf) as { failures: string[]; motion: string }
      assert.deepEqual(contrast.failures, [], theme)
    }
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
    const reduced = await page.read(contrastOf) as { motion: string }
    assert.equal(reduced.motion, "0s")
  } finally {
    await page?.close()
    await web.close()
  }
})

test("a linked card opens in the same drawer and Back returns to the previous card", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome || !existsSync(chrome)) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Linked spec" }, "owner")
  const task = board.file({ kind: "task", title: "Linked task", cites: [spec.id] }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(chrome)
    const title = () => page.read(`document.querySelector(".drawer-title")?.textContent ?? ""`)
    const waitTitle = async (expected: string) => {
      const until = Date.now() + 8_000
      let text = ""
      while (Date.now() < until) {
        text = String(await title())
        if (text === expected) return
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
      assert.equal(text, expected)
    }
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&card=${encodeURIComponent(task.id)}` })
    await waitTitle("Linked task")
    await page.read(`([...document.querySelectorAll(".lrow")].find((node) => node.textContent.includes(${JSON.stringify(spec.id)})))?.click(); true`)
    await waitTitle("Linked spec")
    assert.match(String(await page.read(`location.hash`)), new RegExp(`card=${spec.id}`))
    await page.read(`history.back(); true`)
    await waitTitle("Linked task")
  } finally {
    await page?.close()
    await web.close()
  }
})
