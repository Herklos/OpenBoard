import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { addAgentNote } from "../src/context.ts"
import { Board } from "../src/store.ts"
import { A, B, PASS, attachChromePage, findChrome, stylesReadySource, themeReadySource, tmpProject, waitFor, waitForMounted, openChromeSession } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

const { startWeb } = await import("../src/web/server.ts")
const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "web-spacing")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close, [["Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }]])
  return { send, read, close: async () => { ws.close(); await page.close() } }
}

const ORDER = ["search", "new", "agents", "settings"]

test("the new app fits 1280 and 390 in both themes", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    for (const [theme, width] of [["dark", 1280], ["light", 390]] as const) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
      await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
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
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=states` })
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
    await page.read(stylesReadySource)
    await page.read(axeSource)
    const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
    assert.deepEqual(axe, [])
  } finally {
    await page.close()
    await web.close()
  }
})

test("search names the listbox and shows notes and handoffs", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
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
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  let nav = 0
  const openSearch = async (theme: "dark" | "light", width: number) => {
    nav += 1
    const search = `?nav=${nav}`
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/${search}#t=${web.token}&screen=home` })
    const home = `(() => { localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; const heading = document.querySelector("h1")?.textContent || ""; return (heading.includes("Board") || heading.includes("Home")) && document.documentElement.dataset.theme === ${JSON.stringify(theme)} && document.querySelector("main")?.getAttribute("data-dim") !== "true" })()`
    const homeOk = await waitForMounted(page, home, { search, timeout: 20_000, interval: 80 })
    assert.equal(homeOk, true, `${theme} ${width}`)
    await page.read(stylesReadySource)
    assert.equal(await waitFor(async () => Boolean(await page.read(themeReadySource(theme))), { timeout: 5_000, interval: 40 }), true, `${theme} ${width} theme`)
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
    await openSearch("dark", 1280)
    await typeQuery("zeta")
    const painted = Date.now() + 10_000
    while (Date.now() < painted) {
      const ready = await page.read(`Boolean(document.querySelector("[data-search] mark") && document.querySelector("[data-search] .search-meta") && document.querySelector("[data-search] [role='tab']"))`)
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const box = await page.read(`(() => { const node = document.querySelector(".dialog"); const bar = document.querySelector(".shell"); const rect = node.getBoundingClientRect(); const hit = document.elementFromPoint(rect.left + 24, rect.top + 24); return { above: Boolean(hit && node.contains(hit) && !bar.contains(hit)) } })()`) as { above: boolean }
    assert.equal(box.above, true)
    await page.read(stylesReadySource)
    assert.equal(await waitFor(async () => Boolean(await page.read(themeReadySource("dark"))), { timeout: 5_000, interval: 40 }), true, "dark theme")
    const contrast = await page.read(contrastOf) as string[]
    assert.deepEqual(contrast, [], contrast?.join("; "))
    await page.read(axeSource)
    const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
    assert.deepEqual(axe, [], axe?.join("; "))
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await waitFor(async () => String(await page.read(`document.querySelector("h1")?.textContent || ""`) ?? "").includes("Home"), { timeout: 20_000, interval: 80 }), true)
    await page.read(`document.querySelector("[data-slot='search'] button")?.click()`)
    assert.equal(await waitFor(async () => Boolean(await page.read(`Boolean(document.querySelector("[data-search]"))`)), { timeout: 10_000, interval: 50 }), true)
    const phoneProbe = `(() => {
      const dialog = document.querySelector("[data-search]")?.closest("[role='dialog']")
      const title = dialog?.querySelector("h2")
      const close = dialog?.querySelector("button[aria-label='Close']")
      const input = dialog?.querySelector("input")
      const shown = (node) => {
        if (!node) return false
        const style = getComputedStyle(node)
        const rect = node.getBoundingClientRect()
        const clipped = style.clip !== "auto" && style.clip !== "none" && !style.clip.startsWith("rect(auto")
        return style.display !== "none" && style.visibility !== "hidden" && rect.width >= 8 && rect.height >= 8 && !clipped
      }
      return {
        title: shown(title) && (title.textContent || "").trim() === "Search",
        close: close && shown(close) ? { w: Math.round(close.getBoundingClientRect().width), h: Math.round(close.getBoundingClientRect().height), above: close.getBoundingClientRect().bottom <= input.getBoundingClientRect().top + 1 } : null,
      }
    })()`
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    let phone = { title: false, close: null as { w: number; h: number; above: boolean } | null }
    assert.equal(await waitFor(async () => {
      phone = await page.read(phoneProbe) as typeof phone
      return phone.title && phone.close?.w === 44 && phone.close?.h === 44 && phone.close?.above === true
    }, { timeout: 10_000, interval: 50 }), true, JSON.stringify(phone))
    assert.equal(phone.title, true)
    assert.ok(phone.close)
    assert.equal(phone.close?.w, 44)
    assert.equal(phone.close?.h, 44)
    assert.equal(phone.close?.above, true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("card drawer shows gates, sent back, journey and questions", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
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
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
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
    const theme = "dark"
    const width = 1280
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#/board&t=${web.token}&card=${task.id}` })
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
    await page.read(axeSource)
    const axe = await page.read(`axe.run(document.querySelector(".drawer"), { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
    assert.deepEqual(axe, [], `${theme} ${axe?.join("; ")}`)
  } finally {
    await page.close()
    await web.close()
  }
})
