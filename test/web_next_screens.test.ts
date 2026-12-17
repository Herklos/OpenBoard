import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { appendActivity } from "../src/activity.ts"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { A, B, PASS, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

const WIDTHS = [1280, 820, 390] as const
const THEMES = ["dark", "light"] as const

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

async function openChrome(browser: string, label: string) {
  const profile = mkdtempSync(join(tmpdir(), label))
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
  return { send, read, close: async () => { ws.close(); await close() } }
}

const PROBE = `(() => {
  const text = document.body.innerText
  const names = [...document.querySelectorAll("button, a")].filter((el) => {
    const iconic = Boolean(el.querySelector("svg")) && !(el.textContent || "").trim()
    return iconic && (!el.getAttribute("aria-label") || !el.getAttribute("title"))
  }).length
  return {
    text,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    rail: Boolean(document.querySelector("aside[data-rail], .sidebar, nav.rail")),
    bottom: Boolean(document.querySelector("[data-bottom]") && getComputedStyle(document.querySelector("[data-bottom]")).display !== "none"),
    columns: [...document.querySelectorAll("[data-board] [data-stage]")].map((el) => ((el.querySelector("h2") || el.querySelector("span"))?.textContent || "").replace(/\\s+/g, " ").trim()),
    pressed: [...document.querySelectorAll(".segmented button[aria-pressed='true']")].map((el) => (el.textContent || "").trim()),
    names,
    drawer: Boolean(document.querySelector(".drawer")),
    rowTitles: [...document.querySelectorAll(".row-title")].map((el) => (el.textContent || "").trim()),
    current: document.querySelector(".row[aria-current='true'] .row-title")?.textContent?.trim() ?? "",
    feedIcons: document.querySelectorAll(".feed-row svg[aria-hidden='true']").length,
    problemLabel: [...document.querySelectorAll(".segmented button")].map((el) => (el.textContent || "").trim()).find((label) => label.startsWith("Problems")) ?? "",
  }
})()`

test("home and agents at 1280, 820 and 390 in dark and light", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Spec for tags" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-4.1", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude", agent: "planner" }, spec.id)
  const task = board.file({ kind: "task", title: "Parse tags in views.ts", cites: [spec.id] }, "planner")
  board.submit("s-split", spec.id, { summary: "tasks" })
  board.file({ kind: "task", title: "Next queued card", cites: [spec.id] }, "planner")
  const parked = board.file({ kind: "spec_row", title: "Needs a decision" }, "planner")
  board.claim("planner", { session: "s-park", model: "anthropic/claude", agent: "planner" }, parked.id)
  board.submit("s-park", parked.id, { summary: "ready for a decision" })
  board.claim("reviewer", { session: "s-park-r", model: "openai/gpt-4.1", agent: "reviewer" }, parked.id)
  board.verify("s-park-r", parked.id, { verdict: "accept" })
  const who = { session: "ses-b", model: "openai/gpt-4.1", agent: "builder" }
  board.claim("builder", who, task.id)
  board.note("runner_started", { role: "builder", session: "ses-b", model: "openai/gpt-4.1", agent: "builder" })
  board.note("runner_tool", { role: "builder", session: "ses-b", tool: "bash" })
  board.note("handoff", { id: task.id, role: "builder", text: "Parser done for the plain case.", at: new Date().toISOString() })
  board.note("runner_stopped", { role: "reviewer", session: "old", outcome: "failed", reason: "step limit", cause: { kind: "limit", message: "step limit" } })
  board.note("runner_stopped", { role: "planner", session: "old-claim", outcome: "claim_none", reason: "claim_none" })
  board.note("domain_installed", { name: "engineering" })
  board.note("inbox_applied", { item: "in-1", action: "file", result: { id: "T-3" } })
  for (let i = 0; i < 3; i++) board.note("runner_tool", { role: "builder", session: "ses-b", tool: "bash" })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const snap = await (await fetch(`http://127.0.0.1:${web.port}/api/snapshot`, { headers: { Authorization: `Bearer ${web.token}` } })).json() as {
    views: { health: { tag: string; checks: { sentence: string }[] }; nextUp: { items: { reason: string }[] }; needs: { latestHandoff?: { text: string } } }
  }
  const agents = await (await fetch(`http://127.0.0.1:${web.port}/api/agents`, { headers: { Authorization: `Bearer ${web.token}` } })).json() as {
    agents: { role: string; state: string; why: string; card?: { id: string }; model?: string; provider?: string }[]
  }
  const running = agents.agents.find((agent) => agent.state === "running")
  const idle = agents.agents.find((agent) => agent.state !== "running")
  assert.ok(running?.card && running.model && running.provider && running.why)
  assert.ok(idle?.why)
  const browser = await openChrome(chrome, "ob-next-home-")
  try {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=home` })
        const readyAt = Date.now()
        let text = ""
        while (Date.now() - readyAt < 30_000) {
          text = String(await browser.read(`document.querySelector("[data-home]")?.innerText || ""`))
          if (text.includes(snap.views.health.tag) && text.includes(running.card!.id)) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.match(text, new RegExp(snap.views.health.tag))
        for (const check of snap.views.health.checks) assert.ok(text.includes(check.sentence), check.sentence)
        for (const item of snap.views.nextUp.items) assert.ok(text.includes(item.reason), item.reason)
        assert.match(text, /New/)
        assert.ok(text.includes(snap.views.needs.latestHandoff?.text ?? "handoff"))
        assert.ok(text.includes(running.card!.id))
        assert.ok(text.includes(running.model!))
        assert.ok(text.includes(running.provider!))
        assert.match(text, /\d+ s|\d+ min|\d+ h|\d+ day/)
        assert.match(text, /left|no lease/)
        assert.match(text, /Domain installed/)
        assert.match(text, /Filed T-3 from the inbox/)
        assert.match(text, /Session ended: nothing to claim/)
        assert.doesNotMatch(text, /runner_tool|domain_installed|inbox_applied|claim_none|server_started/)
        const probe = await browser.read(`(() => {
          const unnamed = [...document.querySelectorAll("button, a")].filter((el) => {
            const name = (el.getAttribute("aria-label") || el.textContent || "").trim()
            return !name
          }).map((el) => el.outerHTML.slice(0, 120))
          return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, unnamed, dot: Boolean(document.querySelector("[data-slot='agents'] button")) && !document.querySelector(".agent-dot") && !document.querySelector("[data-slot='theme']") }
        })()`) as { overflow: boolean; unnamed: string[]; dot: boolean }
        assert.equal(probe.overflow, false, `${theme} ${width}`)
        assert.deepEqual(probe.unnamed, [], `${theme} ${width}`)
        assert.equal(probe.dot, true, `${theme} ${width}`)
        if (width === 1280) {
          const layout = await browser.read(`(() => {
            const screen = document.querySelector("main.screen").getBoundingClientRect()
            const chips = [...document.querySelectorAll("[data-needs-you] .idchip, [data-next] .idchip")].map((el) => el.getBoundingClientRect().width)
            return { left: screen.left, right: document.documentElement.clientWidth - screen.right, chips }
          })()`) as { left: number; right: number; chips: number[] }
          assert.ok(Math.abs(layout.left - layout.right) <= 2, `${theme} centred ${layout.left} ${layout.right}`)
          assert.ok(layout.chips.length > 0, "id chips")
          for (const chip of layout.chips) assert.ok(chip < 80, `${theme} chip ${chip}`)
          const nextLine = await browser.read(`(() => {
            const row = document.querySelector("[data-next] li")
            const chip = row?.querySelector(".idchip")?.getBoundingClientRect()
            const title = row?.querySelector("b")?.getBoundingClientRect()
            const reason = row?.querySelector(".clamp")?.getBoundingClientRect()
            if (!chip || !title || !reason) return { same: false, below: false }
            return { same: Math.abs(chip.top - title.top) < 4, below: reason.top >= chip.bottom - 2 }
          })()`) as { same: boolean; below: boolean }
          assert.equal(nextLine.same, true, `${theme} next id and title`)
          assert.equal(nextLine.below, true, `${theme} next reason`)
        }
      }
    }
    await browser.read(`document.querySelector("[data-handoff]")?.click()`)
    const marked = await browser.read(`document.querySelector("[data-handoff-new]") ? "new" : "seen"`)
    assert.equal(marked, "seen")
    const settled = (value: string) => value.replace(/Last tool call \d+ s ago/g, "Last tool call")
    let agentsText = ""
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=agents` })
        const agentsAt = Date.now()
        agentsText = ""
        while (Date.now() - agentsAt < 10_000) {
          agentsText = String(await browser.read(`document.querySelector("[data-agents]")?.innerText || ""`))
          if (agentsText.includes(running.card!.id) && agentsText.includes(idle.why)) break
          await new Promise((resolve) => setTimeout(resolve, 40))
        }
        assert.ok(agentsText.includes(running.card!.id), `${theme} ${width}`)
        assert.ok(agentsText.includes(running.model!), `${theme} ${width}`)
        assert.ok(agentsText.includes(running.provider!), `${theme} ${width}`)
        assert.ok(settled(agentsText).includes(settled(running.why)), `${theme} ${width} ${running.why}`)
        assert.match(agentsText, /Ran/)
        assert.match(agentsText, /Agent used a tool ×/)
        assert.match(agentsText, /Session ended: nothing to claim/)
        assert.doesNotMatch(agentsText, /runner_tool|domain_installed|inbox_applied|claim_none/)
        assert.match(agentsText, /left|no lease/)
        assert.ok(agentsText.includes(idle.why), `${theme} ${width}`)
      }
    }
    assert.match(agentsText, /Open card timeline/)
    const agentsProbe = await browser.read(`(() => {
      const cards = [...document.querySelectorAll("[data-agent]")].map((card) => {
        const head = card.querySelector("header")
        const pill = head?.querySelector(".pill")?.textContent?.trim() ?? ""
        const bare = [...(head?.querySelectorAll("span, b") ?? [])].some((el) => el.childNodes.length === 1 && el.textContent?.trim() === "n/a")
        const lease = head?.querySelector(".lease")
        return { pill, bare, meter: Boolean(lease?.querySelector(".meter")), lease: lease?.textContent?.trim() ?? "" }
      })
      return cards
    })()`) as { pill: string; bare: boolean; meter: boolean; lease: string }[]
    const waiting = agentsProbe.find((card) => card.pill === "Waiting")
    assert.ok(waiting, "waiting agent card")
    assert.equal(waiting.bare, false)
    for (const card of agentsProbe) if (card.lease === "no lease") assert.equal(card.meter, false)
  } finally {
    await browser.close()
    await web.close()
  }
})

test("board, activity and stats hold at 1280, 820 and 390", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Filter work", fields: { acceptance: "filters" } }, "roadmapper")
  const spec = board.file({ kind: "spec_row", title: "Add shout" }, "planner")
  board.link(spec.id, { type: "part_of", target: epic.id }, "owner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  const older = board.file({ kind: "task", title: "Older review", cites: [spec.id] }, "planner")
  board.link(older.id, { type: "part_of", target: epic.id }, "owner")
  board.claim("builder", { ...A, session: "s-old", agent: "builder" }, older.id)
  board.submit("s-old", older.id, { evidence: PASS, summary: "older" })
  board.claim("reviewer", { ...B, session: "s-old-rev", agent: "reviewer" }, older.id)
  const newer = board.file({ kind: "task", title: "Newer review", cites: [spec.id] }, "planner")
  board.link(newer.id, { type: "part_of", target: epic.id }, "owner")
  board.claim("builder", { ...A, session: "s-new", agent: "builder" }, newer.id)
  board.submit("s-new", newer.id, { evidence: PASS, summary: "newer" })
  board.claim("reviewer", { ...B, session: "s-new-rev", agent: "reviewer" }, newer.id)
  board.file({ kind: "task", title: "Filter chips", body: "Chip summary line" }, "owner")
  board.note("runner_tool", { role: "builder", session: "s-new", tool: "Read" })
  board.close()
  const now = new Date()
  for (let i = 0; i < 12; i++) appendActivity(join(project.dir, ".board"), { session: "s-new", role: "builder", type: "tool", tool: i < 6 ? "Read" : "search", card: newer.id }, now)
  appendActivity(join(project.dir, ".board"), { session: "s-new", role: "builder", type: "end", outcome: "advanced", card: newer.id, cost: 0.42, duration_ms: 12 * 60_000 }, now)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome, "ob-next-screens-")
  try {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&domain=engineering&dscreen=board` })
        const readyAt = Date.now()
        let ready = false
        while (Date.now() - readyAt < 30_000) {
          ready = Boolean(await browser.read(`document.body.innerText.includes("Filter chips")`))
          if (ready) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.ok(ready, `board ${theme} ${width}`)
        await browser.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        let probe = await browser.read(PROBE) as { text: string; overflow: boolean; rail: boolean; bottom: boolean; columns: string[]; names: number }
        assert.equal(probe.overflow, false, `overflow board ${width}`)
        assert.equal(probe.rail, false)
        assert.equal(probe.bottom, width < 480)
        assert.equal(probe.names, 0)
        assert.ok(probe.columns.some((label) => label.startsWith("Draft")))
        assert.ok(probe.columns.some((label) => label.startsWith("Ready")))
        assert.ok(probe.columns.some((label) => label.startsWith("Running")))
        assert.ok(probe.columns.some((label) => label.startsWith("Needs you")))
        assert.ok(probe.columns.some((label) => label.startsWith("Done")))
        assert.ok(probe.columns.includes("Ready"))
        assert.match(probe.text, /Filter chips/)
        await browser.read(`[...document.querySelectorAll(".bcard")].find((el) => (el.textContent || "").includes("Filter chips"))?.click(); true`)
        const drawerAt = Date.now()
        let drawerText = ""
        while (Date.now() - drawerAt < 8_000) {
          drawerText = String(await browser.read(`document.querySelector(".drawer")?.innerText ?? ""`))
          if (drawerText.includes("Filter chips") && /timeline/i.test(drawerText)) break
          await new Promise((resolve) => setTimeout(resolve, 40))
        }
        assert.match(drawerText, /Filter chips/)
        assert.match(drawerText, /timeline/i)
        assert.doesNotMatch(drawerText, /State open/)
        assert.match(drawerText, /Step \d+ of \d+/)

        probe = await browser.read(PROBE) as typeof probe
        assert.equal(probe.drawer, true)
        await browser.read(`document.querySelector(".drawer .btn")?.click(); true`)
        await browser.read(`location.hash = "#screen=activity&range=7d&filter=all"; true`)
        const activityAt = Date.now()
        let activityReady = false
        while (Date.now() - activityAt < 10_000) {
          activityReady = Boolean(await browser.read(`document.querySelectorAll(".feed-row").length > 0`))
          if (activityReady) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.ok(activityReady, `activity ${width}`)
        probe = await browser.read(PROBE) as typeof probe
        assert.match(probe.text, /Activity/)
        assert.match(probe.text, /Sessions/)
        assert.match(probe.text, /Cards advanced/)
        assert.match(probe.text, /Waiting on you/)
        assert.doesNotMatch(probe.text, /Most active role/)
        assert.doesNotMatch(probe.text, /Problems 0/)
        assert.doesNotMatch(probe.text, /Agent used a tool/)
        const activityProbe = await browser.read(`(() => {
          const chart = document.querySelector("[data-activity-chart]")
          const hours = chart ? [...chart.querySelectorAll("[data-hour]")] : []
          const head = document.querySelector(".day-head")
          const toolRow = [...document.querySelectorAll(".feed-row")].some((el) => /^\\s*agent used a tool/i.test(el.textContent || ""))
          return {
            cards: document.querySelectorAll("[data-activity-summary]").length,
            hours: hours.length,
            stubs: hours.filter((el) => el.hasAttribute("data-stub")).length,
            sticky: head ? getComputedStyle(head).position : "",
            toolRow,
            alone: document.querySelector(".tool-fold"),
          }
        })()`) as { cards: number; hours: number; stubs: number; sticky: string; toolRow: boolean; alone: unknown }
        assert.equal(activityProbe.cards, 1)
        assert.ok(activityProbe.hours !== 1, "one stray hour bar")
        if (activityProbe.hours > 1) assert.ok(activityProbe.stubs > 0, "empty hours are stubs")
        assert.equal(activityProbe.sticky, "sticky")
        assert.equal(activityProbe.toolRow, false)
        assert.equal(activityProbe.alone, null)
        const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
        await browser.read(axeSource)
        const axe = await browser.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `activity ${theme} ${width} ${axe?.join("; ")}`)
        await browser.read(`location.hash = "#screen=activity&range=7d&filter=problems"; true`)
        await new Promise((resolve) => setTimeout(resolve, 80))
        probe = await browser.read(PROBE) as typeof probe
        assert.equal(probe.problemLabel, "Problems")
        assert.doesNotMatch(probe.problemLabel, /Problems 0/)
        assert.ok(probe.pressed.includes("7 d"))
        assert.equal(probe.overflow, false, `overflow activity ${width}`)
        await browser.read(`location.hash = "#screen=stats&since=30d"; true`)
        await new Promise((resolve) => setTimeout(resolve, 80))
        probe = await browser.read(PROBE) as typeof probe
        assert.match(probe.text, /Cards done/)
        assert.match(probe.text, /Median cycle/)
        assert.match(probe.text, /Tokens/)
        assert.match(probe.text, /Spend/)
        assert.match(probe.text, /n\/a/)
        assert.doesNotMatch(probe.text, /\$0\.00/)
        assert.ok(probe.pressed.includes("30 days"))
        assert.equal(probe.overflow, false, `overflow stats ${width}`)
        assert.equal(probe.bottom, width < 480)
        for (const old of ["#domain=engineering&dscreen=tasks", "#domain=engineering&dscreen=specs", "#domain=engineering&dscreen=reviews"]) {
          await browser.read(`location.hash = ${JSON.stringify(old)}; true`)
          const landedAt = Date.now()
          let landed = false
          while (Date.now() - landedAt < 10_000) {
            landed = Boolean(await browser.read(`document.body.innerText.includes("Filter chips") && location.hash.includes("/board")`))
            if (landed) break
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          assert.ok(landed, `old hash ${old} at ${width}`)
          const titles = await browser.read(`[...document.querySelectorAll(".bcard-title")].map((node) => (node.textContent || "").trim())`) as string[]
          assert.ok(titles.includes("Filter chips"), titles.join("|"))
          assert.ok(titles.includes("Older review"), titles.join("|"))
        }
        await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true })); true`)
        const focused = String(await browser.read(`document.querySelector(".bcard[aria-current='true'] .bcard-title")?.textContent?.trim() ?? ""`))
        assert.ok(focused.length > 0, "j focuses a board card")
        await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
        probe = await browser.read(PROBE) as typeof probe
        assert.equal(probe.overflow, false, `overflow lists ${width}`)
      }
    }
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&domain=engineering&dscreen=board` })
    const liveAt = Date.now()
    let liveReady = false
    while (Date.now() - liveAt < 10_000) {
      liveReady = Boolean(await browser.read(`document.body.innerText.includes("Filter chips")`))
      if (liveReady) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(liveReady, "board before live update")
    const live = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
    live.file({ kind: "task", title: "Live chip" }, "owner")
    live.close()
    const shownAt = Date.now()
    let shown = false
    while (Date.now() - shownAt < 8_000) {
      shown = Boolean(await browser.read(`document.body.innerText.includes("Live chip")`))
      if (shown) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(shown, "board refetches when the stream refreshes")
  } finally {
    await browser.close()
    await web.close()
  }
})

test("activity loads the next page when the feed returns a cursor", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  board.file({ kind: "task", title: "Older activity marker" }, "owner")
  for (let i = 0; i < 50; i++) board.file({ kind: "task", title: `Filler ${i}` }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome, "ob-next-activity-")
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=activity&range=7d&filter=all` })
    const readyAt = Date.now()
    let ready = false
    while (Date.now() - readyAt < 15_000) {
      ready = Boolean(await browser.read(`document.body.innerText.includes("Load more")`))
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(ready, true)
    assert.equal(await browser.read(`document.body.innerText.includes("Older activity marker")`), false)
    const before = Number(await browser.read(`document.querySelector("[data-activity-rows]")?.dataset.activityRows ?? "0"`))
    await browser.read(`[...document.querySelectorAll("button")].find((el) => el.textContent.trim() === "Load more")?.click(); true`)
    const moreAt = Date.now()
    let loaded = 0
    while (Date.now() - moreAt < 8_000) {
      loaded = Number(await browser.read(`document.querySelector("[data-activity-rows]")?.dataset.activityRows ?? "0"`))
      if (loaded > before) break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.ok(loaded > before)
    assert.ok(loaded > 50)
    await browser.read(`const feed = document.querySelector(".window"); if (feed) { feed.scrollTop = feed.scrollHeight; feed.dispatchEvent(new Event("scroll")); } true`)
    const seenAt = Date.now()
    let seen = false
    while (Date.now() - seenAt < 8_000) {
      seen = Boolean(await browser.read(`document.body.innerText.includes("Older activity marker")`))
      if (seen) break
      await browser.read(`const feed = document.querySelector(".window"); if (feed) { feed.scrollTop = feed.scrollHeight; feed.dispatchEvent(new Event("scroll")); } true`)
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(seen, true)
  } finally {
    await browser.close()
    await web.close()
  }
})

test("an SSE reset shows the server-restart strip until refresh finishes", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome, "ob-next-reset-")
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=home` })
    const readyAt = Date.now()
    let ready = false
    while (Date.now() - readyAt < 30_000) {
      ready = Boolean(await browser.read(`document.querySelector("[data-home]") && !document.querySelector("[data-restart]")`))
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(ready, true)
    await browser.read(`(() => {
      window.__restartSeen = false
      const mark = () => { if (document.querySelector("[data-restart]")) window.__restartSeen = true }
      new MutationObserver(mark).observe(document.body, { childList: true, subtree: true })
      mark()
    })()`)
    const configPath = join(project.dir, ".board/config.yaml")
    writeFileSync(configPath, readFileSync(configPath, "utf8").replace("lease_minutes: 40", "lease_minutes: 45"))
    const shownAt = Date.now()
    let shown = false
    while (Date.now() - shownAt < 8_000) {
      shown = Boolean(await browser.read(`window.__restartSeen === true`))
      if (shown) break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.equal(shown, true)
    const goneAt = Date.now()
    let gone = false
    while (Date.now() - goneAt < 8_000) {
      gone = Boolean(await browser.read(`window.__restartSeen === true && !document.querySelector("[data-restart]")`))
      if (gone) break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.equal(gone, true)
  } finally {
    await browser.close()
    await web.close()
  }
})
