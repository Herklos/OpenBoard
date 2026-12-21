import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { A, B, PASS, approveAll, doneTask, findChrome, readyTask, tmpProject, chromePageList, openChromeSession, stopChrome } from "./helpers.ts"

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

test("roadmap stage bar, to go, picker and show released", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const seeded = seed(board)
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url.replace("/#t=", "/#/board/roadmap&t=")}` })
    const until = Date.now() + 30_000
    let text = ""
    while (Date.now() < until) {
      text = String(await page.read(`document.body.innerText`) ?? "")
      if (text.includes("Now") && text.includes("5 to go") && !text.includes("#t=")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.match(text, /Now/)
    assert.match(String(await page.read(`[...document.querySelectorAll("[data-release-card]")].map((node) => node.innerText).join("\\n")`)), /Later/)
    assert.doesNotMatch(text, /Shipped/)
    assert.match(text, /5 to go/)
    assert.match(text, /Done 1/)
    assert.match(text, /Review 1/)
    assert.match(text, /Running 1/)
    assert.match(text, /Ready 1/)
    assert.match(text, /Needs me 1/)
    assert.match(text, /Draft 1/)
    assert.match(text, /Show released \(1\)/)
    await page.read(`[...document.querySelectorAll("[role='switch']")].find((el) => (el.innerText || "").includes("Show released"))?.click()`)
    const shownAt = Date.now() + 8_000
    let shown = ""
    while (Date.now() < shownAt) {
      shown = String(await page.read(`document.body.innerText + " " + location.search`) ?? "")
      if (shown.includes("Shipped") && shown.includes("released=1")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(shown, /Shipped/)
    assert.match(shown, /released=1/)
    await page.read(`[...document.querySelectorAll("[role='radio']")].find((el) => (el.innerText || "").startsWith("Later"))?.click()`)
    const filteredAt = Date.now() + 8_000
    let filtered = ""
    while (Date.now() < filteredAt) {
      filtered = String(await page.read(`document.body.innerText + " " + location.search`) ?? "")
      if (filtered.includes(`release=${seeded.later.id}`) && /\bLater\b/.test(filtered) && !filtered.includes("Done card")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(filtered, new RegExp(`release=${seeded.later.id}`))
    assert.match(filtered, /\bLater\b/)
    assert.doesNotMatch(filtered, /Done card/)
    assert.doesNotMatch(filtered, /Needs card/)
    await page.read(axeSource)
    for (const theme of ["dark", "light"] as const) {
      await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); true`)
      const paint = theme === "dark" ? "rgb(13, 17, 23)" : "rgb(246, 247, 249)"
      const ink = theme === "dark" ? "rgb(230, 237, 243)" : "rgb(20, 24, 31)"
      const paintedAt = Date.now() + 3_000
      let painted = false
      while (Date.now() < paintedAt) {
        painted = Boolean(await page.read(`getComputedStyle(document.body).backgroundColor === ${JSON.stringify(paint)} && getComputedStyle(document.body).color === ${JSON.stringify(ink)}`))
        if (painted) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.equal(painted, true, `${theme} rendered`)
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
    await page.close()
    await web.close()
  }
})
