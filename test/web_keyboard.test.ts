import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { findChrome, tmpProject, chromePageList, openChromeSession, stopChrome } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-keys-"))
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    await stopChrome(chrome)
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await chromePageList(port)
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const { ws, send, read } = await openChromeSession(target.webSocketDebuggerUrl, close, [["Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const orig = window.matchMedia.bind(window)
    window.matchMedia = (query) => {
      const text = String(query)
      if (text.includes("pointer") || text.includes("hover")) {
        const coarse = sessionStorage.getItem("ob-coarse") === "1"
        const matches = coarse ? text.includes("pointer: coarse") || text.includes("hover: none") : text.includes("pointer: fine") || text.includes("hover: hover")
        const media = { matches, media: text, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } }
        return media
      }
      return orig(query)
    }
  })()` }]])
  return { send, read, close: async () => { ws.close(); await close() } }
}

const key = (name: string, extra = "") => `(() => { const event = new KeyboardEvent("keydown", { key: ${JSON.stringify(name)}, bubbles: true${extra} }); (document.activeElement || document.body).dispatchEvent(event); return true })()`

async function ready(page: { read: (expression: string) => Promise<unknown> }, expression: string) {
  const until = Date.now() + 15_000
  while (Date.now() < until) {
    if (await page.read(expression)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail(expression)
}

test("? sheet, j/k focus and the hint follow the keyboard spec", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Saved filters" }, "planner")
  board.file({ kind: "task", title: "Filter chips", cites: [spec.id] }, "owner")
  board.file({ kind: "task", title: "Export CSV", cites: [spec.id] }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    const contrastOf = `(() => {
      const lum = (rgb) => {
        const parts = rgb.match(/\\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0]
        const channel = (value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
        return 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
      }
      const failures = []
      const nodes = [...document.querySelectorAll(".dialog *")].filter((node) => [...node.childNodes].some((child) => child.nodeType === 3 && (child.textContent || "").trim()))
      for (const node of nodes) {
        const style = getComputedStyle(node)
        const fg = lum(style.color)
        let bgNode = node
        let bg = getComputedStyle(bgNode).backgroundColor
        while (bgNode && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) { bgNode = bgNode.parentElement; bg = bgNode ? getComputedStyle(bgNode).backgroundColor : bg }
        const ratio = (Math.max(fg, lum(bg)) + 0.05) / (Math.min(fg, lum(bg)) + 0.05)
        if (ratio < 4.5) failures.push((node.textContent || "").trim().slice(0, 40) + " " + ratio.toFixed(2))
      }
      return failures
    })()`
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    await ready(page, `location.pathname === "/home" && document.querySelector("h1")?.textContent?.includes("Home")`)
    await page.read(`sessionStorage.removeItem("openboard-list-hint"); true`)
    await page.read(key("?"))
    await ready(page, `Boolean(document.querySelector(".dialog"))`)
    const sheet = await page.read(`(() => {
      const dialog = document.querySelector(".dialog")
      const text = dialog?.innerText ?? ""
      const groups = [...document.querySelectorAll(".shortcuts h3")].map((node) => (node.textContent || "").trim())
      const lists = document.querySelectorAll(".shortcuts dl").length
      const width = dialog ? Math.round(dialog.getBoundingClientRect().width) : 0
      const close = document.querySelector(".dialog [aria-label='Close']")
      const shell = document.querySelector(".shell")?.getBoundingClientRect()
      const hit = shell ? document.elementFromPoint(shell.left + shell.width / 2, shell.top + 8) : null
      const above = Boolean(hit && (hit.closest(".dialog-back") || hit.closest(".dialog")))
      return { text, groups, lists, width, close: Boolean(close), above }
    })()`) as { text: string; groups: string[]; lists: number; width: number; close: boolean; above: boolean }
    assert.equal(sheet.lists, 3)
    assert.deepEqual(sheet.groups, ["Anywhere", "Lists", "Dialogs and drawers"])
    assert.match(sheet.text, /Keyboard shortcuts/)
    assert.match(sheet.text, /New card/)
    assert.match(sheet.text, /⌘\s*K\s*or\s*\//)
    assert.match(sheet.text, /Orchestrator/)
    assert.match(sheet.text, /⌘\s*J/)
    assert.match(sheet.text, /Next \/ previous/)
    assert.match(sheet.text, /Leave the list/)
    assert.match(sheet.text, /Submit/)
    assert.match(sheet.text, /Next field/)
    assert.match(sheet.text, /except ⌘K, ⌘J and Esc/)
    assert.equal(sheet.width, 600)
    assert.equal(sheet.close, true)
    assert.equal(sheet.above, true)
    await page.read(key("?"))
    assert.equal(await page.read(`Boolean(document.querySelector(".dialog"))`), false)
    await page.read(key("?"))
    await page.read(key("Escape"))
    assert.equal(await page.read(`Boolean(document.querySelector(".dialog"))`), false)

    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
        await page.read(key("?"))
        await ready(page, `Boolean(document.querySelector(".dialog"))`)
        const contrast = await page.read(contrastOf) as string[]
        assert.deepEqual(contrast, [], `${theme} ${width}`)
        await page.read(axeSource)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width}`)
        await page.read(key("Escape"))
      }
    }

    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.read(`location.hash = "#domain=engineering&dscreen=board"; true`)
    await ready(page, `document.querySelectorAll(".bcard").length >= 2`)
    await page.read(key("j"))
    const first = await page.read(`(() => {
      const card = document.querySelector(".bcard[aria-current='true']")
      const style = card ? getComputedStyle(card) : null
      return {
        title: card?.querySelector(".bcard-title")?.textContent?.trim() ?? "",
        focus: document.activeElement === card?.querySelector("a.st"),
        outline: style?.outlineWidth ?? "",
        offset: style?.outlineOffset ?? "",
        hint: document.querySelector(".list-hint")?.textContent?.trim() ?? "",
      }
    })()`) as { title: string; focus: boolean; outline: string; offset: string; hint: string }
    assert.equal(first.title, "Filter chips")
    assert.equal(first.focus, true)
    assert.equal(first.outline, "2px")
    assert.equal(first.offset, "2px")
    assert.equal(first.hint, "j k move · Enter open · ? all shortcuts")
    await page.read(`location.reload(); true`)
    await ready(page, `document.querySelectorAll(".bcard").length >= 2`)
    await page.read(key("j"))
    assert.equal(await page.read(`document.querySelector(".list-hint") === null`), true)
    await page.read(key("j"))
    assert.equal(await page.read(`document.querySelector(".bcard[aria-current='true'] .bcard-title")?.textContent?.trim() ?? ""`), "Export CSV")
    await page.read(key("k"))
    assert.equal(await page.read(`document.querySelector(".bcard[aria-current='true'] .bcard-title")?.textContent?.trim() ?? ""`), "Filter chips")
    const realEnter = async () => {
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" })
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })
    }
    await page.read(`document.activeElement?.blur(); true`)
    await realEnter()
    assert.equal(await page.read(`Boolean(document.querySelector(".drawer"))`), false)
    await page.read(`(() => { const b = document.createElement("button"); b.type = "button"; b.dataset.testCardAct = "1"; b.onclick = () => { b.dataset.clicked = "1" }; document.querySelector(".bcard[aria-current='true']")?.appendChild(b); b.focus(); return true })()`)
    await realEnter()
    assert.equal(await page.read(`document.querySelector("[data-test-card-act]")?.dataset.clicked`), "1")
    assert.equal(await page.read(`Boolean(document.querySelector(".drawer"))`), false)
    await page.read(`document.querySelector("[data-test-card-act]")?.remove(); document.querySelector(".bcard[aria-current='true'] a.st")?.focus(); true`)
    await realEnter()
    await ready(page, `Boolean(document.querySelector(".drawer"))`)
    await ready(page, `location.hash.includes("card=") || location.search.includes("card=")`)
    await page.read(`document.querySelector(".drawer [aria-label='Close']")?.click(); true`)
    await ready(page, `!document.querySelector(".drawer")`)
    await page.read(key("j"))
    assert.equal(await page.read(`document.querySelector(".list-hint")?.textContent ?? ""`), "")
    await page.read(key("Escape"))
    assert.equal(await page.read(`document.querySelector("[aria-current='true']") === null`), true)

    await page.read(`location.hash = "#screen=activity"; true`)
    await ready(page, `Boolean(document.querySelector("input.search"))`)
    await page.read(`document.querySelector("input.search").focus(); true`)
    await page.read(key("?"))
    await page.read(key("j"))
    assert.equal(await page.read(`Boolean(document.querySelector(".dialog"))`), false)
    assert.equal(await page.read(`document.querySelector("[aria-current='true']") === null`), true)
    await page.read(key("k", ", ctrlKey: true"))
    await ready(page, `Boolean(document.querySelector(".dialog"))`)
    await page.read(key("Escape"))

    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await page.read(`sessionStorage.setItem("ob-coarse", "1"); location.hash = "#domain=engineering&dscreen=board"; location.reload(); true`)
    await ready(page, `document.querySelector("h1")?.textContent?.includes("Board")`)
    await page.read(`sessionStorage.removeItem("openboard-list-hint"); true`)
    await page.read(key("?"))
    await page.read(key("j"))
    assert.equal(await page.read(`Boolean(document.querySelector(".dialog"))`), false)
    assert.equal(await page.read(`document.querySelector(".list-hint") === null`), true)
    await page.read(`document.querySelector("[aria-label='More']")?.click(); true`)
    const coarseMore = String(await page.read(`[...document.querySelectorAll("[role='menuitemradio']")].map((node) => (node.textContent || "").trim()).join("|")`) ?? "")
    assert.equal(coarseMore.includes("Keyboard shortcuts"), false)

    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.read(`sessionStorage.removeItem("ob-coarse"); location.hash = "#screen=home"; location.reload(); true`)
    await ready(page, `location.pathname === "/home" && document.querySelector("h1")?.textContent?.includes("Home")`)
    await page.read(`document.querySelector("[aria-label='More']")?.click(); true`)
    const fineMore = String(await page.read(`[...document.querySelectorAll("[role='menuitemradio']")].map((node) => (node.textContent || "").trim()).join("|")`) ?? "")
    assert.equal(fineMore, "Home|Product|Activity|Stats|Settings")
    assert.equal(await page.read(`document.querySelector("[aria-label='More']")?.getAttribute("aria-expanded")`), "true")
    assert.equal(await page.read(`document.querySelector("[aria-label='More']")?.getAttribute("aria-haspopup")`), "menu")
    const checked = String(await page.read(`[...document.querySelectorAll("[role='menuitemradio']")].map((node) => (node.textContent || "").trim() + ":" + node.getAttribute("aria-checked")).join("|")`) ?? "")
    assert.equal(checked, "Home:true|Product:false|Activity:false|Stats:false|Settings:false")
    const menuInside = await page.read(`(() => {
      const height = window.innerHeight
      const items = [...document.querySelectorAll("[role='menuitemradio']")]
      return items.length > 0 && items.every((node) => {
        const rect = node.getBoundingClientRect()
        return rect.top >= 0 && rect.bottom <= height && rect.width > 0 && rect.height > 0
      })
    })()`)
    assert.equal(menuInside, true)
    await page.read(key("Escape"))
    assert.equal(await page.read(`document.querySelector("[role='menu']") === null && document.activeElement?.getAttribute("aria-label") === "More" && document.querySelector("[aria-label='More']")?.getAttribute("aria-expanded") === "false"`), true)
    assert.equal(fineMore.includes("Agents"), false)
    assert.equal(/theme/i.test(fineMore), false)
    assert.equal(fineMore.includes("Keyboard shortcuts"), false)
    await page.read(key("?"))
    await ready(page, `Boolean(document.querySelector(".dialog"))`)
  } finally {
    await page.close()
    await web.close()
  }
})

test("phone More menu keeps arrow keys off the board", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  board.file({ kind: "spec_row", title: "Alpha draft" }, "planner")
  board.file({ kind: "spec_row", title: "Beta draft" }, "planner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  const press = async (keyName: string, code: string, vk: number) => {
    const enter = keyName === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...enter })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk })
  }
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
    await ready(page, `document.querySelectorAll(".bcard").length >= 2 && Boolean(document.querySelector("[aria-label='More']"))`)
    await page.read(`document.querySelector("[aria-label='More']").focus(); true`)
    await press("Enter", "Enter", 13)
    await ready(page, `document.activeElement?.getAttribute("role") === "menuitemradio"`)
    const first = String(await page.read(`document.activeElement?.textContent?.trim() || ""`))
    await press("ArrowDown", "ArrowDown", 40)
    const next = String(await page.read(`document.activeElement?.textContent?.trim() || ""`))
    assert.equal(await page.read(`document.activeElement?.getAttribute("role")`), "menuitemradio")
    assert.notEqual(next, first)
    assert.equal(await page.read(`document.activeElement?.closest(".bcard") === null`), true)
    await press("Escape", "Escape", 27)
    await ready(page, `document.querySelector("[role='menu']") === null && document.activeElement?.getAttribute("aria-label") === "More"`)
  } finally {
    await page.close()
    await web.close()
  }
})

test("phone bottom nav stays on screen at 500px", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 500, height: 800, deviceScaleFactor: 1, mobile: true })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    await ready(page, `Boolean(document.querySelector("nav.bottom"))`)
    const visible = await page.read(`(() => {
      const nav = document.querySelector("nav.bottom")
      if (!nav) return false
      const rect = nav.getBoundingClientRect()
      return getComputedStyle(nav).display !== "none" && rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth
    })()`)
    assert.equal(visible, true)
  } finally {
    await page.close()
  }
})

test("narrow board keys stay in the visible column and switch it", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  board.file({ kind: "spec_row", title: "Alpha draft" }, "planner")
  board.file({ kind: "spec_row", title: "Beta draft" }, "planner")
  board.file({ kind: "task", title: "Gamma ready", workflow: "chore" }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    const column = `(() => {
      const on = document.querySelector(".bcol.is-on, .bcol-fold.is-on")
      const current = document.querySelector(".bcard[aria-current='true']")
      const pressed = document.querySelector("[data-col-switch] [aria-selected='true'], [data-col-switch] [aria-pressed='true']")
      return {
        stage: on?.getAttribute("data-stage") ?? "",
        title: current?.querySelector(".bcard-title")?.textContent?.trim() ?? "",
        hidden: Boolean(current && getComputedStyle(current.closest(".bcol, .bcol-fold")).display === "none"),
        pressed: pressed?.getAttribute("data-col") ?? "",
      }
    })()`
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
    await ready(page, `document.querySelectorAll(".bcard").length >= 3`)
    await ready(page, `document.querySelector(".bcol.is-on")?.getAttribute("data-stage") === "draft"`)
    await page.read(key("j"))
    let state = await page.read(column) as { stage: string; title: string; hidden: boolean; pressed: string }
    assert.equal(state.title, "Alpha draft")
    assert.equal(state.hidden, false)
    assert.equal(state.stage, "draft")
    await page.read(key("j"))
    state = await page.read(column) as { stage: string; title: string; hidden: boolean; pressed: string }
    assert.equal(state.title, "Beta draft")
    assert.equal(state.stage, "draft")
    await page.read(key("ArrowDown"))
    state = await page.read(column) as { stage: string; title: string; hidden: boolean; pressed: string }
    assert.equal(state.title, "Beta draft")
    assert.equal(state.stage, "draft")
    await page.read(key("ArrowRight"))
    await ready(page, `document.querySelector(".bcol.is-on, .bcol-fold.is-on")?.getAttribute("data-stage") === "ready"`)
    state = await page.read(column) as { stage: string; title: string; hidden: boolean; pressed: string }
    assert.equal(state.stage, "ready")
    assert.equal(state.pressed, "ready")
    assert.equal(state.hidden, false)
    await page.read(key("j"))
    state = await page.read(column) as { stage: string; title: string; hidden: boolean; pressed: string }
    assert.equal(state.title, "Gamma ready")
    assert.equal(state.stage, "ready")
    await page.read(key("ArrowLeft"))
    await ready(page, `document.querySelector(".bcol.is-on, .bcol-fold.is-on")?.getAttribute("data-stage") === "draft"`)
    state = await page.read(column) as { stage: string; title: string; hidden: boolean; pressed: string }
    assert.equal(state.stage, "draft")
    assert.equal(state.pressed, "draft")
    await page.read(key("k"))
    state = await page.read(column) as { stage: string; title: string; hidden: boolean; pressed: string }
    assert.equal(state.stage, "draft")
    assert.equal(state.hidden, false)
    assert.notEqual(state.title, "Gamma ready")
  } finally {
    await page.close()
    await web.close()
  }
})
