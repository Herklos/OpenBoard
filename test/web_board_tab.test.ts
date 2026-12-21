import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { findChrome, readyTask, tmpProject, chromePageList, openChromeSession, stopChrome, waitForMounted } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-board-chrome-"))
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

test("board tabs and Left/Right follow Needs you, Draft, Ready, Running, Review, Done", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const feature = readyTask({ board } as never, "Ship the ledger")
  const spec = board.records().find((record) => record.kind === "spec_row")!
  board.file({ kind: "spec_row", title: "Draft spec" }, "owner")
  const asked = board.file({ kind: "task", title: "Which chip?", cites: [spec.id] }, "owner")
  assert.ok(feature)
  board.claim("builder", { session: "s-q", model: "openai/gpt-6.2-sol", agent: "builder" }, asked.id)
  board.requestApproval("s-q", asked.id, "ask", { summary: "Which chip stays?", options: [{ id: "keep", label: "Keep", recommended: true }] })
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    const order = ["needs_you", "draft", "ready", "running", "review", "done"]
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    let tabs: string[] = []
    while (Date.now() < until) {
      tabs = (await page.read(`[...document.querySelectorAll("[data-col]")].map((node) => node.getAttribute("data-col"))`) ?? []) as string[]
      if (tabs.length >= 6) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.deepEqual(tabs, order)
    const pressed = String(await page.read(`[...document.querySelectorAll("[data-col]")].find((node) => node.getAttribute("aria-selected") === "true" || node.getAttribute("aria-pressed") === "true")?.getAttribute("data-col") || ""`))
    assert.equal(pressed, "needs_you")
    const stages = (await page.read(`[...document.querySelectorAll("[data-board] [data-stage]")].map((node) => node.getAttribute("data-stage"))`) ?? []) as string[]
    assert.deepEqual(stages, order)
    assert.equal(await page.read(`[...document.querySelectorAll("[data-col]")].every((node) => { const s = getComputedStyle(node); return s.width !== "1px" && s.height !== "1px" })`), true)
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 })
    const moved = Date.now() + 5_000
    let landed = ""
    while (Date.now() < moved) {
      landed = String(await page.read(`document.querySelector(".bcard[aria-current='true']")?.closest("[data-stage]")?.getAttribute("data-stage") || ""`))
      if (landed === "draft") break
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    assert.equal(landed, "draft")
  } finally {
    await page.close()
    await web.close()
  }
})

test("expo board columns, scope and search at 1280, 820 and 390", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const feature = readyTask({ board } as never, "Ship the ledger")
  const crash = board.file({ kind: "task", title: "Crash on save" }, "owner")
  const dropped = board.file({ kind: "task", title: "Drop me" }, "owner")
  board.cancel(dropped.id, "nope")
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    assert.equal(await waitForMounted(page, `(document.body.textContent || "").includes("Ship the ledger")`, { timeout: 30_000 }), true)
    await page.read(axeSource)
    for (const width of [1280, 820, 390] as const) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 })
      await new Promise((resolve) => setTimeout(resolve, 80))
      const text = String(await page.read(`document.body.innerText`))
      assert.equal(await page.read(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true, String(width))
      for (const label of ["Needs me", "Draft", "Ready", "Running", "Review", "Done"]) assert.ok(text.includes(label), `${width} ${label}`)
      const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id))`) as string[]
      assert.deepEqual(axe, [], `${width} ${axe?.join("; ")}`)
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.read(`[...document.querySelectorAll("[role='button']")].find((el) => (el.textContent || "").includes("Crash on save"))?.click()`)
    const opened = Date.now() + 10_000
    let drawer = false
    while (Date.now() < opened) {
      drawer = Boolean(await page.read(`(document.querySelector("[data-testid='card-detail']")?.innerText || "").includes("Crash on save")`))
      if (drawer) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(drawer, true, crash.id)
    await page.read(`document.querySelector("[aria-label='Close']")?.click()`)
    await page.read(`(() => { const input = document.querySelector("[aria-label='Filter by title, ID or tag']"); const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value"); proto.set.call(input, ""); input.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    await page.read(`[...document.querySelectorAll("[role='radio']")].find((el) => (el.textContent || "").trim().startsWith("Ops"))?.click()`)
    const hashed = Date.now() + 5_000
    let href = ""
    while (Date.now() < hashed) {
      href = String(await page.read(`location.pathname + location.search`) ?? "")
      if (href.includes("scope=ops")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(href, /scope=ops/)
  } finally {
    await page.close()
    await web.close()
  }
})

test("board tab columns, scope, search and contrast at 1280, 820 and 390", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const feature = readyTask({ board } as never, "Ship the ledger")
  const spec = board.records().find((record) => record.kind === "spec_row")!
  board.file({ kind: "task", title: "Crash on save", cites: [spec.id], fields: { type: "bug" } }, "owner")
  const bare = board.file({ kind: "task", title: "Needs a spec" }, "owner")
  const dropped = board.file({ kind: "task", title: "Drop me", cites: [spec.id] }, "owner")
  board.cancel(dropped.id, "nope")
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url.replace("/#", "/legacy#")}&domain=engineering&dscreen=board` })
    const until = Date.now() + 30_000
    while (Date.now() < until) {
      if (await page.read(`document.querySelectorAll("[data-board] .bcol, [data-board] .bcol-fold").length >= 6`)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await page.read(axeSource)
    for (const theme of ["dark", "light"] as const) {
      await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
      for (const width of [1280, 820, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await new Promise((resolve) => setTimeout(resolve, 50))
        const layout = await page.read(`(() => {
          const cols = [...document.querySelectorAll("[data-board] .bcol, [data-board] .bcol-fold")]
          const tops = cols.map((node) => node.getBoundingClientRect().top)
          const review = document.querySelector("[data-stage='review']")
          const off = document.querySelector("[data-offscreen]")?.textContent || ""
          const wrap = getComputedStyle(document.querySelector("[data-board-tools]") || document.body).flexWrap
          return {
            tops, equal: tops.length > 0 && tops.every((top) => Math.abs(top - tops[0]) < 1),
            review: review ? Math.round(review.getBoundingClientRect().width) : 0,
            off, wrap,
            legacy: document.querySelectorAll(".board-cols").length,
            switcher: Boolean(document.querySelector("[data-col-switch]")),
            needs: document.querySelector("[data-col='needs_you']")?.getAttribute("aria-pressed") || "",
            scroll: document.querySelector("[data-board-scroll]") ? getComputedStyle(document.querySelector("[data-board-scroll]")).flexWrap : "",
          }
        })()`) as { equal: boolean; review: number; off: string; legacy: number; switcher: boolean; needs: string; scroll: string; tops: number[] }
        assert.equal(layout.legacy, 0, `${theme} ${width} legacy board`)
        if (width >= 820) {
          assert.equal(layout.equal, true, `${theme} ${width} ${layout.tops?.join(",")}`)
          assert.equal(layout.scroll, "nowrap", `${theme} ${width}`)
          assert.equal(layout.review, 52, `${theme} ${width} review width`)
          assert.match(layout.off, /Off screen: Cancelled/, `${theme} ${width} ${layout.off}`)
        } else {
          assert.equal(layout.switcher, true, `${theme} switcher`)
          assert.equal(layout.needs, "true", `${theme} needs you`)
          const phone = await page.read(`(() => {
            const bar = document.querySelector("[data-col-switch]")
            const style = bar ? getComputedStyle(bar) : null
            const pageWidth = document.documentElement.scrollWidth
            const cards = [...document.querySelectorAll(".bcard")].map((card) => ({
              label: card.querySelector(".type-tile")?.getAttribute("aria-label") || "",
              svg: Boolean(card.querySelector(".type-tile svg")),
              letter: (card.querySelector(".type-tile")?.textContent || "").trim(),
              pill: (card.querySelector(".pill")?.textContent || "").trim(),
              now: (card.querySelector(".step-now")?.textContent || "").trim(),
            }))
            return {
              wrap: style?.flexWrap || "",
              overflow: style?.overflowX || "",
              pageWidth, inner: window.innerWidth,
              cards,
            }
          })()`) as { wrap: string; overflow: string; pageWidth: number; inner: number; cards: { label: string; svg: boolean; letter: string; pill: string; now: string }[] }
          assert.equal(phone.wrap, "nowrap", `${theme} column chips wrap`)
          assert.equal(phone.overflow, "auto", `${theme} column chips scroll`)
          assert.ok(phone.pageWidth <= phone.inner + 1, `${theme} page overflow ${phone.pageWidth}`)
          assert.ok(phone.cards.some((card) => card.svg && card.label), `${theme} type icon`)
          assert.ok(phone.cards.every((card) => card.svg && card.letter === ""), `${theme} type letter`)
          assert.ok(phone.cards.every((card) => card.pill === "" && card.now === ""), `${theme} no status bar or step chip`)
        }
        const axe = await page.read(`axe.run(document.querySelector("[data-board]"), { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.nodes.slice(0, 3).map((node) => node.target.join(" ") + " [" + node.html.slice(0, 120) + "]").join(" | ")))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
        const contrast = await page.read(`(() => {
          const lum = (rgb) => {
            const parts = String(rgb).match(/\\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0]
            const channel = (value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
            return 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
          }
          const failures = []
          for (const node of document.querySelectorAll("[data-board] *")) {
            const style = getComputedStyle(node)
            if (style.display === "none" || style.visibility === "hidden") continue
            if (![...node.childNodes].some((child) => child.nodeType === 3 && (child.textContent || "").trim())) continue
            const fg = lum(style.color)
            let bgNode = node
            let bg = style.backgroundColor
            while (bgNode && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) { bgNode = bgNode.parentElement; bg = bgNode ? getComputedStyle(bgNode).backgroundColor : bg }
            const ratio = (Math.max(fg, lum(bg)) + 0.05) / (Math.min(fg, lum(bg)) + 0.05)
            if (ratio < 4.5) failures.push((node.textContent || "").trim().slice(0, 48) + " " + ratio.toFixed(2))
          }
          return failures
        })()`) as string[]
        assert.deepEqual(contrast, [], `${theme} ${width} ${contrast?.join("; ")}`)
      }
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    const id = feature
    await page.read(`(() => { const input = document.querySelector("[data-board-search]"); input.value = ${JSON.stringify("#" + id)}; input.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    const opened = Date.now() + 10_000
    let drawer = false
    while (Date.now() < opened) {
      drawer = Boolean(await page.read(`document.querySelector("[role='dialog']") && (document.querySelector("[role='dialog']")?.textContent || "").includes(${JSON.stringify(id)})`))
      if (drawer) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(drawer, true, `drawer for ${id}`)
    await page.read(`(() => { const input = document.querySelector("[data-board-search]"); input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("[data-board-clear]")?.click(); return true })()`)
    const before = String(await page.read(`document.querySelector("[data-scope='ops']")?.textContent || ""`))
    assert.match(before, /Ops/)
    await page.read(`document.querySelector("[data-scope='ops']")?.click()`)
    const hashed = Date.now() + 5_000
    let href = ""
    while (Date.now() < hashed) {
      href = String(await page.read("location.hash") ?? "")
      if (href.includes("scope=ops")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(href, /scope=ops/)
    await page.read(`document.querySelector("[data-stage='review']")?.click()`)
    const grew = Date.now() + 5_000
    let folded = 0
    while (Date.now() < grew) {
      folded = Number(await page.read(`Math.round(document.querySelector("[data-stage='review']")?.getBoundingClientRect().width || 0)`))
      if (folded === 280) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(folded, 280)
    assert.equal(bare.kind, "task")
  } finally {
    await page.close()
    await web.close()
  }
})
