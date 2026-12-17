import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { findChrome, tmpProject } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

const { startWeb } = await import("../src/web/server.ts")

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-composer-chrome-"))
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
  return { read, close: async () => { ws.close(); await close() } }
}

async function until(read: (expression: string) => Promise<unknown>, expression: string) {
  const started = Date.now()
  while (Date.now() - started < 20_000) {
    if (await read(expression)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail(expression)
}

test("the new composer keeps fields, focuses the title, and stays open on a 400", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] ? "sandbox not usable" : findChrome() ? false : "no Chrome" }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  board.file({ kind: "spec_row", title: "Bound retries" }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  try {
    await page.read(`location.href = ${JSON.stringify(`http://127.0.0.1:${web.port}/#t=${web.token}`)}`)
    await until(page.read, `document.querySelector("[data-slot='new'] button") && !document.querySelector("[data-slot='new'] button").disabled`)
    await page.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })); true`)
    await until(page.read, `document.activeElement?.id === "composer-title"`)
    await page.read(`(() => {
      const title = document.getElementById("composer-title")
      const set = (el, value) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement; const desc = Object.getOwnPropertyDescriptor(proto.prototype, "value"); desc.set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }
      set(title, "Login fails on Safari 17")
      document.getElementById("composer-kind").value = "bug"
      document.getElementById("composer-kind").dispatchEvent(new Event("change", { bubbles: true }))
      return true
    })()`)
    await until(page.read, `document.getElementById("composer-steps")`)
    await page.read(`(async () => {
      const set = (el, value) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement; const desc = Object.getOwnPropertyDescriptor(proto.prototype, "value"); desc.set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }
      set(document.getElementById("composer-steps"), "Open /login")
      set(document.getElementById("composer-expected"), "Board")
      set(document.getElementById("composer-actual"), "401")
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      document.getElementById("composer-kind").value = "task"
      document.getElementById("composer-kind").dispatchEvent(new Event("change", { bubbles: true }))
      return true
    })()`)
    await until(page.read, `!document.getElementById("composer-steps") && document.getElementById("composer-title").value === "Login fails on Safari 17"`)
    assert.match(String(await page.read(`document.querySelector("[data-composer]").textContent`)), /kept if you switch back/)
    await page.read(`document.getElementById("composer-kind").value = "bug"; document.getElementById("composer-kind").dispatchEvent(new Event("change", { bubbles: true })); true`)
    await until(page.read, `document.getElementById("composer-steps")?.value === "Open /login" && document.getElementById("composer-actual")?.value === "401"`)
    await page.read(`document.getElementById("composer-kind").value = "task"; document.getElementById("composer-kind").dispatchEvent(new Event("change", { bubbles: true })); true`)
    await until(page.read, `document.querySelector(".composer-add")`)
    await page.read(`document.querySelector(".composer-add").click(); true`)
    await until(page.read, `[...document.querySelectorAll("[role='option']")].some((row) => row.textContent.includes("S-1"))`)
    await page.read(`[...document.querySelectorAll("[role='option']")].find((row) => row.textContent.includes("S-1")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); true`)
    await until(page.read, `document.querySelector("[aria-label='Remove parent S-1']")`)
    await page.read(`document.getElementById("composer-kind").value = "epic"; document.getElementById("composer-kind").dispatchEvent(new Event("change", { bubbles: true })); true`)
    await until(page.read, `document.querySelector("[data-composer]").textContent.includes("Removed S-1")`)
    assert.match(String(await page.read(`document.querySelector("[data-composer]").textContent`)), /an epic can't be under a spec/)
    await page.read(`(() => {
      const orig = window.fetch
      window.fetch = (url, init) => String(url).includes("/api/action") ? Promise.resolve(new Response(JSON.stringify({ error: "invalid", message: "nope" }), { status: 400, headers: { "content-type": "application/json" } })) : orig(url, init)
      document.querySelector("[data-composer] button[type='submit']").click()
      return true
    })()`)
    await until(page.read, `document.querySelector("[data-composer] [role='alert']")`)
    assert.match(String(await page.read(`document.querySelector("[data-composer] [role='alert']").textContent`)), /Could not file: nope/)
    assert.equal(await page.read(`Boolean(document.querySelector("[data-composer]"))`), true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("a read-only link disables New", { skip: process.env[SB_PROFILE] || process.env[SB_ARGS] ? "sandbox not usable" : findChrome() ? false : "no Chrome" }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  const page = await openChrome(browser)
  try {
    await page.read(`location.href = ${JSON.stringify(`http://127.0.0.1:${web.port}/#t=${web.token}`)}`)
    await until(page.read, `document.querySelector("[data-slot='new'] button")`)
    await until(page.read, `document.querySelector("[data-slot='new'] button").disabled`)
    assert.match(String(await page.read(`document.querySelector("[data-slot='new'] button").title`)), /Read-only/)
    await page.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })); true`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await page.read(`Boolean(document.querySelector("[data-composer]"))`), false)
  } finally {
    await page.close()
    await web.close()
  }
})
