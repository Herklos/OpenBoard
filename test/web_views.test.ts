import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { drainInbox } from "../src/inbox.ts"
import { Board } from "../src/store.ts"
import { findChrome, readyTask, tmpProject, chromePageList, openChromeSession, stopChrome } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

function chromeBrowserSkip(): string | false {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) return "sandbox not usable"
  if (!findChrome()) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-views-chrome-"))
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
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
    await page.read(`localStorage.setItem("openboard.views", "[null,{},{\\"name\\":1}]"); location.reload(); true`)
    const again = Date.now() + 30_000
    while (Date.now() < again && !await page.read(`Boolean(document.querySelector("h1")?.textContent?.includes("Board") && document.querySelector("[data-marker='views']"))`)) await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(await page.read(`Boolean(document.querySelector("h1")?.textContent?.includes("Board") && document.querySelector("[data-marker='views']"))`), true)
    await page.read(`document.querySelector("[data-marker='views']")?.click(); true`)
    assert.equal(await page.read(`Boolean(document.querySelector("[role='menu']"))`), true)
  } finally {
    await page.close()
  }
})
