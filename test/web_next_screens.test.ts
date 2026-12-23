import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { appendActivity } from "../src/activity.ts"
import { loadConfig } from "../src/config.ts"
import { acquireLock } from "../src/lock.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { A, B, PASS, attachChromePage, tmpProject, waitFor, openChromeSession } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

const WIDTHS = [1280, 820, 390] as const
const THEMES = ["dark", "light"] as const

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

async function openChrome(browser: string, label: string) {
  const page = await attachChromePage(browser, "web-next-screens")
  void label
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  return { send, read, close: async () => { ws.close(); await page.close() } }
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
    bottom: Boolean(document.querySelector("[data-bottom]") && getComputedStyle(document.querySelector("[data-bottom]")).display !== "none") || [...document.querySelectorAll("[role='tab']")].some((el) => el.getBoundingClientRect().top > window.innerHeight - 140),
    columns: [...document.querySelectorAll("[data-board] [data-stage]")].map((el) => ((el.querySelector("h2") || el.querySelector("span"))?.textContent || "").replace(/\\s+/g, " ").trim()),
    pressed: [...document.querySelectorAll("[aria-pressed='true'],[aria-selected='true'],[aria-checked='true']")].map((el) => (el.textContent || "").trim()),
    names,
    drawer: Boolean(document.querySelector(".drawer")),
    rowTitles: [...document.querySelectorAll(".row-title")].map((el) => (el.textContent || "").trim()),
    current: document.querySelector(".row[aria-current='true'] .row-title")?.textContent?.trim() ?? "",
    feedIcons: document.querySelectorAll(".feed-row svg[aria-hidden='true']").length,
    problemLabel: [...document.querySelectorAll("[role='button'],button")].map((el) => (el.textContent || "").trim()).find((label) => label.startsWith("Problems")) ?? "",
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
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const snap = await (await fetch(`http://127.0.0.1:${web.port}/api/snapshot`, { headers: { Authorization: `Bearer ${web.token}` } })).json() as {
    views: { health: { tag: string; checks: { sentence: string }[] }; nextUp: { items: { reason: string }[] }; needs: { latestHandoff?: { text: string } } }
  }
  const agents = await (await fetch(`http://127.0.0.1:${web.port}/api/agents`, { headers: { Authorization: `Bearer ${web.token}` } })).json() as {
    agents: { role: string; state: string; why: string; card?: { id: string }; model?: string; provider?: string; session?: string }[]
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
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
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
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/home#t=${web.token}` })
    const expoAt = Date.now()
    while (Date.now() - expoAt < 30_000) {
      const home = await browser.read(`(() => {
        const head = [...document.querySelectorAll("h2")].find((el) => (el.textContent || "").trim() === "Running now")
        const row = [...(head?.closest("section")?.querySelectorAll("button") ?? [])].find((el) => (el.textContent || "").includes(${JSON.stringify(running.card!.id)}))
        return { path: location.pathname, text: document.querySelector("[data-home]")?.innerText || "", running: Boolean(row) }
      })()`) as { path: string; text: string; running: boolean }
      if (home.path === "/home" && home.text.includes(snap.views.health.tag) && home.text.includes(running.card!.id) && snap.views.nextUp.items.every((item) => home.text.includes(item.reason)) && home.running) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
        const expoText = String(await browser.read(`document.querySelector("[data-home]")?.innerText || ""`))
        assert.match(expoText, new RegExp(snap.views.health.tag), `expo home ${theme} ${width}`)
        for (const check of snap.views.health.checks) assert.ok(expoText.includes(check.sentence), `expo ${check.sentence}`)
        for (const item of snap.views.nextUp.items) assert.ok(expoText.includes(item.reason), `expo ${item.reason}`)
      }
    }
    assert.ok(running.session)
    assert.equal(await browser.read(`(() => { const head = [...document.querySelectorAll("h2")].find((el) => (el.textContent || "").trim() === "Running now"); const row = [...(head?.closest("section")?.querySelectorAll("button") ?? [])].find((el) => (el.textContent || "").includes(${JSON.stringify(running.card!.id)})); row?.click(); return Boolean(row) })()`), true)
    const sessionQuery = `session=${running.session}`
    assert.equal(await waitFor(async () => Boolean(await browser.read(`location.pathname === "/activity" && location.search.includes(${JSON.stringify(sessionQuery)}) && Boolean(document.querySelector("[data-testid='session-log']"))`)), { timeout: 30_000, interval: 50 }), true, "expo running agent opens its session log")
    const settled = (value: string) => value.replace(/Last tool call \d+ s ago/g, "Last tool call")
    let agentsText = ""
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=agents` })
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
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const browser = await openChrome(chrome, "ob-next-screens-")
  try {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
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
        assert.equal(probe.bottom, width <= 599)
        assert.equal(probe.names, 0)
        for (const label of ["Draft", "Ready", "Running", "Needs me", "Done"]) assert.ok(probe.text.includes(label), `${width} ${label}`)
        assert.match(probe.text, /Filter chips/)
        await browser.read(`[...document.querySelectorAll("[role='button']")].find((el) => (el.textContent || "").includes("Filter chips"))?.click(); true`)
        let drawerText = ""
        await waitFor(async () => {
          drawerText = String(await browser.read(`document.querySelector("[data-testid='card-detail']")?.innerText ?? ""`))
          return drawerText.includes("Filter chips") && /timeline/i.test(drawerText)
        }, { timeout: 60_000, interval: 40 })
        assert.match(drawerText, /Filter chips/)
        assert.match(drawerText, /timeline/i)
        assert.doesNotMatch(drawerText, /State open/)
        await browser.read(`document.querySelector("[aria-label='Close']")?.click(); true`)
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=activity&range=7d&filter=all` })
        const activityAt = Date.now()
        let activityReady = false
        while (Date.now() - activityAt < 10_000) {
          activityReady = Boolean(await browser.read(`document.body.innerText.includes("Activity") && document.body.innerText.includes("Sessions")`))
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
        assert.ok(Number(await browser.read(`document.querySelectorAll(".feed-row").length`)) > 0, "feed rows")
        assert.equal(Number(await browser.read(`document.querySelectorAll("[data-activity-chart] [data-hour]").length`)), 24)
        const chart = await browser.read(`(() => {
          const bars = [...document.querySelectorAll("[data-activity-chart] [data-hour]")]
          const heights = bars.map((el) => el.getBoundingClientRect().height)
          const minutes = bars.map((el) => Number(el.getAttribute("data-minutes") || 0))
          return { distinct: new Set(heights.map((h) => Math.round(h))).size, peaked: minutes.some((n) => n > 0), max: Math.max(...heights), min: Math.min(...heights) }
        })()`) as { distinct: number; peaked: boolean; max: number; min: number }
        assert.equal(chart.peaked, true, "chart has activity")
        assert.ok(chart.distinct > 1 || chart.max > chart.min + 1, "chart bars vary by activity")
        assert.equal(await browser.read(`[...document.body.querySelectorAll("*")].some((el) => getComputedStyle(el).position === "sticky")`), true)
        await browser.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); true`)
        const paint = theme === "dark" ? "rgb(13, 17, 23)" : "rgb(246, 247, 249)"
        assert.equal(await waitFor(async () => String(await browser.read(`getComputedStyle(document.body).backgroundColor`)) === paint, { timeout: 4_000, interval: 40 }), true, `${theme} surface`)
        assert.equal(await browser.read(`document.body.innerText.includes("Sessions") && document.body.innerText.includes("Cards advanced")`), true)
        const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
        await browser.read(axeSource)
        const axe = await browser.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `activity ${theme} ${width} ${axe?.join("; ")}`)
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=activity&range=7d&filter=problems` })
        const problemsAt = Date.now()
        let problemLabel = ""
        while (Date.now() - problemsAt < 15_000) {
          problemLabel = String(await browser.read(`[...document.querySelectorAll("[role='button'],button")].map((el) => (el.textContent || "").trim()).find((label) => label.startsWith("Problems")) || ""`))
          if (problemLabel.startsWith("Problems")) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        probe = await browser.read(PROBE) as typeof probe
        assert.equal(problemLabel, probe.problemLabel || problemLabel)
        assert.ok(problemLabel.startsWith("Problems"), problemLabel)
        assert.doesNotMatch(probe.problemLabel, /Problems 0/)
        assert.ok(probe.pressed.some((label) => /7/.test(label)), probe.pressed.join("|"))
        assert.equal(probe.overflow, false, `overflow activity ${width}`)
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=stats&since=30d` })
        const statsAt = Date.now()
        let statsText = ""
        while (Date.now() - statsAt < 15_000) {
          const snap = await browser.read(`(() => ({ text: document.body.innerText, pressed: [...document.querySelectorAll("[aria-pressed='true'],[aria-checked='true']")].map((el) => (el.textContent || "").trim()) }))()`) as { text?: string; pressed?: string[] }
          statsText = String(snap?.text ?? "")
          const pressed = snap?.pressed ?? []
          if (statsText.includes("Cards finished") && statsText.includes("30 days") && statsText.includes("n/a") && statsText.includes("Cycle time") && pressed.includes("30 days")) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        probe = await browser.read(PROBE) as typeof probe
        assert.match(statsText, /Cards finished/)
        assert.match(probe.text, /Cycle time/)
        assert.match(probe.text, /Tokens/)
        assert.match(probe.text, /Spend/)
        assert.match(probe.text, /n\/a/)
        assert.doesNotMatch(probe.text, /\$0\.00/)
        assert.ok(probe.pressed.includes("30 days"))
        assert.equal(probe.overflow, false, `overflow stats ${width}`)
        assert.equal(probe.bottom, width <= 599)
        for (const old of ["#domain=engineering&dscreen=tasks", "#domain=engineering&dscreen=specs", "#domain=engineering&dscreen=reviews"]) {
          await browser.read(`location.hash = ${JSON.stringify(old)}; true`)
          const landedAt = Date.now()
          let landed = false
          while (Date.now() - landedAt < 10_000) {
            landed = Boolean(await browser.read(`(location.pathname === "/board" || location.pathname === "/") && (${width >= 600} ? (document.body.textContent || "").includes("Filter chips") && (document.body.textContent || "").includes("Older review") : document.body.innerText.includes("Board"))`))
            if (landed) break
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          assert.ok(landed, `old hash ${old} at ${width}`)
        }
        probe = await browser.read(PROBE) as typeof probe
        assert.equal(probe.overflow, false, `overflow lists ${width}`)
      }
    }
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&domain=engineering&dscreen=board` })
    assert.equal(await waitFor(async () => Boolean(await browser.read(`document.querySelector(".bcard")`)), { timeout: 30_000, interval: 50 }), true)
    await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true })); true`)
    const focused = String(await browser.read(`document.querySelector(".bcard[aria-current='true'] .bcard-title")?.textContent?.trim() ?? ""`))
    assert.ok(focused.length > 0, "j focuses a board card")
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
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
    let shown = false
    await waitFor(async () => {
      shown = Boolean(await browser.read(`document.body.innerText.includes("Live chip")`))
      return shown
    }, { timeout: 60_000, interval: 50 })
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
  for (let i = 0; i < 60; i++) board.file({ kind: "task", title: `Filler ${i}` }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const browser = await openChrome(chrome, "ob-next-activity-")
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=activity&range=7d&filter=all` })
    const readyAt = Date.now()
    let ready = false
    while (Date.now() - readyAt < 15_000) {
      ready = Boolean(await browser.read(`document.body.innerText.includes("Load more")`))
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(ready, true)
    assert.equal(await browser.read(`document.body.innerText.includes("Older activity marker")`), false)
    const before = Number(await browser.read(`(document.body.innerText.match(/Filler/g) || []).length`))
    await browser.read(`document.querySelector("[data-testid='activity-more']")?.click(); true`)
    let loaded = 0
    await waitFor(async () => {
      loaded = Number(await browser.read(`(document.body.innerText.match(/Filler/g) || []).length`))
      if (loaded <= before) await browser.read(`document.querySelector("[data-testid='activity-more']")?.click(); true`)
      return loaded > before
    }, { timeout: 60_000, interval: 40 })
    assert.ok(loaded > before)
    assert.ok(loaded > 50)
    await browser.read(`const feed = document.querySelector(".window"); if (feed) { feed.scrollTop = feed.scrollHeight; feed.dispatchEvent(new Event("scroll")); } true`)
    let seen = false
    await waitFor(async () => {
      seen = Boolean(await browser.read(`document.body.innerText.includes("Older activity marker")`))
      if (!seen) await browser.read(`[...document.querySelectorAll("[role='button'],button")].find((el) => (el.textContent || "").trim() === "Load more")?.click(); true`)
      return seen
    }, { timeout: 60_000, interval: 40 })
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
  mkdirSync(join(project.dir, ".board", "log"), { recursive: true })
  const lock = acquireLock(join(project.dir, ".board", "log"))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const browser = await openChrome(chrome, "ob-next-reset-")
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    const readyAt = Date.now()
    let ready = false
    while (Date.now() - readyAt < 30_000) {
      ready = Boolean(await browser.read(`document.querySelector("[data-testid='app-shell']") && !document.querySelector("[data-testid='restart']")`))
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(ready, true)
    await browser.read(`(() => {
      window.__restartSeen = false
      window.__holdSnap = false
      window.__snapGate = []
      const orig = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const url = String(input instanceof Request ? input.url : input)
        if (window.__holdSnap && (url.includes("/api/board") || url.includes("/api/snapshot"))) {
          return new Promise((resolve, reject) => {
            const signal = init && init.signal
            const abort = () => reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }))
            if (signal) {
              if (signal.aborted) { abort(); return }
              signal.addEventListener("abort", abort, { once: true })
            }
            window.__snapGate.push(() => {
              if (signal) signal.removeEventListener("abort", abort)
              if (signal && signal.aborted) { abort(); return }
              orig(input, init).then(resolve, reject)
            })
          })
        }
        return orig(input, init)
      }
      const mark = () => { if (document.querySelector("[data-testid='restart']")) window.__restartSeen = true }
      new MutationObserver(mark).observe(document.body, { childList: true, subtree: true })
      mark()
      window.__holdSnap = true
      return true
    })()`)
    const configPath = join(project.dir, ".board/config.yaml")
    writeFileSync(configPath, readFileSync(configPath, "utf8").replace("lease_minutes: 40", "lease_minutes: 45"))
    let shown = false
    await waitFor(async () => {
      shown = Boolean(await browser.read(`window.__restartSeen === true`))
      return shown
    }, { timeout: 60_000, interval: 30 })
    assert.equal(shown, true)
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(await browser.read(`Boolean(document.querySelector("[data-testid='restart']")) && window.__snapGate.length > 0`), true)
    await browser.read(`(() => { window.__holdSnap = false; const queued = window.__snapGate.splice(0); queued.forEach((release) => release()); return true })()`)
    let gone = false
    await waitFor(async () => {
      gone = Boolean(await browser.read(`window.__restartSeen === true && !document.querySelector("[data-testid='restart']") && (document.body.innerText.includes("Home") || document.body.innerText.includes("Board") || document.body.innerText.includes("No cards"))`))
      return gone
    }, { timeout: 60_000, interval: 30 })
    assert.equal(gone, true)
  } finally {
    lock.release()
    await browser.close()
    await web.close()
  }
})
