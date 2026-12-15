import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { deposit } from "../src/inbox.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { A, approvedSpecAndTask, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
const WIDTHS = [1280, 820, 390] as const

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-needs-chrome-"))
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

test("needs me shows a single empty state", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome)
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=needs` })
    const readyAt = Date.now()
    let title = ""
    while (Date.now() - readyAt < 30_000) {
      title = String(await browser.read(`document.querySelector("[data-needs-title]")?.textContent ?? ""`) ?? "")
      if (title.includes("Needs me")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const probe = await browser.read(`(() => ({
      empty: document.querySelectorAll("[data-empty='needs']").length,
      stray: [...document.querySelectorAll("[data-needs-page] p")].filter((node) => (node.textContent || "").trim() === "Nothing needs you." && !node.closest("[data-empty]")).length,
    }))()`) as { empty: number; stray: number }
    assert.equal(probe.empty, 1)
    assert.equal(probe.stray, 0)
  } finally {
    await browser.close()
    await web.close()
  }
})

async function pressKey(browser: { send: (method: string, params?: object) => Promise<unknown> }, key: "Tab" | "Escape", shift = false) {
  const code = key === "Tab" ? "Tab" : "Escape"
  const windowsVirtualKeyCode = key === "Tab" ? 9 : 27
  const params = { key, code, windowsVirtualKeyCode, modifiers: shift ? 8 : 0 }
  await browser.send("Input.dispatchKeyEvent", { type: "keyDown", ...params })
  await browser.send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
}

test("dialogs trap focus, show a ring, and return focus on escape", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Focus this spec" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const browser = await openChrome(chrome)
  const focusProbe = `(() => {
    const dialog = document.querySelector("[role='dialog']")
    const active = document.activeElement
    const style = active instanceof HTMLElement ? getComputedStyle(active) : null
    const ring = Boolean(style && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2)
    return {
      open: Boolean(dialog),
      inside: Boolean(dialog && active && dialog.contains(active)),
      ring,
      key: active instanceof HTMLElement ? (active.getAttribute("aria-label") || active.id || active.tagName) : "",
    }
  })()`
  const cycle = async (opener: string) => {
    await browser.read(`document.querySelector(${JSON.stringify(opener)})?.focus(); document.querySelector(${JSON.stringify(opener)})?.click(); true`)
    const openedAt = Date.now()
    let before = { open: false, inside: false, key: "" }
    while (Date.now() - openedAt < 30_000) {
      before = await browser.read(focusProbe) as { open: boolean; inside: boolean; key: string }
      if (before.open && before.inside) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(before.open && before.inside, true, opener)
    await pressKey(browser, "Tab")
    const stepped = await browser.read(focusProbe) as { inside: boolean; ring: boolean; key: string }
    assert.equal(stepped.inside, true, opener)
    assert.equal(stepped.ring, true, opener)
    assert.notEqual(stepped.key, before.key, opener)
    const count = Number(await browser.read(`document.querySelectorAll("[role='dialog'] button, [role='dialog'] [href], [role='dialog'] input, [role='dialog'] select, [role='dialog'] textarea").length`))
    let guard = 0
    let back = stepped
    while (back.key !== before.key && guard < count + 2) {
      await pressKey(browser, "Tab")
      back = await browser.read(focusProbe) as { inside: boolean; ring: boolean; key: string }
      assert.equal(back.inside, true, opener)
      guard += 1
    }
    assert.equal(back.key, before.key, opener)
    await pressKey(browser, "Tab", true)
    const shifted = await browser.read(focusProbe) as { inside: boolean; key: string }
    assert.equal(shifted.inside, true, opener)
    assert.notEqual(shifted.key, before.key, opener)
    await pressKey(browser, "Escape")
    const returned = await browser.read(`document.activeElement === document.querySelector(${JSON.stringify(opener)}) && !document.querySelector("[role='dialog']")`)
    assert.equal(returned, true, opener)
  }
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=needs` })
    const readyAt = Date.now()
    let link = false
    while (Date.now() - readyAt < 30_000) {
      link = Boolean(await browser.read(`Boolean(document.querySelector("article.need"))`))
      if (link) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(link, true)
    await cycle("[data-slot='new'] button")
    await cycle("[data-slot='search'] button")
    await browser.read(`(() => { const row = document.querySelector("article.need"); row?.focus(); row?.click(); return true })()`)
    const drawerAt = Date.now()
    let drawer = ""
    while (Date.now() - drawerAt < 30_000) {
      drawer = String(await browser.read(`document.querySelector(".drawer-head .drawer-title")?.textContent ?? document.querySelector(".drawer-title")?.textContent ?? ""`) ?? "")
      if (drawer.includes("Focus this spec")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(drawer, "Focus this spec")
    const focusedAt = Date.now()
    let before = { inside: false, key: "" }
    while (Date.now() - focusedAt < 30_000) {
      before = await browser.read(focusProbe) as { inside: boolean; key: string }
      if (before.inside) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(before.inside, true, "drawer")
    await pressKey(browser, "Tab")
    const stepped = await browser.read(focusProbe) as { inside: boolean; ring: boolean; key: string }
    assert.equal(stepped.inside, true, "drawer")
    assert.equal(stepped.ring, true, "drawer")
    assert.notEqual(stepped.key, before.key, "drawer")
    await pressKey(browser, "Tab", true)
    const shifted = await browser.read(focusProbe) as { inside: boolean; key: string }
    assert.equal(shifted.inside, true, "drawer")
    await pressKey(browser, "Escape")
    const returned = await browser.read(`document.activeElement?.matches("article.need") && !document.querySelector("[role='dialog']")`)
    assert.equal(returned, true, "drawer")
  } finally {
    await browser.close()
    await web.close()
  }
})

test("needs me, search and composer fit 1280, 820 and 390", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome)
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of WIDTHS) {
        await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=needs` })
        const readyAt = Date.now()
        let title = ""
        while (Date.now() - readyAt < 30_000) {
          title = String(await browser.read(`document.querySelector("[data-needs-title]")?.textContent ?? ""`) ?? "")
          if (title.includes("Needs me")) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.match(title, /Needs me/, `${theme} ${width}`)
        await browser.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); true`)
        const probe = await browser.read(`(() => {
          const unnamed = [...document.querySelectorAll("button, a")].filter((el) => {
            const text = (el.textContent || "").replace(/\\s+/g, " ").trim()
            const iconic = Boolean(el.querySelector("svg")) && text.length === 0
            return iconic && (!el.getAttribute("aria-label") || !el.getAttribute("title"))
          }).length
          return {
            count: (document.querySelector("[data-needs-count]")?.textContent || "").trim(),
            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
            unnamed,
            bottom: getComputedStyle(document.querySelector("[data-bottom]")).display !== "none",
          }
        })()`) as { count: string; overflow: boolean; unnamed: number; bottom: boolean }
        assert.equal(probe.count, "0")
        assert.equal(probe.overflow, false, `overflow ${theme} ${width}`)
        assert.equal(probe.unnamed, 0, `names ${theme} ${width}`)
        assert.equal(probe.bottom, width < 480)
      }
    }
    await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true })); true`)
    const search = String(await browser.read(`document.querySelector("[data-search]")?.textContent ?? ""`) ?? "")
    assert.match(search, /Searching/)
    await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    assert.equal(await browser.read(`Boolean(document.querySelector("[data-search]"))`), false)
    await browser.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })); true`)
    const composer = String(await browser.read(`document.querySelector("[data-composer]")?.textContent ?? ""`) ?? "")
    assert.match(composer, /File/)
    assert.match(composer, /What and why/)
  } finally {
    await browser.close()
    await web.close()
  }
})

test("the card drawer loads the record title from the live server", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const { s } = approvedSpecAndTask({ board } as never)
  const card = board.file({ kind: "task", title: "Ledger drawer title", cites: [s.id] }, "planner")
  const first = board.claim("builder", A, card.id)
  assert.equal("record" in first, true)
  board.release(A.session, card.id)
  const second = board.claim("builder", { ...A, session: "s-other" }, card.id)
  assert.equal("record" in second, true)
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome)
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&record=${card.id}` })
    const readyAt = Date.now()
    let title = ""
    while (Date.now() - readyAt < 30_000) {
      title = String(await browser.read(`document.querySelector(".drawer-head .drawer-title")?.textContent ?? document.querySelector(".drawer-title")?.textContent ?? ""`) ?? "")
      if (title.includes("Ledger drawer title")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(title, "Ledger drawer title")
    const history = await browser.read(`(() => {
      const drawer = document.querySelector(".drawer")
      const toggles = [...(drawer?.querySelectorAll(".timeline-toggle") ?? [])]
      return {
        timeline: [...(drawer?.querySelectorAll("h3") ?? [])].some((node) => (node.textContent || "").trim() === "Timeline"),
        ol: drawer?.querySelectorAll("ol").length ?? 0,
        details: drawer?.querySelectorAll("details").length ?? 0,
        caret: (drawer?.innerText || "").includes("▸"),
        chevrons: toggles.map((node) => node.querySelectorAll(".chev svg").length),
        expanded: toggles.map((node) => node.getAttribute("aria-expanded")),
        summaries: [...(drawer?.querySelectorAll("summary, .timeline-toggle") ?? [])].map((node) => (node.textContent || "").replace(/\s+/g, " ").trim()),
        icons: [...(drawer?.querySelectorAll("svg") ?? [])].map((node) => node.getAttribute("aria-hidden") ?? ""),
      }
    })()`) as { timeline: boolean; ol: number; details: number; caret: boolean; chevrons: number[]; expanded: string[]; summaries: string[]; icons: string[] }
    assert.equal(history.timeline, true)
    assert.equal(history.ol, 0)
    assert.equal(history.details, 0)
    assert.equal(history.caret, false)
    assert.ok(history.chevrons.length >= 1 && history.chevrons.every((count) => count === 1), JSON.stringify(history.chevrons))
    assert.ok(history.expanded.every((value) => value === "true" || value === "false"))
    assert.ok(history.summaries.length >= 1, "session disclosure")
    assert.ok(history.summaries.every((text) => !text.includes("▸")), JSON.stringify(history.summaries))
    assert.ok(history.icons.length >= 1 && history.icons.every((value) => value === "true"), JSON.stringify(history.icons))
  } finally {
    await browser.close()
    await web.close()
  }
})

test("needs me count matches the shell badge and skips a queued action", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const { s, task } = approvedSpecAndTask({ board } as never)
  board.claim("builder", A, task.id)
  board.requestApproval(A.session, task.id, "First approval")
  const second = board.file({ kind: "task", title: "Second approval", cites: [s.id] }, "planner")
  board.claim("builder", { ...A, session: "s-second" }, second.id)
  board.requestApproval("s-second", second.id, "Second approval")
  board.close()
  deposit(join(project.dir, ".board"), "approve", { id: task.id })
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome)
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=needs` })
    const readyAt = Date.now()
    let listed = 0
    while (Date.now() - readyAt < 30_000) {
      listed = Number(await browser.read(`document.querySelectorAll("article.need").length`) ?? 0)
      if (listed >= 2) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const probe = await browser.read(`(() => ({
      count: (document.querySelector("[data-needs-count]")?.textContent || "").trim(),
      badge: (document.querySelector(".needs-badge")?.textContent || "").trim(),
      listed: document.querySelectorAll("article.need").length,
    }))()`) as { count: string; badge: string; listed: number }
    assert.ok(probe.listed >= 2, `listed ${probe.listed}`)
    assert.equal(probe.count, String(probe.listed - 1))
    assert.equal(probe.badge, probe.count)
  } finally {
    await browser.close()
    await web.close()
  }
})

test("needs me omits empty spec sections, shows a question reason once, and separates sections", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const { s } = approvedSpecAndTask({ board } as never)
  const spec = board.file({ kind: "spec_row", title: "Empty sections" }, "planner")
  board.claim("planner", { session: "s-empty", model: "anthropic/claude", agent: "planner" }, spec.id)
  board.submit("s-empty", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  for (let n = 0; n < 3; n++) board.file({ kind: "task", title: `Follow-up ${n}`, cites: [s.id] }, "planner")
  board.claim("builder", A, "T-4")
  board.requestApproval(A.session, "T-4", "The empty board needs a sentence.")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const browser = await openChrome(chrome)
  try {
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=needs` })
    const readyAt = Date.now()
    let specText = ""
    while (Date.now() - readyAt < 30_000) {
      specText = String(await browser.read(`document.body.innerText`) ?? "")
      if (specText.includes(spec.id) && specText.includes("T-4")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const probe = await browser.read(`(() => {
      const card = (id) => [...document.querySelectorAll("article.need")].find((el) => (el.textContent || "").includes(id))
      const specCard = card(${JSON.stringify(spec.id)})
      const question = card("T-4")
      const reason = "The empty board needs a sentence."
      const sections = [...document.querySelectorAll("[data-list] > section")]
      const prev = sections[0]?.querySelector("article.need")
      const nextHeading = sections[1]?.querySelector("h2")
      const gap = prev && nextHeading ? nextHeading.getBoundingClientRect().top - prev.getBoundingClientRect().bottom : -1
      return {
        headings: specCard ? [...specCard.querySelectorAll("h3")].map((node) => (node.textContent || "").trim()) : [],
        reasonCount: question ? (question.textContent || "").split(reason).length - 1 : 0,
        gap,
      }
    })()`) as { headings: string[]; reasonCount: number; gap: number }
    assert.equal(probe.headings.includes("Goal"), false)
    assert.equal(probe.headings.includes("Acceptance"), false)
    assert.equal(probe.reasonCount, 1)
    assert.ok(probe.gap >= 28, `section gap ${probe.gap}`)
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    const countGap = Number(await browser.read(`(() => {
      const title = document.querySelector("[data-needs-title]")
      const count = document.querySelector("[data-needs-count]")
      if (!title || !count) return 999
      return count.getBoundingClientRect().left - title.getBoundingClientRect().right
    })()`))
    assert.ok(countGap >= 0 && countGap < 24, `needs count gap ${countGap}`)
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=home` })
    const homeAt = Date.now()
    let homePills: string[] = []
    let homeLeft = -1
    while (Date.now() - homeAt < 30_000) {
      const home = await browser.read(`(() => {
        const row = [...document.querySelectorAll("[data-needs-you] li")].find((el) => (el.textContent || "").includes("T-4"))
        const screen = document.querySelector("main.screen")
        return {
          pills: row ? [...row.querySelectorAll(".pill")].map((el) => (el.textContent || "").trim()) : [],
          left: screen ? screen.getBoundingClientRect().left : -1,
        }
      })()`) as { pills: string[]; left: number } | undefined
      homePills = home?.pills ?? []
      homeLeft = home?.left ?? -1
      if (homePills.length) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.deepEqual(homePills, ["Waiting"])
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&domain=engineering&dscreen=board` })
    const boardAt = Date.now()
    let boardLeft = -1
    while (Date.now() - boardAt < 30_000) {
      const left = Number(await browser.read(`document.body.innerText.includes("T-4") ? document.querySelector("main.screen")?.getBoundingClientRect().left ?? -1 : -1`))
      if (left >= 0) { boardLeft = left; break }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(Math.abs(homeLeft - boardLeft) <= 1, `column left home ${homeLeft} board ${boardLeft}`)
  } finally {
    await browser.close()
    await web.close()
  }
})

test("clicking Open spec opens the cited spec drawer", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Open this spec" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const browser = await openChrome(chrome)
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/next#t=${web.token}&screen=needs` })
    const readyAt = Date.now()
    let link = false
    while (Date.now() - readyAt < 30_000) {
      link = Boolean(await browser.read(`Boolean([...document.querySelectorAll("a")].find((el) => (el.textContent || "").trim() === "Open spec"))`))
      if (link) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(link, true)
    assert.equal(await browser.read(`document.querySelector(".drawer-head .drawer-title")?.textContent ?? document.querySelector(".drawer-title")?.textContent ?? ""`), "")
    await browser.read(`[...document.querySelectorAll("a")].find((el) => (el.textContent || "").trim() === "Open spec")?.click(); true`)
    const openedAt = Date.now()
    let title = ""
    while (Date.now() - openedAt < 30_000) {
      title = String(await browser.read(`document.querySelector(".drawer-head .drawer-title")?.textContent ?? document.querySelector(".drawer-title")?.textContent ?? ""`) ?? "")
      if (title.includes("Open this spec")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(title, "Open this spec")
  } finally {
    await browser.close()
    await web.close()
  }
})
