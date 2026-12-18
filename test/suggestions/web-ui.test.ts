import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { contextVersion } from "../../src/context.ts"
import { drainInbox } from "../../src/inbox.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { Board } from "../../src/store.ts"
import { runTool, TOOLS } from "../../src/tools.ts"
import { attachChromePage, findChrome, stylesReadySource, tmpProject, waitFor } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "web-suggestions")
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
  return { send, read, close: async () => { ws.close(); await page.close() } }
}

function readdirHas(boardDir: string): boolean {
  const inbox = join(boardDir, "inbox")
  return existsSync(inbox) && readdirSync(inbox).some((name) => name.endsWith(".json"))
}

function fileSuggestions(dir: string) {
  const boardDir = join(dir, ".board")
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  try {
    const who = { agent: "builder", session: "s-ui", model: "m" }
    const rule = TOOLS.find((item) => item.name === "board_rule_suggest")!
    const context = TOOLS.find((item) => item.name === "board_context_suggest")!
    const added = JSON.parse(runTool(rule, board, who, { kind: "add", text: "Docs snippets use fish", reason: "The repo shell is fish" }).text) as { ok?: boolean; id?: string }
    const focus = JSON.parse(runTool(context, board, who, { field: "focus", value: "Ship suggestion review", reason: "The open work is suggestion review" }).text) as { ok?: boolean; id?: string }
    assert.equal(added.ok, true, JSON.stringify(added))
    assert.ok(focus.id, JSON.stringify(focus))
    return { rule: added.id!, focus: focus.id! }
  } finally { board.close() }
}

test("suggestion rows approve, refuse, note and restore, and stay axe-clean", { skip: skip(findChrome(), process.env), timeout: 180_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const ids = fileSuggestions(project.dir)
  const boardDir = join(project.dir, ".board")
  const drain = async () => {
    const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try { await drainInbox(board, boardDir) } finally { board.close() }
  }
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  const url = `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`
  const text = async () => String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
  try {
    await page.send("Page.navigate", { url })
    const loaded = await waitFor(async () => (await text()).includes("Docs snippets use fish") && (await text()).includes("Ship suggestion review"), { timeout: 30_000, interval: 80 })
    assert.equal(loaded, true, await text())
    assert.match(await text(), /Suggested · not sent to agents/)
    assert.match(await text(), /Suggestions/)
    assert.match(await text(), /id on approve/)
    assert.match(await text(), /Why/)
    await page.read(axeSource)
    await page.read(stylesReadySource)
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.nodes.slice(0, 3).map((node) => node.target.join(" ") + " :: " + node.html).join(" | ")))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
    await page.read(`document.querySelector("[data-suggestion='${ids.rule}'] button").click(); true`)
    await waitFor(async () => readdirHas(boardDir), { timeout: 10_000, interval: 50 })
    await drain()
    const approved = await waitFor(async () => !(await page.read(`document.querySelector("[data-suggestion='${ids.rule}']")`)) && (await text()).includes("Docs snippets use fish"), { timeout: 20_000, interval: 100 })
    assert.equal(approved, true, await text())
    await page.read(`document.querySelector("[data-suggestion='${ids.focus}'] button[aria-expanded]").click(); true`)
    await page.read(`document.querySelector("#${ids.focus}-note").value = "Say review, not rewrite"; document.querySelector("#${ids.focus}-note").dispatchEvent(new Event("input", { bubbles: true })); true`)
    await page.read(`document.querySelector("[data-suggestion='${ids.focus}'] .sug-form button").click(); true`)
    await waitFor(async () => readdirHas(boardDir), { timeout: 10_000, interval: 50 })
    await drain()
    const revising = await waitFor(async () => (await text()).includes("Revising"), { timeout: 20_000, interval: 100 })
    assert.equal(revising, true, await text())
    await page.read(`(() => { const row = document.querySelector("[data-suggestion='${ids.focus}']"); return [...row.querySelectorAll("button")].find((button) => button.textContent === "Cancel revision").click() })()`)
    await waitFor(async () => readdirHas(boardDir), { timeout: 10_000, interval: 50 })
    await drain()
    await waitFor(async () => { const row = String(await page.read(`document.querySelector("[data-suggestion='${ids.focus}']")?.innerText || ""`) ?? ""); return row.includes("Refuse") && !row.includes("Revising") }, { timeout: 20_000, interval: 100 })
    await page.read(`(() => { const row = document.querySelector("[data-suggestion='${ids.focus}']"); [...row.querySelectorAll("button")].find((button) => button.textContent === "Refuse").click(); return true })()`)
    await page.read(`(() => { const input = document.querySelector("#${ids.focus}-why"); input.value = "Not now"; input.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    await page.read(`document.querySelector("#${ids.focus}-why").form.requestSubmit(); true`)
    await waitFor(async () => readdirHas(boardDir), { timeout: 10_000, interval: 50 })
    await drain()
    const refused = await waitFor(async () => (await text()).includes("1 refused"), { timeout: 20_000, interval: 100 })
    assert.equal(refused, true, await text())
    await page.read(`document.querySelector(".refused summary").click(); document.querySelector(".refused button").click(); true`)
    await waitFor(async () => readdirHas(boardDir), { timeout: 10_000, interval: 50 })
    await drain()
    const restored = await waitFor(async () => (await text()).includes("Ship suggestion review") && !(await text()).includes("1 refused"), { timeout: 20_000, interval: 100 })
    assert.equal(restored, true, await text())
    await page.read(`location.hash = "#/needs"; true`)
    const needs = await waitFor(async () => String(await page.read(`document.body.innerText`) ?? "").includes("Context & rules"), { timeout: 20_000, interval: 80 })
    assert.equal(needs, true)
    const label = String(await page.read(`document.querySelector("[data-needs]")?.textContent || ""`) ?? "")
    assert.match(label, /^Needs me: \d+ stuck now, \d+ approvals, \d+ rejected files?: \d+ cards, \d+ suggestions/)
    const badgeHidden = String(await page.read(`document.querySelector("[data-needs] .needs-badge")?.getAttribute("aria-hidden") || ""`) ?? "")
    assert.equal(badgeHidden === "true" || badgeHidden === "", true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("Approve all N approves every suggestion in a scan batch", { skip: skip(findChrome(), process.env), timeout: 180_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  try {
    const row = (id: string, ref: string, to: string) => board.note("suggestion.created", {
      id, target: "context", kind: "set", ref, from: "", to, reason: `Scan ${ref}`, role: "builder",
      source: "scan", batch: "scan-batch", baseVersion: 0,
    })
    row("S-0001", "pitch", "Pitch from the scan")
    row("S-0002", "focus", "Focus from the scan")
  } finally { board.close() }
  const drain = async () => {
    const open = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try { await drainInbox(open, boardDir) } finally { open.close() }
  }
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  let pumping = true
  const pump = (async () => {
    while (pumping) {
      await drain()
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
  })()
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context` })
    const ready = await waitFor(async () => String(await page.read(`document.body.innerText`) ?? "").includes("Approve all 2"), { timeout: 30_000, interval: 80 })
    assert.equal(ready, true, String(await page.read(`document.body.innerText`) ?? ""))
    await page.read(`(() => { const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "Approve all 2"); button.click(); return true })()`)
    const applied = await waitFor(async () => {
      const pitch = String(await page.read(`document.querySelector("#pitch")?.value || ""`) ?? "")
      const focus = String(await page.read(`document.querySelector("#focus")?.value || ""`) ?? "")
      const left = await page.read(`document.querySelector("[data-suggestion]")`)
      const stale = String(await page.read(`document.body.innerText`) ?? "").includes("Context changed")
      return pitch === "Pitch from the scan" && focus === "Focus from the scan" && !left && !stale
    }, { timeout: 30_000, interval: 100 })
    assert.equal(applied, true, String(await page.read(`document.body.innerText`) ?? ""))
    assert.equal(contextVersion(boardDir).version, 2)
  } finally {
    pumping = false
    await pump
    await page.close()
    await web.close()
  }
})
