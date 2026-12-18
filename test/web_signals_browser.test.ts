import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { findChrome, tmpProject, chromePageList } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-signals-"))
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
  const until = async (expression: string) => {
    const end = Date.now() + 12_000
    while (Date.now() < end) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await close() } }
}

function inboxActions(dir: string): { action?: string; args?: Record<string, unknown> }[] {
  const inbox = join(dir, ".board", "inbox")
  let names: string[] = []
  try { names = readdirSync(inbox) } catch { return [] }
  return names.filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(inbox, name), "utf8")) as { action?: string; args?: Record<string, unknown> })
}

test("signals and decisions screens triage and filter", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 180_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "product"]).code, 0)
  const board = Board.open(project.log, loadConfig(`${project.dir}/.board`))
  const idea = board.file({ kind: "idea", title: "Offline board", body: "Keep **working**", domain: "product" }, "owner")
  const open = board.file({ kind: "decision", title: "Keep the journal", domain: "engineering" }, "owner")
  const dropped = board.file({ kind: "decision", title: "Drop sync", domain: "engineering" }, "owner")
  board.cancel(dropped.id, "replaced")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    await page.read(`location.hash = "#/product/signals"; true`)
    assert.equal(await page.until(`document.body.innerText.includes("Offline board") && (document.querySelector("[data-signal-detail]")?.innerText || "").includes("working")`), true)
    assert.equal(await page.read(`document.querySelector(".signal-row svg")?.getAttribute("aria-label")`), "idea")
    assert.match(String(await page.read(`document.querySelector("[data-signal-detail]")?.innerText || ""`)), /No spec yet/)
    assert.match(String(await page.read(`document.querySelector("[data-signal-detail]")?.innerText || ""`)), /working/)
    await page.read(press("c"))
    assert.equal(await page.until(`document.querySelector("[role=dialog] h2")?.textContent?.includes(${JSON.stringify(idea.id)})`), true)
    assert.equal(await page.read(`document.querySelector("#field-title")?.value`), "Offline board")
    assert.equal(await page.read(`[...document.querySelectorAll("[role=dialog] .segmented button")].find((el) => el.getAttribute("aria-pressed") === "true")?.textContent`), "Spec")
    await page.read(`document.querySelector('[aria-label="Create"]')?.click(); true`)
    const filedAt = Date.now()
    let filed = false
    while (Date.now() - filedAt < 8_000) {
      filed = inboxActions(project.dir).some((item) => item.action === "file" && Array.isArray(item.args?.refs) && (item.args.refs as string[]).includes(idea.id) && item.args.kind === "spec_row")
      if (filed) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(filed, true)
    await page.read(press("c"))
    assert.equal(await page.until(`document.querySelector("[role=dialog] .segmented")`), true)
    await page.read(`[...document.querySelectorAll("[role=dialog] .segmented button")].find((el) => el.textContent === "Epic")?.click(); true`)
    await page.read(`document.querySelector('[aria-label="Create"]')?.click(); true`)
    const epicAt = Date.now()
    let epic = false
    while (Date.now() - epicAt < 8_000) {
      epic = inboxActions(project.dir).some((item) => item.action === "file" && Array.isArray(item.args?.refs) && (item.args.refs as string[]).includes(idea.id) && item.args.kind === "epic")
      if (epic) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(epic, true)
    await page.read(`document.querySelector('[aria-label="Decline D"]')?.click(); true`)
    assert.equal(await page.until(`document.querySelector("#field-note")`), true)
    await page.read(`document.querySelector("#field-note")?.focus(); document.querySelector("#field-note").value = "next year"; document.querySelector("#field-note").dispatchEvent(new Event("input", { bubbles: true })); true`)
    await page.read(`document.querySelector('[aria-label="Decline"]')?.click(); true`)
    const declinedAt = Date.now()
    let note = ""
    while (Date.now() - declinedAt < 8_000) {
      const hit = inboxActions(project.dir).find((item) => item.action === "cancel" && item.args?.id === idea.id)
      note = typeof hit?.args?.note === "string" ? hit.args.note : ""
      if (note) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(note, "Not planned: next year")
    await page.read(`location.hash = "#/product/decisions"; true`)
    assert.equal(await page.until(`document.body.innerText.includes("Keep the journal") && document.body.innerText.includes("Drop sync")`), true)
    await page.read(`[...document.querySelectorAll("[data-decision-filter]")].find((el) => el.textContent.includes("Superseded"))?.click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("Drop sync") && !document.body.innerText.includes("Keep the journal")`), true)
    assert.equal(open.id.length > 0, true)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await page.read(`location.hash = "#/product/signals"; true`)
    assert.equal(await page.until(`document.body.innerText.includes("Offline board")`), true)
    const overflow = await page.read(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`)
    assert.equal(overflow, false)
  } finally {
    await page?.close()
    await web.close()
  }
})

const press = (name: string) => `(() => { const event = new KeyboardEvent("keydown", { key: ${JSON.stringify(name)}, bubbles: true }); (document.activeElement || document.body).dispatchEvent(event); return true })()`

test("j moves the signal detail and Enter opens the record", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "product"]).code, 0)
  const board = Board.open(project.log, loadConfig(`${project.dir}/.board`))
  const older = board.file({ kind: "idea", title: "Older signal", domain: "product" }, "owner")
  board.file({ kind: "idea", title: "Newer signal", domain: "product" }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    await page.read(`location.hash = "#/product/signals"; true`)
    assert.equal(await page.until(`document.querySelector("[data-signal-detail] h2")?.textContent === "Newer signal"`), true)
    await page.read(press("j"))
    assert.equal(await page.until(`document.querySelector("[data-signal-detail] h2")?.textContent === "Older signal"`), true)
    assert.equal(await page.read(`document.querySelector(".signal-row[aria-current='true']")?.getAttribute("data-id")`), older.id)
    await page.read(press("Enter"))
    assert.equal(await page.until(`Boolean(document.querySelector(".drawer")) && (document.querySelector("#card-title")?.textContent || "").includes("Older signal")`), true)
  } finally {
    await page?.close()
    await web.close()
  }
})

test("a read-only link disables signal triage", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "product"]).code, 0)
  const board = Board.open(project.log, loadConfig(`${project.dir}/.board`))
  board.file({ kind: "idea", title: "Read only idea", domain: "product" }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    await page.read(`location.hash = "#/product/signals"; true`)
    assert.equal(await page.until(`document.querySelector('[aria-label="Create spec C"]')`), true)
    const create = await page.read(`document.querySelector('[aria-label="Create spec C"]')?.disabled`)
    const decline = await page.read(`document.querySelector('[aria-label="Decline D"]')?.disabled`)
    const title = String(await page.read(`document.querySelector('[aria-label="Create spec C"]')?.title || ""`))
    assert.equal(create, true)
    assert.equal(decline, true)
    assert.match(title, /Read-only/)
  } finally {
    await page?.close()
    await web.close()
  }
})
