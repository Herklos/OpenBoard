import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { drainInbox } from "../src/inbox.ts"
import { Board } from "../src/store.ts"
import { findChrome, readyTask, tmpProject, chromePageList, openChromeSession, stopChrome, chromeArgs } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

function chromeBrowserSkip(): string | false {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) return "sandbox not usable"
  if (!findChrome()) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-views-chrome-"))
  const chrome = spawn(browser, chromeArgs(profile), { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    await stopChrome(chrome)
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* profile */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await chromePageList(port)
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const { ws, send, read } = await openChromeSession(target.webSocketDebuggerUrl, close)
  return { send, read, close: async () => { ws.close(); await close() } }
}

test("saved views apply, save, stay in this browser, and lock when read-only", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  readyTask({ board } as never, "Ship the ledger")
  board.close()
  writeFileSync(join(project.dir, ".board/views.yaml"), "- name: Ops\n  query: scope=ops&q=deploy\n- name: Road bugs\n  query: scope=bugs&tab=roadmap\n- name: Bugs\n  query: scope=bugs&tab=board\n")
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (await page.read(`(document.body?.textContent || "").includes("Ship the ledger")`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const place = async () => page.read(`(() => { const head = document.querySelector(".surface > .page-head"); const btn = head?.querySelector("[data-marker='views']"); const panel = document.querySelector("#surface-panel"); return { inHead: !!btn, inPanel: !!(panel && panel.querySelector("[data-marker='views']")), count: document.querySelectorAll("[data-marker='views']").length } })()`) as Promise<{ inHead: boolean; inPanel: boolean; count: number }>
    const boardPlace = await place()
    assert.equal(boardPlace.inHead, true)
    assert.equal(boardPlace.inPanel, false)
    assert.equal(boardPlace.count, 1)
    await page.read(`location.hash = "#/board/roadmap&scope=bugs"`)
    const roadUntil = Date.now() + 8_000
    while (Date.now() < roadUntil) {
      const label = String(await page.read(`document.querySelector(".surface > .page-head [data-marker='views']")?.textContent || ""`))
      if (label.includes("Road bugs")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    const roadPlace = await place()
    assert.equal(roadPlace.inHead, true)
    assert.equal(roadPlace.inPanel, false)
    assert.equal(roadPlace.count, 1)
    assert.match(String(await page.read(`document.querySelector(".surface > .page-head [data-marker='views']")?.textContent || ""`)), /Road bugs/)
    await page.read(`location.hash = "#/board"`)
    const back = Date.now() + 8_000
    while (Date.now() < back) {
      if (await page.read(`(document.body?.textContent || "").includes("Ship the ledger")`)) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(String(await page.read(`document.querySelector("[data-marker='views']")?.textContent || ""`)), /All work/)
    const boardHeads = await page.read(`[...document.querySelectorAll("h1, h2")].map((el) => (el.textContent || "").trim()).filter((text) => text === "Board").length`)
    assert.equal(boardHeads, 1)
    await page.read(`document.querySelector("[data-marker='views']")?.click()`)
    let listed = ""
    const listedUntil = Date.now() + 8_000
    while (Date.now() < listedUntil) {
      listed = String(await page.read(`document.querySelector("[role='menu']")?.textContent || ""`))
      if (listed.includes("Ops")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(listed, /Built in/)
    assert.match(listed, /All work/)
    assert.match(listed, /On this board · everyone/)
    assert.match(listed, /Ops/)
    assert.match(listed, /search "deploy"/)
    const menuRoles = await page.read(`(() => {
      const menu = document.querySelector("[role='menu']")
      const allowed = new Set(["none", "presentation", "group", "menuitem", "menuitemcheckbox", "menuitemradio"])
      const rows = [...(menu?.children ?? [])].filter((el) => !allowed.has(el.getAttribute("role") || ""))
      const buttons = [...(menu?.querySelectorAll("button") ?? [])].filter((el) => !(el.getAttribute("role") || "").startsWith("menuitem"))
      return { rows: rows.map((el) => el.className), buttons: buttons.map((el) => (el.textContent || "").trim()) }
    })()`) as { rows: string[]; buttons: string[] }
    assert.deepEqual(menuRoles, { rows: [], buttons: [] })
    await page.read(`document.querySelector("[data-view='Ops']")?.click()`)
    const hashed = Date.now() + 8_000
    let href = ""
    while (Date.now() < hashed) {
      href = String(await page.read("location.hash + location.search") ?? "")
      const gone = await page.read(`!(document.body?.textContent || "").includes("Ship the ledger")`)
      if (href.includes("scope=ops") && href.includes("q=deploy") && gone) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(href, /scope=ops/)
    assert.match(href, /q=deploy|q=deploy/)
    assert.equal(await page.read(`(document.body?.textContent || "").includes("Ship the ledger")`), false)
    await page.read(`document.querySelector("[data-marker='views']")?.click()`)
    await page.read(`document.querySelector("[data-save-current]")?.click()`)
    const whoReady = Date.now() + 4_000
    while (Date.now() < whoReady && !await page.read(`Boolean(document.querySelector("[data-view-who='board']"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(await page.read(`document.querySelector("[data-view-who='board']")?.disabled === true`), false)
    await page.read(`(() => { const input = document.querySelector("#field-name"); input.value = "Ops only"; input.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    const posts: string[] = []
    await page.read(`window.__posts = []; const orig = window.fetch; window.fetch = function(url, init) { if (String(url).includes("/api/action") && init && init.body) window.__posts.push(String(init.body)); return orig.apply(this, arguments) }`)
    await page.read(`document.querySelector("[data-view-save]")?.click()`)
    const posted = Date.now() + 5_000
    let body = ""
    while (Date.now() < posted) {
      body = String(await page.read(`(window.__posts || []).join("\\n")`) ?? "")
      if (body.includes("save_view") && body.includes("Ops only")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(body, /save_view/)
    assert.match(body, /Ops only/)
    await page.read(`document.querySelector("[data-marker='views']")?.click()`)
    let savedMenu = ""
    const savedMenuUntil = Date.now() + 8_000
    while (Date.now() < savedMenuUntil) {
      savedMenu = String(await page.read(`document.querySelector("[role='menu']")?.textContent || ""`))
      if (savedMenu.includes("Ops only")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(savedMenu, /On this board · everyone/)
    assert.match(savedMenu, /Ops only/)
    await page.read(`document.querySelector("[data-save-current]")?.click()`)
    await page.read(`(() => { const input = document.querySelector("#field-name"); input.value = "Mine"; input.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("[data-view-who='browser']")?.click(); return true })()`)
    await page.read(`document.querySelector("[data-view-save]")?.click()`)
    assert.equal(await page.read(`Boolean((() => { try { return JSON.parse(localStorage.getItem("openboard.views") || "[]").some((row) => row && row.name === "Mine") } catch { return false } })())`), true)
    await page.send("Page.reload", { ignoreCache: true })
    const again = Date.now() + 30_000
    while (Date.now() < again) {
      if (await page.read(`Boolean(document.querySelector("[data-marker='views']"))`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    let local = ""
    const localUntil = Date.now() + 8_000
    while (Date.now() < localUntil) {
      await page.read(`document.querySelector("[data-marker='views']")?.click()`)
      local = String(await page.read(`document.querySelector("[role='menu']")?.textContent || ""`))
      if (local.includes("Mine")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(local, /Only in this browser/)
    assert.match(local, /Mine/)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    const overflow = await page.read(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`)
    assert.equal(overflow, true)
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`)
    let closed = false
    const closeUntil = Date.now() + 2_000
    while (Date.now() < closeUntil) {
      closed = Boolean(await page.read(`!document.querySelector("[data-view='Mine']")`))
      if (closed) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.equal(closed, true)
  } finally {
    await page.close()
    await web.close()
  }
  const readOnly = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false }); t.after(() => readOnly.close())
  let locked: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    locked = await openChrome(browser)
    await locked.send("Page.navigate", { url: `${readOnly.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (await locked.read(`document.querySelector("[data-marker='views']")`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await locked.read(`document.querySelector("[data-marker='views']")?.click()`)
    const deleteUntil = Date.now() + 8_000
    while (Date.now() < deleteUntil) {
      if (await locked.read(`Boolean(document.querySelector("[data-view-more='Ops']"))`)) break
      await locked.read(`document.querySelector("[data-marker='views']")?.click()`)
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    const saveDisabled = await locked.read(`document.querySelector("[data-save-current]")?.disabled === true`)
    assert.equal(saveDisabled, false)
    await locked.read(`document.querySelector("[data-save-current]")?.click()`)
    const dialog = Date.now() + 4_000
    while (Date.now() < dialog && !await locked.read(`Boolean(document.querySelector("#field-name") && document.querySelector("[data-view-who='board']"))`)) {
      await locked.read(`document.querySelector("[data-marker='views']")?.click()`)
      await locked.read(`document.querySelector("[data-save-current]")?.click()`)
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    const boardRadio = await locked.read(`document.querySelector("[data-view-who='board']")?.disabled === true`)
    const boardReason = String(await locked.read(`document.querySelector("[data-view-who='board']")?.getAttribute("title") || ""`))
    assert.equal(boardRadio, true)
    assert.match(boardReason, /Read-only link: saving views needs a page opened without --read-only/)
    await locked.read(`(() => { const input = document.querySelector("#field-name"); input.value = "Local only"; input.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("[data-view-who='browser']")?.click(); return true })()`)
    await locked.read(`window.__posts = []; const orig = window.fetch; window.fetch = function(url, init) { if (String(url).includes("/api/action") && init && init.body) window.__posts.push(String(init.body)); return orig.apply(this, arguments) }`)
    await locked.read(`document.querySelector("[data-view-save]")?.click()`)
    const stored = Date.now() + 4_000
    let localViews = ""
    while (Date.now() < stored) {
      localViews = String(await locked.read(`localStorage.getItem("openboard.views") || ""`))
      if (localViews.includes("Local only")) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.match(localViews, /Local only/)
    assert.equal(String(await locked.read(`(window.__posts || []).join("\\n")`)).includes("save_view"), false)
    await locked.read(`document.querySelector("[data-marker='views']")?.click()`)
    const again = Date.now() + 4_000
    while (Date.now() < again && !await locked.read(`Boolean(document.querySelector("[data-view-more='Ops']"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    await locked.read(`document.querySelector("[data-view-more='Ops']")?.click()`)
    const deleteTitle = String(await locked.read(`document.querySelector("[aria-label='Delete view Ops']")?.getAttribute("title") || ""`))
    assert.match(deleteTitle, /Read-only link/)
    assert.equal(await locked.read(`document.querySelector("[aria-label='Delete view Ops']")?.disabled === true`), true)
  } finally {
    await locked?.close()
    await readOnly.close()
  }
})

test("a saved default view filters the board unless the URL already has a query", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  readyTask({ board } as never, "Ship the ledger")
  board.close()
  writeFileSync(join(project.dir, ".board/views.yaml"), "- name: Ops\n  query: scope=ops&q=deploy\n")
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (await page.read(`Boolean(document.querySelector("[data-marker='views']"))`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await page.read(`localStorage.setItem("openboard.views", JSON.stringify([{ name: "Mine", query: "scope=bugs" }, { name: "Ops", query: "scope=bugs" }])); localStorage.setItem("openboard.view.default", "Mine")`)
    await page.send("Page.reload", { ignoreCache: true })
    const applied = Date.now() + 8_000
    let href = ""
    while (Date.now() < applied) {
      href = String(await page.read("location.hash + location.search") ?? "")
      if (href.includes("scope=bugs")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(href, /scope=bugs/)
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board&scope=features` })
    const explicit = Date.now() + 8_000
    while (Date.now() < explicit) {
      href = String(await page.read("location.hash + location.search") ?? "")
      const ready = await page.read(`document.querySelector("[data-scope='features']")?.getAttribute("aria-checked") === "true"`)
      if (ready && href.includes("scope=features")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
    href = String(await page.read("location.hash + location.search") ?? "")
    assert.match(href, /scope=features/)
    assert.equal(href.includes("scope=bugs"), false)
    await page.read(`document.querySelector("[data-marker='views']")?.click()`)
    const listed = Date.now() + 8_000
    while (Date.now() < listed && !await page.read(`Boolean(document.querySelector("[data-view-more='Ops']"))`)) {
      await page.read(`document.querySelector("[data-marker='views']")?.click()`)
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    await page.read(`document.querySelectorAll("[data-view-more='Ops']")[0]?.click()`)
    const def = Date.now() + 4_000
    while (Date.now() < def && !await page.read(`Boolean(document.querySelector("[data-view-default='Ops']"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    const sharedDefault = String(await page.read(`(() => { const rows = [...document.querySelectorAll("[data-view-actions]")]; const shared = rows.find((row) => (row.textContent || "").includes("Keep only in this browser")); shared?.querySelector("[data-view-default='Ops']")?.click(); return localStorage.getItem("openboard.view.default") || "" })()`))
    assert.equal(sharedDefault, "board:Ops")
    await page.read(`location.hash = "#/board"`)
    await page.send("Page.reload", { ignoreCache: true })
    const shared = Date.now() + 8_000
    while (Date.now() < shared) {
      href = String(await page.read("location.hash + location.search") ?? "")
      if (href.includes("scope=ops") && href.includes("q=deploy")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(href, /scope=ops/)
    assert.match(href, /q=deploy/)
    assert.equal(href.includes("scope=bugs"), false)
  } finally {
    await page.close()
    await web.close()
  }
})

test("view menu groups, edited banner, row actions, done line, axe and 390", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  readyTask({ board } as never, "Ship the ledger")
  board.close()
  writeFileSync(join(project.dir, ".board/views.yaml"), "- name: Build review\n  query: scope=bugs\n")
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (await page.read(`(document.body?.textContent || "").includes("Ship the ledger")`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await page.read(`localStorage.setItem("openboard.views", JSON.stringify([{ name: "Mine", query: "scope=ops" }]))`)
    await page.send("Page.reload", { ignoreCache: true })
    while (Date.now() < until) {
      if (await page.read(`Boolean(document.querySelector("[data-marker='views']"))`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await page.read(`document.querySelector("[data-marker='views']")?.click()`)
    let menu = ""
    const listed = Date.now() + 8_000
    while (Date.now() < listed) {
      menu = String(await page.read(`document.querySelector("[role='menu']")?.textContent || ""`))
      if (menu.includes("Build review") && menu.includes("Mine")) break
      await page.read(`document.querySelector("[data-marker='views']")?.click()`)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.match(menu, /On this board · everyone/)
    assert.match(menu, /Only in this browser/)
    assert.equal(await page.read(`!document.querySelector("[data-view-hint]")`), true)
    await page.read(`document.querySelector("[data-view='Build review']")?.click()`)
    const hashed = Date.now() + 8_000
    while (Date.now() < hashed && !String(await page.read("location.hash + location.search")).includes("scope=bugs")) await new Promise((resolve) => setTimeout(resolve, 50))
    await page.read(`document.querySelector("[data-scope='all']")?.click()`)
    const edited = Date.now() + 8_000
    let banner = ""
    while (Date.now() < edited) {
      await page.read(`document.querySelector("[data-marker='views']")?.click()`)
      banner = String(await page.read(`document.querySelector("[data-view-edited]")?.textContent || ""`))
      if (banner.includes("Build review") && banner.includes("filter")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(banner, /Current: Build review/)
    assert.match(banner, /filter/)
    await page.read(`document.querySelector("[data-view-reset]")?.click()`)
    const reset = Date.now() + 8_000
    while (Date.now() < reset && String(await page.read("location.hash + location.search")).includes("scope=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.match(String(await page.read("location.hash + location.search")), /scope=bugs/)
    await page.read(`document.querySelector("[data-marker='views']")?.click()`)
    await page.read(`document.querySelector("[data-view-more='Mine']")?.click()`)
    const actionsUntil = Date.now() + 8_000
    let actions = ""
    while (Date.now() < actionsUntil) {
      actions = String(await page.read(`document.querySelector("[data-view-actions]")?.textContent || ""`))
      if (actions.includes("Rename")) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.match(actions, /Rename/)
    assert.match(actions, /Share to this board/)
    assert.match(actions, /Open this view by default/)
    assert.match(actions, /Copy link/)
    assert.match(actions, /Delete/)
    await page.read(`window.__copied = ""; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (text) => { window.__copied = text; return Promise.resolve() } } })`)
    await page.read(`(() => { if (!document.querySelector("[data-view-actions]")) { document.querySelector("[data-view-more='Mine']")?.click() } document.querySelector("[data-view-link='Mine']")?.click(); return true })()`)
    const copied = Date.now() + 3_000
    let link = ""
    while (Date.now() < copied) {
      link = String(await page.read(`window.__copied || ""`))
      if (link.includes("scope=ops")) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.match(link, /^https?:\/\//)
    assert.match(link, /scope=ops/)
    await page.read(`localStorage.setItem("openboard.views", JSON.stringify([{ name: "Mine", query: "scope=ops" }])); true`)
    await page.send("Page.navigate", { url: link })
    const linked = Date.now() + 20_000
    while (Date.now() < linked) {
      const place = String(await page.read("location.pathname + location.search + location.hash") ?? "")
      const ready = await page.read(`Boolean(document.querySelector("[data-marker='views']"))`)
      if (place.includes("scope=ops") && ready) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(String(await page.read("location.pathname + location.search + location.hash") ?? ""), /scope=ops/)
    assert.equal(await page.read(`(document.body?.textContent || "").includes("Ship the ledger")`), false)
    await page.read(`localStorage.setItem("openboard.views", JSON.stringify([{ name: "Mine", query: "scope=ops" }])); true`)
    await page.read(`(() => { if (!document.querySelector("[role='menu']")) document.querySelector("[data-marker='views']")?.click(); if (!document.querySelector("[data-view-more='Mine']")) document.querySelector("[data-marker='views']")?.click(); document.querySelector("[data-view-more='Mine']")?.click(); return true })()`)
    const def = Date.now() + 5_000
    while (Date.now() < def && !await page.read(`Boolean(document.querySelector("[data-view-default='Mine']"))`)) {
      await page.read(`(() => { if (!document.querySelector("[role='menu']")) document.querySelector("[data-marker='views']")?.click(); document.querySelector("[data-view-more='Mine']")?.click(); return true })()`)
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    await page.read(`document.querySelector("[data-view-default='Mine']")?.click()`)
    assert.equal(await page.read(`localStorage.getItem("openboard.view.default")`), "Mine")
    await page.read(`(() => { if (!document.querySelector("[role='menu']")) document.querySelector("[data-marker='views']")?.click(); document.querySelector("[data-view-more='Mine']")?.click(); return true })()`)
    const renameWait = Date.now() + 3_000
    while (Date.now() < renameWait && !await page.read(`Boolean(document.querySelector("[data-view-rename-start='Mine']"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    await page.read(`document.querySelector("[data-view-rename-start='Mine']")?.click()`)
    const inputWait = Date.now() + 3_000
    while (Date.now() < inputWait && !await page.read(`Boolean(document.querySelector("[data-view-rename='Mine']"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    const renamedNow = String(await page.read(`(() => { const input = document.querySelector("[data-view-rename='Mine']"); if (!input) return false; input.focus(); input.value = "Mine only"; input.dispatchEvent(new FocusEvent("blur")); return input.value + " :: " + (localStorage.getItem("openboard.views") || "") })()`))
    assert.match(renamedNow, /Mine only/)
    const renamed = Date.now() + 4_000
    while (Date.now() < renamed && !String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Mine only")) await new Promise((resolve) => setTimeout(resolve, 40))
    assert.match(String(await page.read(`localStorage.getItem("openboard.views") || ""`)), /Mine only/)
    await page.read(`(() => { if (!document.querySelector("[role='menu']")) document.querySelector("[data-marker='views']")?.click(); document.querySelector("[data-view-more='Mine only']")?.click(); return true })()`)
    const deleteWait = Date.now() + 3_000
    while (Date.now() < deleteWait && !await page.read(`Boolean(document.querySelector("[data-view-delete='Mine only']"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    await page.read(`document.querySelector("[data-view-delete='Mine only']")?.click()`)
    const gone = Date.now() + 4_000
    while (Date.now() < gone && String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Mine only")) await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Mine only"), false)
    await page.read(`document.querySelector("[data-toast-undo]")?.click()`)
    const back = Date.now() + 4_000
    while (Date.now() < back && !String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Mine only")) await new Promise((resolve) => setTimeout(resolve, 40))
    assert.match(String(await page.read(`localStorage.getItem("openboard.views") || ""`)), /Mine only/)
    await page.read(`(() => { if (!document.querySelector("[role='menu']")) document.querySelector("[data-marker='views']")?.click(); document.querySelector("[data-view-more='Mine only']")?.click(); return true })()`)
    const moveWait = Date.now() + 3_000
    while (Date.now() < moveWait && !await page.read(`Boolean(document.querySelector("[data-view-move='Mine only']"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    await page.read(`window.__posts = []; const orig = window.fetch; window.fetch = function(url, init) { if (String(url).includes("/api/action") && init && init.body) window.__posts.push(String(init.body) + " " + ""); return orig.apply(this, arguments) }`)
    await page.read(`document.querySelector("[data-view-move='Mine only']")?.click()`)
    const posted = Date.now() + 3_000
    let post = ""
    while (Date.now() < posted) {
      post = String(await page.read(`(window.__posts || []).join("\\n")`) ?? "")
      if (post.includes("save_view")) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.match(post, /Mine only/)
    // shareLocal keeps the browser copy until the board confirms the saved view.
    assert.match(String(await page.read(`localStorage.getItem("openboard.views") || ""`)), /Mine only/)
    const boardDir = join(project.dir, ".board")
    const applying = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try { await drainInbox(applying, boardDir) } finally { applying.close() }
    const dropped = Date.now() + 8_000
    while (Date.now() < dropped && String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Mine only")) await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Mine only"), false)
    const line = String(await page.read(`document.querySelector("[data-done-line]")?.textContent || ""`))
    assert.match(line, /Last 7 days|No cards done yet/)
    await page.read(`document.querySelector("[data-col-menu]")?.click()`)
    const doneMenuWait = Date.now() + 4_000
    while (Date.now() < doneMenuWait && !await page.read(`Boolean(document.querySelector("[data-done-menu]"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(await page.read(`Boolean(document.querySelector("[data-done-menu]"))`), true)
    const periods = String(await page.read(`document.querySelector("[data-done-menu]")?.textContent || ""`))
    assert.match(periods, /Last 24 hours/)
    assert.match(periods, /Last 7 days/)
    assert.match(periods, /Last 30 days/)
    assert.match(periods, /Done cards shown for/)
    assert.match(periods, /All time/)
    await page.read(`document.querySelector("[data-done-period='24h']")?.click()`)
    const donePickWait = Date.now() + 4_000
    while (Date.now() < donePickWait && !await page.read(`!document.querySelector("[data-done-menu]") && (document.querySelector("[data-col-menu]")?.textContent || "").includes("24h")`)) await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(await page.read(`!document.querySelector("[data-done-menu]") && (document.querySelector("[data-col-menu]")?.textContent || "").includes("24h")`), true)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await page.read(axeSource)
    const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
    assert.deepEqual(axe, [])
    const overflow = await page.read(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`)
    assert.equal(overflow, true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("failed browser view writes leave Save, Rename, and Delete in place", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  readyTask({ board } as never, "Ship the ledger")
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  const wait = async (expr: string) => {
    const until = Date.now() + 20_000
    while (Date.now() < until) {
      if (await page.read(expr)) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.fail(expr)
  }
  try {
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    await wait(`Boolean(document.querySelector("[data-marker='views']"))`)
    const boardUrl = String(await page.read(`location.origin + "/board?domain=engineering&q=builder"`))
    await page.read(`localStorage.setItem("openboard.views", JSON.stringify([{ name: "Mine", query: "scope=bugs" }, { name: "Ops", query: "scope=ops" }])); true`)
    await page.send("Page.navigate", { url: boardUrl })
    await wait(`document.querySelector("h1")?.textContent?.includes("Board") && (document.querySelector("[data-marker='views']")?.textContent || "").includes("Filtered")`)
    await page.read(`(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function(key, value) { if (key === "openboard.views") throw new Error("quota"); return orig.call(this, key, value) }; document.querySelector("[data-marker='views']")?.click(); return true })()`)
    await wait(`Boolean(document.querySelector("[data-view-more='Mine']"))`)
    await page.read(`document.querySelector("[data-view-more='Mine']")?.click(); true`)
    await wait(`Boolean(document.querySelector("[data-view-delete='Mine']"))`)
    await page.read(`document.querySelector("[data-view-delete='Mine']")?.click(); true`)
    await wait(`(document.querySelector("[data-view-error]")?.textContent || "").includes("Browser storage is unavailable.")`)
    assert.equal(await page.read(`Boolean(document.querySelector("[data-toast-undo]"))`), false)
    assert.match(String(await page.read(`localStorage.getItem("openboard.views") || ""`)), /Mine/)
    await page.read(`document.querySelector("[data-view-more='Ops']")?.click(); true`)
    await wait(`Boolean(document.querySelector("[data-view-rename-start='Ops']"))`)
    await page.read(`document.querySelector("[data-view-rename-start='Ops']")?.click(); true`)
    await wait(`Boolean(document.querySelector("[data-view-rename='Ops']"))`)
    await page.read(`(() => { const input = document.querySelector("[data-view-rename='Ops']"); input.focus(); input.value = "Ops two"; input.dispatchEvent(new FocusEvent("blur")); return true })()`)
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(await page.read(`Boolean(document.querySelector("[data-view-rename='Ops']"))`), true)
    assert.equal(String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Ops two"), false)
    await page.read(`document.querySelector("[data-save-current]")?.click(); true`)
    await wait(`Boolean(document.querySelector("[aria-label='Save view']"))`)
    await page.read(`(() => { document.querySelector("[data-view-who='browser']")?.click(); const input = document.getElementById("field-name"); const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value"); proto.set.call(input, "Kept"); input.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("[data-view-save]")?.click(); return true })()`)
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(await page.read(`Boolean(document.querySelector("[aria-label='Save view']"))`), true)
    assert.match(String(await page.read(`document.querySelector("[data-view-error]")?.textContent || ""`)), /Browser storage is unavailable/)
    assert.equal(String(await page.read(`localStorage.getItem("openboard.views") || ""`)).includes("Kept"), false)
  } finally {
    await page.close()
    await web.close()
  }
})

test("a malformed saved-view entry does not crash Board", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until && !await page.read(`Boolean(document.querySelector("h1")?.textContent?.includes("Board"))`)) await new Promise((resolve) => setTimeout(resolve, 80))
    await page.read(`window.__obReloadGuard = 1; localStorage.setItem("openboard.views", "[null,{},{\\"name\\":1}]"); location.reload(); true`)
    const again = Date.now() + 30_000
    const reloaded = `Boolean(!window.__obReloadGuard && document.querySelector("h1")?.textContent?.includes("Board") && document.querySelector("[data-marker='views']"))`
    while (Date.now() < again && !await page.read(reloaded)) await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(await page.read(reloaded), true)
    await page.read(`document.querySelector("[data-marker='views']")?.click(); true`)
    const menuUntil = Date.now() + 5_000
    while (Date.now() < menuUntil && !await page.read(`Boolean(document.querySelector("[role='menu']"))`)) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(await page.read(`Boolean(document.querySelector("[role='menu']"))`), true)
  } finally {
    await page.close()
  }
})

test("Save view focuses the name field and returns focus on Cancel or Escape", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  const wait = async (expression: string) => {
    const until = Date.now() + 15_000
    while (Date.now() < until) {
      if (await page.read(expression)) return
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.fail(expression)
  }
  const openSave = async () => {
    await page.read(`document.querySelector("[data-marker='views']")?.click(); true`)
    await wait(`Boolean(document.querySelector("[data-save-current]"))`)
    await page.read(`document.querySelector("[data-save-current]")?.click(); true`)
    await wait(`document.activeElement?.id === "field-name"`)
    assert.equal(await page.read(`Boolean([...document.querySelectorAll("[role='dialog'] button")].some((node) => (node.textContent || "").trim() === "Cancel"))`), true)
  }
  try {
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    await wait(`Boolean(document.querySelector("[data-testid='app-shell']") && document.querySelector("h1")?.textContent?.includes("Board") && document.querySelector("[data-marker='views']"))`)
    await openSave()
    await page.read(`([...document.querySelectorAll("[role='dialog'] button")].find((node) => (node.textContent || "").trim() === "Cancel")).click(); true`)
    await wait(`document.querySelector("[role='dialog']") === null && document.activeElement?.matches("[data-marker='views']")`)
    await openSave()
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await wait(`document.querySelector("[role='dialog']") === null && document.activeElement?.matches("[data-marker='views']")`)
  } finally {
    await page.close()
  }
})
