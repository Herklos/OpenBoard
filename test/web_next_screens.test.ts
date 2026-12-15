import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

const WIDTHS = [1280, 820, 390] as const
const THEMES = ["dark", "light"] as const

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-next-home-"))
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
  const browser = await openChrome(chrome)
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
        assert.match(text, /\d+s|\dm/)
        assert.match(text, /left|no lease/)
        const probe = await browser.read(`(() => {
          const unnamed = [...document.querySelectorAll("button, a")].filter((el) => {
            const name = (el.getAttribute("aria-label") || el.textContent || "").trim()
            return !name
          }).map((el) => el.outerHTML.slice(0, 120))
          return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, unnamed, dot: Boolean(document.querySelector(".agent-dot")) }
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
