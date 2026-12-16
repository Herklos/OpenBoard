import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { addAgentNote } from "../src/context.ts"
import { Board } from "../src/store.ts"
import { A, B, PASS, findChrome, tmpProject } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

const { startWeb } = await import("../src/web/server.ts")
const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-accept-"))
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
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  return { send, read, close: async () => { ws.close(); await close() } }
}

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

test("findChrome checks the default macOS Chrome install", () => {
  if (existsSync(MAC_CHROME)) assert.equal(findChrome({}), MAC_CHROME)
})

const ORDER = ["new", "status", "agents", "theme", "search"]

test("the new app fits 1280, 820 and 390 in both themes", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 820, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
        const until = Date.now() + 20_000
        let ready = false
        while (Date.now() < until) {
          if (theme === "light") await page.read(`localStorage.setItem("openboard-scheme", "light"); document.documentElement.dataset.theme = "light"`)
          if (theme === "dark") await page.read(`localStorage.setItem("openboard-scheme", "dark"); document.documentElement.dataset.theme = "dark"`)
          const heading = String(await page.read(`document.querySelector("h1")?.textContent || ""`) ?? "")
          const got = String(await page.read(`document.documentElement.dataset.theme || ""`) ?? "")
          if (heading.includes("Home") && got === theme) { ready = true; break }
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        assert.equal(ready, true, `${theme} ${width}`)
        const probe = await page.read(`(() => {
          const slots = [...document.querySelectorAll("[data-cluster='right'] [data-slot]")].map((node) => node.getAttribute("data-slot"))
          const bottom = document.querySelector("[data-bottom]")
          const bottomShown = Boolean(bottom && getComputedStyle(bottom).display !== "none")
          const rail = document.querySelector("aside.rail, nav.rail, [data-sidebar], .sidebar")
          const unnamed = [...document.querySelectorAll("button")].filter((node) => !node.getAttribute("aria-label") && !node.textContent?.trim()).map((node) => node.className)
          const transition = getComputedStyle(document.querySelector(".shell") || document.body).transitionDuration
          return {
            slots,
            bottomShown,
            rail: Boolean(rail),
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            unnamed,
            transition,
          }
        })()`) as { slots: string[]; bottomShown: boolean; rail: boolean; overflow: boolean; unnamed: string[]; transition: string }
        assert.deepEqual(probe.slots, ORDER, `${theme} ${width}`)
        assert.equal(probe.bottomShown, width < 480, `${theme} ${width} bottom`)
        assert.equal(probe.rail, false)
        assert.equal(probe.overflow, false, `${theme} ${width} overflow`)
        assert.deepEqual(probe.unnamed, [])
        assert.equal(probe.transition, "0s")
      }
    }
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=states` })
    const until = Date.now() + 15_000
    let sheet = ""
    while (Date.now() < until) {
      sheet = String(await page.read(`document.querySelector("[data-states]")?.innerText || ""`) ?? "")
      if (sheet.includes("Nothing needs you") && sheet.includes("Commit failed")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    for (const line of ["Nothing needs you", "No cards yet", "No sessions yet", "Could not load the board", "Retry", "Offline", "Retry now", "Server restarted", "This link has expired", "Stopped: usage limit", "Resume until 00:00", "rejected", "Approve queued", "Stalled", "Running", "Idle", "Runner paused", "No board server", "openboard up", "Committing", "Committed", "Commit failed"]) {
      assert.match(sheet, new RegExp(line), line)
    }
    await page.read(axeSource)
    const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
    assert.deepEqual(axe, [])
  } finally {
    await page.close()
    await web.close()
  }
})

test("search names the listbox and shows notes and handoffs", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "engineering"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const board = Board.open(project.log, loadConfig(boardDir))
  const spec = board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = board.file({ kind: "task", title: "Evidence table", cites: [spec.id] }, "planner")
  board.submit("s-split", spec.id, { summary: "tasks" })
  board.claim("builder", A, task.id)
  board.hold(A.session, task.id, "queued after the zeta build")
  board.close()
  addAgentNote(boardDir, "planner", "How the build works", "see <b>zeta</b> before tests")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  const openSearch = async (theme: "dark" | "light", width: number) => {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    const until = Date.now() + 20_000
    let ready = false
    while (Date.now() < until) {
      await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
      const heading = String(await page.read(`document.querySelector("h1")?.textContent || ""`) ?? "")
      if (heading.includes("Home") && String(await page.read(`document.documentElement.dataset.theme || ""`)) === theme) { ready = true; break }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(ready, true, `${theme} ${width}`)
    await page.read(`document.querySelector("[data-slot='search'] button")?.click()`)
    const shown = Date.now() + 10_000
    while (Date.now() < shown) {
      if (await page.read(`Boolean(document.querySelector("[data-search]"))`)) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(await page.read(`Boolean(document.querySelector("[data-search]"))`), true)
  }
  try {
    await openSearch("dark", 1280)
    const named = await page.read(`document.querySelector("[data-search] [role='listbox']")?.getAttribute("aria-label") || ""`)
    assert.equal(named, "Search results")
    const typeQuery = async (value: string) => {
      await page.read(`(() => { const input = document.querySelector("[data-search] input"); input.focus(); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new InputEvent("input", { bubbles: true })); })()`)
    }
    await typeQuery("zeta")
    const until = Date.now() + 10_000
    let body = ""
    while (Date.now() < until) {
      body = String(await page.read(`document.querySelector("[data-search]")?.innerText || ""`) ?? "")
      if (body.includes("How the build works") && body.includes("Handoff on")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.match(body, /How the build works/)
    assert.match(body, /Note · planner ·/)
    assert.match(body, /Handoff on/)
    assert.match(body, /Handoff · builder ·/)
    assert.equal(await page.read(`[...document.querySelectorAll("[data-search] [role='tab']")].some((node) => node.textContent.startsWith("Cards"))`), false)
    const selectedTab = () => page.read(`document.querySelector("[data-search] [role='tab'][aria-selected='true']")?.textContent || ""`)
    const before = String(await selectedTab() ?? "")
    const pressTab = async (shift = false) => {
      await page.read(`document.querySelector("[data-search] input").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: ${shift}, bubbles: true }))`)
    }
    await pressTab()
    let after = before
    const moved = Date.now() + 2_000
    while (Date.now() < moved) {
      after = String(await selectedTab() ?? "")
      if (after !== before) break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.notEqual(after, before)
    await pressTab(true)
    let back = after
    const returned = Date.now() + 2_000
    while (Date.now() < returned) {
      back = String(await selectedTab() ?? "")
      if (back === before) break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.equal(back, before)
    await typeQuery("<b>zeta</b>")
    const marked = Date.now() + 5_000
    let mark = { text: "", html: "" }
    while (Date.now() < marked) {
      mark = await page.read(`(() => { const node = document.querySelector("[data-search] mark"); return { text: node?.textContent || "", html: node?.innerHTML || "" } })()`) as { text: string; html: string }
      if (mark.text === "<b>zeta</b>") break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(mark.text, "<b>zeta</b>")
    assert.match(mark.html, /&lt;b&gt;/)
    await page.read(`document.querySelector("[data-search] input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`)
    assert.equal(await page.read(`document.querySelector("[data-search] input")?.value || ""`), "")
    assert.equal(await page.read(`Boolean(document.querySelector("[data-search]"))`), true)
    await page.read(`document.querySelector("[data-search] input").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`)
    const closed = Date.now() + 5_000
    while (Date.now() < closed && await page.read(`Boolean(document.querySelector("[data-search]"))`)) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(await page.read(`Boolean(document.querySelector("[data-search]"))`), false)
    const contrastOf = `(() => {
      const lum = (rgb) => {
        const parts = rgb.match(/\\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0]
        const channel = (value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
        return 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
      }
      const failures = []
      const seen = { mark: false, tab: false, meta: false }
      const nodes = [...document.querySelectorAll("[data-search] *")].filter((node) => [...node.childNodes].some((child) => child.nodeType === 3 && (child.textContent || "").trim()))
      for (const node of nodes) {
        if (node.closest("mark")) seen.mark = true
        if (node.closest("[role='tab']")) seen.tab = true
        if (node.classList.contains("search-meta") || node.closest(".search-meta")) seen.meta = true
        const style = getComputedStyle(node)
        const fg = lum(style.color)
        let bgNode = node
        let bg = getComputedStyle(bgNode).backgroundColor
        while (bgNode && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) { bgNode = bgNode.parentElement; bg = bgNode ? getComputedStyle(bgNode).backgroundColor : bg }
        const ratio = (Math.max(fg, lum(bg)) + 0.05) / (Math.min(fg, lum(bg)) + 0.05)
        if (ratio < 4.5) failures.push((node.textContent || "").trim().slice(0, 40) + " " + ratio.toFixed(2))
      }
      if (!seen.mark) failures.push("missing mark")
      if (!seen.tab) failures.push("missing tab")
      if (!seen.meta) failures.push("missing meta")
      return failures
    })()`
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await openSearch(theme, width)
        await typeQuery("zeta")
        const painted = Date.now() + 10_000
        while (Date.now() < painted) {
          const ready = await page.read(`Boolean(document.querySelector("[data-search] mark") && document.querySelector("[data-search] .search-meta") && document.querySelector("[data-search] [role='tab']"))`)
          if (ready) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        const box = await page.read(`(() => { const node = document.querySelector(".dialog"); const bar = document.querySelector(".shell"); const rect = node.getBoundingClientRect(); const hit = document.elementFromPoint(rect.left + 24, rect.top + 24); return { top: rect.top, width: rect.width, sheet: rect.top < 2, above: Boolean(hit && node.contains(hit) && !bar.contains(hit)) } })()`) as { top: number; width: number; sheet: boolean; above: boolean }
        if (width === 1280) assert.ok(Math.abs(box.top - 80) < 2, `${theme} top ${box.top}`)
        if (width === 390) assert.equal(box.sheet, true, theme)
        assert.equal(box.above, true, `${theme} ${width}`)
        const contrast = await page.read(contrastOf) as string[]
        assert.deepEqual(contrast, [], `${theme} ${width} ${contrast?.join("; ")}`)
        await page.read(axeSource)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("phone search is a sheet with a Close button above the field", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  const probe = `(() => {
    const dialog = document.querySelector("[data-search]")?.closest("[role='dialog']")
    const title = dialog?.querySelector("h2")
    const close = dialog?.querySelector("button[aria-label='Close']")
    const input = dialog?.querySelector("input")
    const tabs = [...(dialog?.querySelectorAll("[role='tab']") ?? [])]
    const shown = (node) => {
      if (!node) return false
      const style = getComputedStyle(node)
      const rect = node.getBoundingClientRect()
      const clipped = style.clip !== "auto" && style.clip !== "none" && !style.clip.startsWith("rect(auto")
      return style.display !== "none" && style.visibility !== "hidden" && rect.width >= 8 && rect.height >= 8 && !clipped
    }
    const tops = tabs.map((tab) => Math.round(tab.getBoundingClientRect().top))
    return {
      title: shown(title) && (title.textContent || "").trim() === "Search",
      close: close && shown(close) ? { w: Math.round(close.getBoundingClientRect().width), h: Math.round(close.getBoundingClientRect().height), above: close.getBoundingClientRect().bottom <= input.getBoundingClientRect().top + 1 } : null,
      row: tops.length > 1 && tops.every((top) => top === tops[0]),
      dialogWidth: dialog ? Math.round(dialog.getBoundingClientRect().width) : 0,
    }
  })()`
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    const until = Date.now() + 20_000
    let ready = false
    while (Date.now() < until) {
      if (String(await page.read(`document.querySelector("h1")?.textContent || ""`) ?? "").includes("Home")) { ready = true; break }
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.equal(ready, true)
    await page.read(`document.querySelector("[data-slot='search'] button")?.click()`)
    const shown = Date.now() + 10_000
    while (Date.now() < shown && !await page.read(`Boolean(document.querySelector("[data-search]"))`)) await new Promise((resolve) => setTimeout(resolve, 50))
    const desktop = await page.read(probe) as { title: boolean; close: { w: number; h: number; above: boolean } | null; row: boolean; dialogWidth: number }
    assert.equal(desktop.title, false)
    assert.equal(desktop.close, null)
    assert.ok(Math.abs(desktop.dialogWidth - 600) <= 2, String(desktop.dialogWidth))
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const phone = await page.read(probe) as { title: boolean; close: { w: number; h: number; above: boolean } | null; row: boolean; dialogWidth: number }
    assert.equal(phone.title, true)
    assert.ok(phone.close)
    assert.equal(phone.close?.w, 44)
    assert.equal(phone.close?.h, 44)
    assert.equal(phone.close?.above, true)
    assert.equal(phone.row, true)
    assert.equal(phone.dialogWidth, 390)
    await page.read(`document.querySelector("[data-search]")?.closest("[role='dialog']")?.querySelector("button[aria-label='Close']")?.click()`)
    const closed = Date.now() + 5_000
    while (Date.now() < closed && await page.read(`Boolean(document.querySelector("[data-search]"))`)) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(await page.read(`Boolean(document.querySelector("[data-search]"))`), false)
    await page.read(axeSource)
    for (const theme of ["dark", "light"] as const) {
      await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; document.querySelector("[data-slot='search'] button")?.click(); true`)
      const open = Date.now() + 5_000
      while (Date.now() < open && !await page.read(`Boolean(document.querySelector("[data-search]"))`)) await new Promise((resolve) => setTimeout(resolve, 40))
      const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
      assert.deepEqual(axe, [], theme)
      await page.read(`document.querySelector("button[aria-label='Close']")?.click()`)
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("card drawer shows gates, sent back, journey and questions", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const root = join(project.dir, ".board")
  const board = Board.open(join(root, "log/events.ndjson"), loadConfig(root))
  const spec = board.file({ kind: "spec_row", title: "Limit the action route" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = board.file({
    kind: "task", title: "Rate-limit POST /api/action", cites: [spec.id],
    fields: { acceptance: [
      { id: "a", text: "Calls over the limit get 429", gate: "test", check: "api-limit.test.ts" },
      { id: "b", text: "The limit is set in config", gate: "review" },
    ] },
  }, "planner")
  board.submit("s-split", spec.id, { summary: "tasks" })
  board.claim("builder", A, task.id)
  board.block(A.session, task.id, "question", "Should the limit count per session?")
  board.unblock(A.session, task.id, "Per session.")
  board.submit(A.session, task.id, { evidence: PASS })
  board.claim("reviewer", B, task.id)
  board.verify(B.session, task.id, { verdict: "reject", reason: "The 11th call returns 429", rule: "OB4" })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  const contrastOf = `(() => {
    const lum = (rgb) => {
      const parts = rgb.match(/\\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0]
      const channel = (value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
      return 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
    }
    const failures = []
    const drawer = document.querySelector(".drawer")
    if (!drawer) return ["missing drawer"]
    if (drawer.scrollWidth > drawer.clientWidth + 1) failures.push("drawer overflow")
    for (const node of [...drawer.querySelectorAll("*")]) {
      if (node.getBoundingClientRect().width > drawer.clientWidth + 1) failures.push("wide " + (node.textContent || "").trim().slice(0, 40))
    }
    const nodes = [...drawer.querySelectorAll("h2, h3, p, li, span, b")].filter((node) => [...node.childNodes].some((child) => child.nodeType === 3 && (child.textContent || "").trim()))
    for (const node of nodes) {
      const style = getComputedStyle(node)
      if (parseFloat(style.fontSize) > 18) continue
      const fg = lum(style.color)
      let bgNode = node
      let bg = getComputedStyle(bgNode).backgroundColor
      while (bgNode && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) { bgNode = bgNode.parentElement; bg = bgNode ? getComputedStyle(bgNode).backgroundColor : bg }
      const ratio = (Math.max(fg, lum(bg)) + 0.05) / (Math.min(fg, lum(bg)) + 0.05)
      if (ratio < 4.5) failures.push((node.textContent || "").trim().slice(0, 40) + " " + ratio.toFixed(2))
    }
    return failures
  })()`
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 820, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/board&t=${web.token}&card=${task.id}` })
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        const until = Date.now() + 20_000
        let text = ""
        while (Date.now() < until) {
          text = String(await page.read(`document.querySelector(".drawer")?.innerText ?? ""`))
          if (text.includes("Frozen at claim") && text.includes("Sent back once") && text.includes("OB4") && text.includes("gate test")) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.match(text, /Frozen at claim/, `${theme} ${width} ${text.slice(0, 400)}`)
        assert.match(text, /Sent back once/)
        assert.match(text, /OB4/)
        assert.match(text, /The 11th call returns 429/)
        assert.match(text, /gate test/)
        assert.match(text, /api-limit\.test\.ts/)
        assert.match(text, /gate review/)
        assert.match(text, /journey/i)
        assert.match(text, /questions/i)
        assert.match(text, /answered/)
        assert.match(text, /Should the limit count per session\?/)
        assert.match(text, /Per session\./)
        const contrast = await page.read(contrastOf) as string[]
        assert.deepEqual(contrast, [], `${theme} ${width} ${contrast?.join("; ")}`)
        if (width === 390) {
          await page.read(axeSource)
          const axe = await page.read(`axe.run(document.querySelector(".drawer"), { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
          assert.deepEqual(axe, [], `${theme} ${axe?.join("; ")}`)
        }
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})
