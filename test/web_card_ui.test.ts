import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { actionFrom } from "../src/actions.ts"
import { cardCost, cardFooter, cardReason, cardTap, oneTapPayload, progressLabel } from "../src/web/app/card-format.ts"
import { findChrome, readyTask, tmpProject, toGate, chromePageList } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

test("cost uses compact money, a partial mark, a budget and an em dash", () => {
  assert.equal(cardCost(null).text, "—")
  assert.equal(cardCost(null).name, "No cost yet")
  assert.equal(cardCost(null).show, false)
  assert.equal(cardCost({ usd: 0 }).show, false)
  assert.equal(cardCost({ usd: 1.86 }).text, "$1.86")
  assert.equal(cardCost({ usd: 1.86 }).show, true)
  assert.equal(cardCost({ usd: 12300 }).text, "$12.3k")
  assert.equal(cardCost({ usd: 0.42, partial: true }).text, "≥ $0.42")
  assert.equal(cardCost({ usd: 0 }).text === "$0.00", false)
  const epic = cardCost({ usd: 9.85, budgetUsd: 15 })
  assert.equal(epic.text, "$9.85 / $15")
  assert.equal(epic.warn, false)
  assert.equal(cardCost({ usd: 12, budgetUsd: 15 }).warn, true)
})

test("card reason drops a leading id and capitalises", () => {
  assert.equal(cardReason("T-3", "T-3 can't start: needs an approved spec"), "Can't start: needs an approved spec")
  assert.equal(cardReason("T-3", "T-3: needs an approved spec"), "Needs an approved spec")
  assert.equal(cardReason("T-3", "T-3 can't start: can't start: needs an approved spec"), "Can't start: needs an approved spec")
  assert.equal(cardReason("T-3", "Waiting for your answer."), "Waiting for your answer.")
  assert.equal(cardReason("T-3", "T-30 is a different card"), "T-30 is a different card")
})

test("progress labels name the step and n of m", () => {
  assert.equal(progressLabel({ mode: "steps", steps: ["done", "run"], current: 1, stepName: "Review" }), "Review · step 2 of 2")
  assert.equal(progressLabel({
    mode: "steps", steps: ["done", "run"], current: 1, stepName: "Review", loop: { n: 2, max: 3 }, subtasks: { done: 2, total: 3 },
  }), "Review · loop 2 of 3 · 2 of 3 subtasks")
  assert.equal(progressLabel({ mode: "children", done: 2, total: 5, checks: { done: 3, total: 4 } }), "2 of 5 tasks · 3 of 4 checks")
  assert.equal(progressLabel(undefined), "")
})

test("a draft child footer names the parent and a live line keeps the role", () => {
  assert.equal(cardFooter({ stage: "draft", ctx: { parent: { id: "E-6", title: "Filter", kind: "epic" } } }), "starts when you approve E-6")
  const since = new Date(Date.now() - 12 * 60 * 1000).toISOString()
  assert.match(cardFooter({ stage: "running", whoLine: { role: "builder", verb: "running", since, live: true } }), /^builder · running /)
})

test("one-tap verbs post the action and open stays a link", () => {
  assert.equal(cardTap({ verb: "open", label: "Review plan", oneTap: false }), "open")
  assert.equal(cardTap({ verb: "approve", label: "Approve", oneTap: true }), "act")
  assert.equal(cardTap({ verb: "choose", label: "Keep", oneTap: true }), "act")
  assert.equal(cardTap({ verb: "requeue", label: "Retry", oneTap: true }), "act")
  assert.equal(cardTap(undefined), "open")
})

test("one-tap attention bodies are accepted", () => {
  const seen = { phase: "held", step: "build", pendingHash: "abc" }
  const bodies = [
    oneTapPayload("T-1", { verb: "approve", label: "Approve", seen }),
    oneTapPayload("T-1", { verb: "reject", label: "Send back", seen }),
    oneTapPayload("T-1", { verb: "requeue", label: "Retry", seen }),
    oneTapPayload("T-1", { verb: "cancel", label: "Cancel", seen }),
    oneTapPayload("T-1", { verb: "choose", label: "Keep", option: "keep", hash: "abc" }),
  ]
  for (const body of bodies) {
    const parsed = actionFrom(body)
    assert.equal("error" in parsed, false, JSON.stringify(body))
  }
})

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-card-ui-"))
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    chrome.kill("SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 200))
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* profile */ }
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

const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

test("a Review plan button opens the drawer and posts nothing", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  cpSync(new URL("../templates/domains/projects/workflows", import.meta.url), join(project.dir, ".board/workflows"), { recursive: true })
  cpSync(new URL("../templates/domains/projects/domain.yaml", import.meta.url), join(project.dir, ".board/domains/projects.yaml"))
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Filter the ledger", domain: "projects", fields: { acceptance: "filters hold", budget: 12 } }, "owner")
  toGate({ board } as never, epic.id)
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    const inbox = join(project.dir, ".board/inbox")
    const queued = () => existsSync(inbox) ? readdirSync(inbox).filter((name) => name.endsWith(".json")) : []
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    let label = ""
    while (Date.now() < until) {
      label = String(await page.read(`(() => {
        const card = [...document.querySelectorAll(".bcard")].find((node) => (node.textContent || "").includes("Filter the ledger"))
        return card?.querySelector("[data-act]")?.textContent || ""
      })()`) ?? "")
      if (label === "Review plan") break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(label, "Review plan")
    await page.read(`(() => { [...document.querySelectorAll(".bcard")].find((node) => (node.textContent || "").includes("Filter the ledger"))?.querySelector("[data-act]")?.click(); return true })()`)
    const drawerUntil = Date.now() + 10_000
    let opened = false
    while (Date.now() < drawerUntil) {
      opened = Boolean(await page.read(`document.querySelector("[role='dialog']") && (document.querySelector("[role='dialog']")?.textContent || "").includes("Filter the ledger")`))
      if (opened) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(opened, true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.deepEqual(queued(), [])
  } finally {
    await page?.close()
    await web.close()
  }
})

test("board cards show attention only, one row, and compact density", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const shipped = readyTask({ board } as never, "Ship the ledger")
  board.note("runner_stopped", { role: "builder", session: "s-cost", outcome: "neutral", record: shipped, diag: { cost: 1.86, card: shipped } })
  board.file({ kind: "task", title: "Needs a spec" }, "owner")
  const summary = "Quoted bar (S-2): Builder evidence..."
  const asked = board.file({ kind: "task", title: "Which chip?", cites: [board.records().find((record) => record.kind === "spec_row")!.id] }, "owner")
  board.claim("builder", { session: "s-q", model: "openai/gpt-6.2-sol", agent: "builder" }, asked.id)
  board.requestApproval("s-q", asked.id, summary, { summary: "Which chip stays?", options: [{ id: "keep", label: "Keep", recommended: true }, { id: "drop", label: "Drop" }] })
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  let page: Awaited<ReturnType<typeof openChrome>> | undefined
  try {
    page = await openChrome(browser)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    let ready = false
    while (Date.now() < until) {
      const text = String(await page.read(`document.querySelector("[data-board]")?.innerText || ""`) ?? "")
      if (text.includes("Which chip?")) { ready = true; break }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(ready, true)
    const probe = await page.read(`(() => {
      const cards = [...document.querySelectorAll(".bcard")]
      const ask = cards.find((card) => (card.textContent || "").includes("Which chip?"))
      const nested = cards.filter((card) => card.querySelector("a button, a a, button a, button button")).length
      return {
        articles: cards.filter((card) => card.tagName === "ARTICLE").length,
        pills: document.querySelectorAll(".bcard .pill, .bcard .idchip, .bcard .step-pipe, .bcard .bcard-reason").length,
        quote: (document.querySelector("[data-board]")?.innerText || "").includes("Quoted bar"),
        attentions: ask ? ask.querySelectorAll("[data-attention]").length : -1,
        sentence: ask?.querySelector("[data-attention]")?.textContent || "",
        progress: [...document.querySelectorAll(".prog-label")].map((node) => node.textContent || ""),
        costName: document.querySelector(".bcard-cost")?.getAttribute("aria-label") || document.querySelector(".bcard-cost")?.textContent,
        titleFirst: ask?.firstElementChild?.classList.contains("bcard-title") ?? false,
        tagAfter: Boolean(ask?.firstElementChild?.nextElementSibling?.querySelector(".type-tile") && ask?.firstElementChild?.nextElementSibling?.querySelector(".bcard-id")),
        needsLabel: ask?.querySelector("[data-attention] .attn-label")?.textContent || "",
        actInside: Boolean(ask?.querySelector("[data-attention] [data-act]")),
        id: ask?.querySelector(".bcard-id")?.textContent || "",
        reason: [...(ask?.querySelectorAll("[data-attention] p") || [])].map((node) => node.textContent || "").find((text) => text && text !== "Needs you") || "",
        bareCost: Boolean([...cards].find((card) => (card.textContent || "").includes("Needs a spec"))?.querySelector(".bcard-cost")),
        paidInFoot: Boolean([...cards].find((card) => (card.textContent || "").includes("Ship the ledger"))?.querySelector(".bcard-foot .bcard-cost")),
        nested,
        ring: getComputedStyle(document.querySelector("a.st") || document.body).outlineStyle,
      }
    })()`) as {
      articles: number; pills: number; quote: boolean; attentions: number; sentence: string; progress: string[]
      costName: string; titleFirst: boolean; tagAfter: boolean; needsLabel: string; actInside: boolean; id: string; reason: string
      bareCost: boolean; paidInFoot: boolean; nested: number; ring: string
    }
    assert.ok(probe.articles > 0)
    assert.equal(probe.pills, 0)
    assert.equal(probe.quote, false)
    assert.equal(probe.attentions, 1)
    assert.match(probe.sentence, /Which chip stays\?/)
    assert.equal(probe.titleFirst, true)
    assert.equal(probe.tagAfter, true)
    assert.equal(probe.needsLabel, "Needs you")
    assert.equal(probe.actInside, true)
    assert.equal(probe.reason.startsWith(probe.id), false)
    assert.equal(probe.bareCost, false)
    assert.equal(probe.paidInFoot, true)
    const bare = await page.read(`(() => {
      const card = [...document.querySelectorAll(".bcard")].find((node) => (node.textContent || "").includes("Needs a spec"))
      return card?.querySelector("[data-act]")?.textContent || ""
    })()`)
    assert.equal(bare, "Add spec")
    await page.read(`(() => { [...document.querySelectorAll(".bcard")].find((node) => (node.textContent || "").includes("Needs a spec"))?.querySelector("[data-act]")?.click(); return true })()`)
    const specDrawer = Date.now() + 10_000
    let openedSpec = false
    while (Date.now() < specDrawer) {
      openedSpec = Boolean(await page.read(`document.querySelector("[role='dialog']") && (document.querySelector("[role='dialog']")?.textContent || "").includes("Needs a spec")`))
      if (openedSpec) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(openedSpec, true)
    await page.read(`document.querySelector("[role='dialog'] button")?.click(); true`)
    assert.ok(probe.progress.every((label) => /\d+ of \d+/.test(label)))
    assert.equal(probe.nested, 0)
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "j", code: "KeyJ", windowsVirtualKeyCode: 74 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "j", code: "KeyJ", windowsVirtualKeyCode: 74 })
    const ring = await page.read(`(() => {
      const card = document.querySelector(".bcard[aria-current='true']")
      return card ? getComputedStyle(card).outlineWidth : ""
    })()`)
    assert.equal(ring, "2px")
    await page.read(axeSource)
    const tones = await page.read(`(async () => {
      const read = () => {
        const panel = document.querySelector("[data-attention]")
        const card = panel?.closest(".bcard")
        const button = panel?.querySelector("[data-act]")
        const bg = (node) => node ? getComputedStyle(node).backgroundColor : ""
        return { panel: bg(panel), card: bg(card), button: bg(button) }
      }
      document.documentElement.dataset.theme = "dark"
      const dark = read()
      document.documentElement.dataset.theme = "light"
      const light = read()
      document.documentElement.dataset.theme = "dark"
      return { dark, light }
    })()`) as { dark: { panel: string; card: string; button: string }; light: { panel: string; card: string; button: string } }
    for (const theme of [tones.dark, tones.light]) {
      assert.notEqual(theme.panel, "rgba(0, 0, 0, 0)")
      assert.notEqual(theme.panel, "transparent")
      assert.notEqual(theme.panel, theme.card)
      assert.notEqual(theme.button, "rgba(0, 0, 0, 0)")
      assert.notEqual(theme.button, theme.card)
    }
    const axe = await page.read(`axe.run(document.querySelector("[data-board]"), { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.id === "nested-interactive" || item.id === "color-contrast").map((item) => item.id))`) as string[]
    assert.deepEqual(axe, [])
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const phone = await page.read(`(() => {
      const needs = document.querySelector("[data-col='needs_you']")?.getAttribute("aria-pressed")
      const card = document.querySelector(".bcol.is-on .bcard")
      const col = document.querySelector(".bcol.is-on")
      const width = card && col ? Math.round(card.getBoundingClientRect().width) : 0
      const colW = col ? Math.round(col.getBoundingClientRect().width) : 0
      const button = card?.querySelector("[data-act]")
      const buttonH = button ? Math.round(button.getBoundingClientRect().height) : 0
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth
      return { needs, width, colW, buttonH, overflow }
    })()`) as { needs: string; width: number; colW: number; buttonH: number; overflow: number }
    assert.equal(phone.needs, "true")
    assert.ok(phone.overflow <= 1, `overflow ${phone.overflow}`)
    assert.ok(phone.width > phone.colW - 32, `${phone.width} ${phone.colW}`)
    if (phone.buttonH) assert.ok(phone.buttonH >= 28)
    await page.read(`document.querySelector("[data-display]")?.click(); true`)
    const menuUntil = Date.now() + 5_000
    let menu = false
    while (Date.now() < menuUntil) {
      menu = Boolean(await page.read(`Boolean(document.querySelector("[data-density-menu]"))`))
      if (menu) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(menu, true)
    await page.read(`[...document.querySelectorAll("[data-density-menu] button")].find((button) => (button.textContent || "").includes("Compact"))?.click(); true`)
    const compact = await page.read(`document.querySelector("[data-board]")?.getAttribute("data-density")`)
    assert.equal(compact, "compact")
    const hidden = await page.read(`(() => {
      const card = document.querySelector(".bcard")
      const button = card?.querySelector("[data-act]")
      return button ? getComputedStyle(button).display : "none"
    })()`)
    assert.equal(hidden, "none")
  } finally {
    await page?.close()
    await web.close()
  }
})
