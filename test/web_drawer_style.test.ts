import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { attachChromePage, findChrome, openChromeSession, stylesReadySource, tmpProject, waitFor, waitForMounted } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

async function openChrome(browser: string) {
  const target = await attachChromePage(browser, "drawer")
  const { ws, send, read } = await openChromeSession(target.webSocketDebuggerUrl, target.close)
  return { send, read, close: async () => { ws.close(); await target.close() } }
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
  const spec = board.file({ kind: "spec_row", title: "Linked spec" }, "owner")
  const task = board.file({ kind: "task", title: "Drawer card", body: "Testing task", cites: [spec.id] }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(chrome)
  try {
    const openCard = async (hash: string, selector: string) => {
      await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&${hash}` })
      assert.equal(await waitForMounted(page, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, { timeout: 20_000, interval: 50 }), true, selector)
      let probe: { head?: boolean; title?: string } = {}
      await waitFor(async () => {
        probe = await page.read(DRAWER) as typeof probe
        if (probe.head && probe.title === "Drawer card") return true
        await page.read(`document.querySelector(${JSON.stringify(selector)})?.click(); true`)
        return false
      }, { timeout: 15_000, interval: 250 })
      return probe as {
        head: boolean
        body: boolean
        foot: boolean
        title: string
        close: boolean
        closeLabel: string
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
    assert.equal(fromBoard.state, false)
    assert.match(fromBoard.text, /Step \d+ of 4/)
    assert.equal(fromBoard.na, false)
    const layout = await page.read(`(() => {
      const slots = [...document.querySelectorAll("[data-cluster='right'] [data-slot]")].map((node) => node.getAttribute("data-slot"))
      const bottom = document.querySelector("[data-bottom]")
      return { slots, bottom: Boolean(bottom && getComputedStyle(bottom).display !== "none"), rail: Boolean(document.querySelector("aside.rail, nav.rail, [data-sidebar], .sidebar")), overflow: document.documentElement.scrollWidth > window.innerWidth + 1 }
    })()`) as { slots: string[]; bottom: boolean; rail: boolean; overflow: boolean }
    assert.deepEqual(layout.slots, ORDER)
    assert.equal(layout.bottom, false)
    assert.equal(layout.rail, false)
    assert.equal(layout.overflow, false)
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
      return {
        bottom: Boolean(bottom && getComputedStyle(bottom).display !== "none"),
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      }
    })()`) as { bottom: boolean; overflow: boolean }
    assert.equal(phone.bottom, true)
    assert.equal(phone.overflow, false)
    await page.read(`document.querySelector(".drawer-head button[aria-label='Close (Esc)']")?.click(); true`)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    let navSeq = 0
    const openFrom = async (hash: string, selector: string) => {
      navSeq += 1
      const search = `?v=${navSeq}`
      await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy${search}#t=${web.token}&${hash}` })
      assert.equal(await waitForMounted(page, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, { search, timeout: 20_000, interval: 50 }), true, selector)
      await page.read(stylesReadySource)
      return waitFor(async () => {
        if (await page.read(`document.querySelector(".drawer-title")?.textContent === "Drawer card"`)) return true
        await page.read(`document.querySelector(${JSON.stringify(selector)})?.click(); true`)
        return false
      }, { timeout: 15_000, interval: 250 })
    }
    const activityOpener = "[data-activity-rows] li .linkish"
    assert.equal(await openFrom("screen=needs", "[data-needs-page] [data-row]"), true)
    assert.equal(await openFrom("screen=home", "[data-home-need]"), true)
    assert.equal(await openFrom("screen=activity&range=7d&filter=all", activityOpener), true)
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
      shut = Boolean(await page.read(`!document.querySelector(".drawer") && location.hash.includes("/activity") && !location.hash.includes("card=")`))
      if (shut) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(shut, true)
    const activityHash = String(await page.read("location.hash"))
    const openerAt = Date.now()
    let opener = false
    while (Date.now() - openerAt < 4_000) {
      opener = Boolean(await page.read(`(() => {
        const node = document.querySelector(${JSON.stringify(activityOpener)})
        node?.focus()
        return document.activeElement === node
      })()`))
      if (opener) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(opener, true)
    await page.read(`document.querySelector(${JSON.stringify(activityOpener)})?.click(); true`)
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
      returned = Boolean(await page.read(`!document.querySelector(".drawer") && document.activeElement === document.querySelector(${JSON.stringify(activityOpener)}) && location.hash === ${JSON.stringify(activityHash)}`))
      if (returned) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(returned, true)
    await page.read(`window.__sameDoc = 1; true`)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy?v=${navSeq}#t=${web.token}&card=${encodeURIComponent(task.id)}` })
    const hashAt = Date.now()
    let hashed = false
    while (Date.now() - hashAt < 8_000) {
      hashed = Boolean(await page.read(`document.querySelector(".drawer-title")?.textContent === "Drawer card" && window.__sameDoc === 1`))
      if (hashed) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(hashed, true, "hash open")
    await page.read(`([...document.querySelectorAll(".lrow")].find((node) => node.textContent.includes(${JSON.stringify(spec.id)})))?.click(); true`)
    const linkedAt = Date.now()
    let linked = ""
    while (Date.now() - linkedAt < 8_000) {
      linked = String(await page.read(`document.querySelector(".drawer-title")?.textContent ?? ""`))
      if (linked === "Linked spec") break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(linked, "Linked spec")
    assert.match(String(await page.read(`location.href`)), new RegExp(`card=${spec.id}`))
    await page.read(`history.back(); true`)
    const prevAt = Date.now()
    let prev = ""
    while (Date.now() - prevAt < 8_000) {
      prev = String(await page.read(`document.querySelector(".drawer-title")?.textContent ?? ""`))
      if (prev === "Drawer card") break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(prev, "Drawer card")
    await page.read(`history.back(); true`)
    const closedAt = Date.now()
    let closed = false
    while (Date.now() - closedAt < 4_000) {
      closed = Boolean(await page.read(`!document.querySelector(".drawer") && window.__sameDoc === 1`))
      if (closed) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(closed, true, "back closes")
  } finally {
    await page.close()
    await web.close()
  }
})
