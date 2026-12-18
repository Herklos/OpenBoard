import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { A, B, PASS, approveAll, doneTask, findChrome, readyTask, tmpProject, chromePageList } from "./helpers.ts"

const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-road-chrome-"))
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

function seed(board: Board) {
  const t = { board }
  const current = board.file({ kind: "release", title: "Now", fields: { date: "2026-12-20" } }, "releaser")
  const later = board.file({ kind: "release", title: "Later", fields: { date: "2027-02-01" } }, "releaser")
  const shipped = board.file({ kind: "release", title: "Shipped", fields: { date: "2026-06-01" } }, "releaser")
  const done = doneTask(t, "Done card")
  const ready = readyTask(t, "Ready card")
  const running = readyTask(t, "Running card")
  board.claim("builder", { session: "s-run", model: A.model, agent: "builder" }, running)
  const review = readyTask(t, "Review card")
  board.claim("builder", { session: "s-build-review", model: A.model, agent: "builder" }, review)
  board.submit("s-build-review", review, { evidence: PASS, summary: "ready for review" })
  const needs = readyTask(t, "Needs card")
  board.claim("builder", { session: "s-build-needs", model: A.model, agent: "builder" }, needs)
  board.submit("s-build-needs", needs, { evidence: PASS, summary: "hold" })
  board.claim("reviewer", B, needs)
  board.verify(B.session, needs, { verdict: "blocked", reason: "needs a product decision" })
  const draft = board.file({ kind: "epic", title: "Draft epic", fields: { acceptance: "listed" } }, "roadmapper")
  const elsewhere = readyTask(t, "Later card")
  const shippedTask = doneTask(t, "Shipped card")
  for (const id of [done, ready, running, review, needs]) board.link(id, { type: "part_of", target: current.id }, "owner")
  board.link(draft.id, { type: "targets", target: current.id }, "owner")
  board.link(elsewhere, { type: "part_of", target: later.id }, "owner")
  board.link(shippedTask, { type: "ships_in", target: shipped.id }, "owner")
  board.link(shippedTask, { type: "part_of", target: shipped.id }, "owner")
  approveAll({ board }, shipped.id, { session: "s-rel", model: "openai/gpt-6.2-sol", agent: "releaser" })
  return { current, later, shipped }
}

test("roadmap stage bar, to go, picker and show released", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const seeded = seed(board)
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    await page.send("Page.navigate", { url: web.url })
    const booted = Date.now() + 30_000
    while (Date.now() < booted) {
      if (await page.read(`document.querySelector("[data-screen-name]")?.textContent || ""`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await page.read(`location.hash = "#/board/roadmap"`)
    const until = Date.now() + 30_000
    let titles: string[] = []
    while (Date.now() < until) {
      titles = await page.read(`[...document.querySelectorAll("[data-release]")].map((node) => node.getAttribute("data-release-title"))`) as string[]
      if (titles?.includes("Now")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.deepEqual(titles.filter(Boolean).sort(), ["Later", "Now"])
    const toGo = await page.read(`document.querySelector("[data-release-title='Now'] [data-togo]")?.textContent`) as string
    assert.equal(toGo?.trim(), "5 to go")
    const legend = await page.read(`document.querySelector("[data-release-title='Now'] [data-stage-legend]")?.textContent`) as string
    assert.match(legend, /1 done/)
    assert.match(legend, /1 review/)
    assert.match(legend, /1 running/)
    assert.match(legend, /1 ready/)
    assert.match(legend, /1 needs you/)
    assert.match(legend, /1 draft/)
    const hiddenCount = await page.read(`document.querySelector("[data-released-count]")?.textContent`) as string
    assert.equal(hiddenCount?.trim(), "1")
    assert.equal(await page.read(`document.querySelector("[data-release-title='Shipped']")`), null)
    await page.read(`document.querySelector("[data-show-released]").click()`)
    const shown = await page.read(`[...document.querySelectorAll("[data-release-title]")].map((node) => node.getAttribute("data-release-title"))`) as string[]
    assert.ok(shown.includes("Shipped"))
    assert.match(String(await page.read(`location.hash`)), /released=1/)
    await page.read(`document.querySelector("[data-release-pick='${seeded.later.id}']").click()`)
    const filtered = await page.read(`[...document.querySelectorAll("[data-release] [data-release-title], [data-release-title]")].map((node) => node.getAttribute("data-release-title"))`) as string[]
    const rows = await page.read(`[...document.querySelectorAll("[data-release]")].map((node) => node.getAttribute("data-release-title"))`) as string[]
    assert.deepEqual(rows, ["Later"])
    assert.match(String(await page.read(`location.hash`)), new RegExp(`release=${seeded.later.id}`))
    await page.read(axeSource)
    for (const theme of ["dark", "light"] as const) {
      await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
      for (const width of [1440, 820, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await new Promise((resolve) => setTimeout(resolve, 40))
        const fit = await page.read(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`) as boolean
        assert.equal(fit, true, `${theme} ${width}`)
        if (width === 390) {
          const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
          assert.deepEqual(axe, [], `${theme} ${axe?.join("; ")}`)
        }
      }
    }
    assert.ok(filtered)
  } finally {
    await page?.close()
    await web.close()
  }
})
