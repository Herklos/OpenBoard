import assert from "node:assert/strict"
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { acquireLock } from "../../src/lock.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { Board } from "../../src/store.ts"
import { A, B, PASS, approvedSpecAndTask, attachChromePage, findChrome, stylesReadySource, tmpProject } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "rejected-card")
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try { await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) }) } catch (error) { await page.close(); throw error }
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
    const end = Date.now() + 30_000
    while (Date.now() < end) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await page.close() } }
}

test("the rejected card and header pill show details and act on the files", { skip: skip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const rejected = join(boardDir, "inbox", "rejected")
  mkdirSync(rejected, { recursive: true })
  const writeRejected = (id: string, action: string) => {
    writeFileSync(join(rejected, `20260601T120000000Z-${id}.json`), JSON.stringify({
      version: 1, id, created_at: "2026-06-01T12:00:00.000Z", by: { user: "u" }, via: "web",
      action, args: { id: "S-1", to: "M-4", type: "related_to" },
      error: { code: "duplicate_link", message: "The card changed.", next: "Open it again." },
    }) + "\n")
  }
  writeRejected("aaaaaaaaaaaaaaaa", "approve")
  writeRejected("bbbbbbbbbbbbbbbb", "requeue")
  const board = Board.open(project.log, loadConfig(boardDir))
  const seeded = approvedSpecAndTask({ board } as Parameters<typeof approvedSpecAndTask>[0])
  board.claim("builder", A, seeded.task.id)
  board.submit(A.session, seeded.task.id, { summary: "draft", evidence: PASS })
  board.claim("reviewer", B, seeded.task.id)
  board.verify(B.session, seeded.task.id, { verdict: "blocked", reason: "Needs a person" })
  const live = board.file({ kind: "spec_row", title: "Needs a decision" }, "planner")
  board.claim("planner", { session: "s-live", model: "anthropic/claude-opus-5-5", agent: "planner" }, live.id)
  board.submit("s-live", live.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit-2", model: "openai/gpt-6.2-sol", agent: "reviewer" }, live.id)
  board.verify("s-crit-2", live.id, { verdict: "accept" })
  board.close()
  mkdirSync(join(boardDir, "log"), { recursive: true })
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const lock = acquireLock(join(boardDir, "log"))
  const page = await openChrome(browser)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("[data-status]")`), true)
    const pillLabel = String(await page.read(`document.querySelector("[data-status]")?.getAttribute("aria-label") || ""`))
    assert.doesNotMatch(pillLabel, /rejected/)
    const before = await page.read(`(() => {
      const card = document.querySelector("[data-rejected-files]")
      const rows = [...document.querySelectorAll("[data-rejected-files] [data-row]")]
      const buttons = (row) => [...row.querySelectorAll(".rejected-actions button")].map((button) => ({ label: button.getAttribute("aria-label"), h: button.getBoundingClientRect().height, described: button.getAttribute("aria-describedby") }))
      return { onNeeds: location.hash.includes("/needs"), rows: rows.length, details: rows.map((row) => row.querySelector("details")?.open), buttons: rows.map(buttons) }
    })()`) as { onNeeds: boolean; rows: number; details: boolean[]; buttons: { label: string; h: number; described: string }[][] }
    assert.equal(before.onNeeds, false)
    await page.read(`location.hash = "#/needs"; true`)
    assert.equal(await page.until(`location.hash.includes("/needs") && document.querySelector("[data-rejected-files]") && document.querySelector("[aria-label='Filters']")`), true)
    const opened = await page.read(`(() => {
      const rows = [...document.querySelectorAll("[data-rejected-files] [data-row]")]
      const buttons = (row) => [...row.querySelectorAll(".rejected-actions button")].map((button) => ({ label: button.getAttribute("aria-label"), h: Math.round(button.getBoundingClientRect().height), described: Boolean(button.getAttribute("aria-describedby")) }))
      return { rows: rows.length, details: rows.map((row) => row.querySelector("details")?.open === true), buttons: rows.map(buttons) }
    })()`) as { rows: number; details: boolean[]; buttons: { label: string; h: number; described: boolean }[][] }
    assert.equal(opened.rows, 2)
    assert.deepEqual(opened.details, [false, false])
    const space = await page.read(`(() => {
      const box = (el) => el.getBoundingClientRect()
      const textBox = (el) => {
        const node = [...el.childNodes].find((child) => child.nodeType === 3 && (child.textContent || "").trim())
        const range = document.createRange()
        range.selectNodeContents(node)
        return range.getBoundingClientRect()
      }
      const page = document.querySelector("[data-needs-page]")
      const list = page?.querySelector("[data-list]")
      const card = document.querySelector("[data-rejected-files]")
      const cardBox = box(card)
      const rows = [...card.querySelectorAll("[data-row]")]
      const heading = textBox(card.querySelector("h2"))
      const last = textBox(rows.at(-1).querySelector("summary"))
      const prev = textBox(rows[0].querySelector("summary"))
      const nextRow = rows[1]
      const divider = box(nextRow).top
      const next = textBox(nextRow.querySelector(".rejected-what"))
      const before = card.previousElementSibling
      const after = card.nextElementSibling
      const style = getComputedStyle(card)
      return {
        afterList: Boolean(list && (list.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING)),
        last: page?.lastElementChild === card,
        above: before ? cardBox.top - box(before).bottom : parseFloat(style.marginTop),
        below: after ? box(after).top - cardBox.bottom : parseFloat(style.marginBottom),
        ends: Math.abs((cardBox.bottom - last.bottom) - (heading.top - cardBox.top)),
        split: Math.abs((divider - prev.bottom) - (next.top - divider)),
      }
    })()`) as { afterList: boolean; last: boolean; above: number; below: number; ends: number; split: number }
    assert.equal(space.afterList, true, JSON.stringify(space))
    assert.equal(space.last, true, JSON.stringify(space))
    assert.ok(space.above >= 12, JSON.stringify(space))
    assert.ok(space.below >= 24, JSON.stringify(space))
    assert.ok(space.ends <= 3, JSON.stringify(space))
    assert.ok(space.split <= 3, JSON.stringify(space))
    for (const row of opened.buttons) {
      assert.deepEqual(row.map((button) => button.label), ["Retry", "Open S-1", "Dismiss"])
      for (const button of row) {
        assert.ok(button.h >= 32, String(button.h))
        assert.equal(button.described, true)
      }
    }
    assert.equal(await page.until(`!document.querySelector("[data-rejected-files].is-revealed")`), true)
    await page.read(`(() => { const row = [...document.querySelectorAll("[data-rejected-files] [data-row]")].find((item) => item.innerText.includes("requeue")); row.querySelector("[aria-label='Dismiss']").click(); return true })()`)
    assert.equal(await page.until(`document.querySelectorAll("[data-rejected-files] [data-row]").length === 1`), true)
    await page.read(`document.querySelector("[data-status]").click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-agents-pop]")`), true)
    assert.equal(await page.read(`document.querySelector("[data-rejected-files] details")?.open === true`), false)
    await page.read(`document.querySelector("[data-status]").click(); true`)
    assert.equal(await page.until(`!document.querySelector("[data-agents-pop]")`), true)
    await page.read(`document.querySelector("[aria-label='Open S-1']").click(); true`)
    assert.equal(await page.until(`document.querySelector(".drawer") && (document.querySelector(".drawer")?.innerText || "").includes("S-1")`), true)
    await page.read(`document.querySelector(".drawer [aria-label='Close (Esc)']")?.click(); true`)
    await page.read(`document.querySelector("[data-rejected-files] [aria-label='Retry']").click(); true`)
    assert.equal(await page.until(`!document.querySelector("[data-rejected-files]")`), true)
    const waiting = readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json"))
    assert.equal(waiting.length, 1)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }] })
    writeRejected("cccccccccccccccc", "approve")
    await page.read(`location.reload(); true`)
    assert.equal(await page.until(`document.querySelector("[data-rejected-files]")`), true)
    await page.read(`document.querySelector("[data-status]").click(); true`)
    const narrow = await page.read(`(() => {
      const button = document.querySelector("[data-rejected-files] [aria-label='Retry']")
      return { overflow: document.documentElement.scrollWidth > window.innerWidth + 1, h: button ? Math.round(button.getBoundingClientRect().height) : 0 }
    })()`) as { overflow: boolean; h: number }
    assert.equal(narrow.overflow, false)
    assert.ok(narrow.h >= 44, String(narrow.h))
    await page.read(stylesReadySource)
    await page.read(axeSource)
    for (const theme of ["dark", "light"] as const) {
      await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
      const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
      assert.deepEqual(axe, [], theme)
    }
  } finally {
    lock?.release()
    await page.close()
    await web.close()
  }
})
