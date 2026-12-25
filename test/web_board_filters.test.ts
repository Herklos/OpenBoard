import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { findChrome, readyTask, tmpProject, chromePageList, openChromeSession, stopChrome, waitForMounted, chromeArgs } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

function chromeBrowserSkip(): string | false {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) return "sandbox not usable"
  if (!findChrome()) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-filter-chrome-"))
  const chrome = spawn(browser, chromeArgs(profile), { stdio: ["ignore", "ignore", "pipe"] })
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

test("epic menu apply and escape, chips, and the phone filters sheet", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  const feature = readyTask({ board } as never, "Ship the ledger")
  board.link(feature, { type: "part_of", target: epic.id })
  const loose = readyTask({ board } as never, "Loose card")
  const allBoardRecords = board.list()
  const expectedTotal = allBoardRecords.length
  const expectedOpenIds = allBoardRecords.filter((r) => r.status !== "done").map((r) => r.id).sort().join(",")
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `${web.url}&domain=engineering&dscreen=board` })
    const idsOf = `(() => [...document.querySelectorAll("[aria-label^='Open ']")].map((el) => (el.getAttribute("aria-label") || "").split(" ")[1] || "").filter(Boolean).sort().join(","))()`
    const hrefOf = `location.pathname + location.search`
    const clickNamed = (label: string) => `(() => { const wanted = ${JSON.stringify(label)}; const textOf = (el) => (((el.getAttribute && el.getAttribute("aria-label")) || "") + " " + (el.textContent || "")).replace(/\\s+/g, " ").trim(); const roots = [document.querySelector("[data-testid='filter-dialog']"), document.querySelector("[data-board]"), document].filter(Boolean); let node = null; for (const root of roots) { const nodes = [...root.querySelectorAll("button,[role='button'],[role='checkbox']")]; node = nodes.find((el) => textOf(el) === wanted || (el.getAttribute("aria-label") || "") === wanted) || nodes.find((el) => textOf(el).includes(wanted) && textOf(el) !== "Agents" && (el.getAttribute("aria-label") || "") !== "Agents"); if (node) break } node?.click(); return Boolean(node) })()`
    assert.equal(await waitForMounted(page, `document.body.innerText.includes("Epic") && document.body.innerText.includes("Ship the ledger")`, { timeout: 30_000 }), true)
    const openMenu = async (name: string) => {
      const until = Date.now() + 5_000
      let text = ""
      while (Date.now() < until) {
        text = String(await page.read(`(() => { if (!document.querySelector("[data-testid='filter-dialog']")) { ${clickNamed(name)} } return document.querySelector("[data-testid='filter-dialog']")?.innerText || "" })()`))
        if (text.includes(name === "epic" ? "No epic" : "builder")) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      return text
    }
    assert.match(await openMenu("Epic"), /No epic/)
    assert.equal(await page.read(clickNamed(epic.id)), true)
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`)
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(String(await page.read(hrefOf)).includes("epic="), false)
    await openMenu("Epic")
    assert.equal(await page.read(clickNamed(epic.id)), true)
    assert.equal(await page.read(clickNamed("Apply")), true)
    const hashed = Date.now() + 8_000
    while (Date.now() < hashed && !String(await page.read(hrefOf)).includes("epic=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.match(String(await page.read(hrefOf)), new RegExp(`epic=${epic.id}`))
    const cards = Date.now() + 8_000
    let text = ""
    while (Date.now() < cards) {
      text = String(await page.read(`document.body.innerText`))
      if (text.includes("Ship the ledger") && !text.includes("Loose card")) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.match(text, /Ship the ledger/)
    assert.doesNotMatch(text, /Loose card/)
    const label = String(await page.read(`[...document.querySelectorAll("[aria-label]")].map((node) => node.getAttribute("aria-label")).find((value) => (value || "").startsWith("Clear ")) || ""`))
    assert.match(label, /^Clear Epic:/)
    await page.read(clickNamed("Clear "))
    const cleared = Date.now() + 8_000
    while (Date.now() < cleared && String(await page.read(hrefOf)).includes("epic=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(String(await page.read(hrefOf)).includes("epic="), false)
    const unfilteredUntil = Date.now() + 8_000
    let unfiltered = ""
    while (Date.now() < unfilteredUntil) {
      unfiltered = String(await page.read(idsOf))
      if (expectedOpenIds.split(",").every((id) => unfiltered.includes(id))) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal([...new Set(unfiltered.split(",").filter(Boolean))].sort().join(","), expectedOpenIds)
    assert.match(await openMenu("Agent"), /builder/)
    assert.equal(await page.read(clickNamed("builder")), true)
    assert.equal(await page.read(clickNamed("Apply")), true)
    const agent = Date.now() + 8_000
    const expectedIds = [feature, loose].sort()
    let filtered = ""
    let renderedIds: string[] = []
    while (Date.now() < agent) {
      filtered = String(await page.read(`JSON.stringify({ href: ${hrefOf}, ids: ${idsOf} })`))
      const parsed = JSON.parse(filtered) as { href: string; ids: string }
      renderedIds = [...new Set(parsed.ids.split(",").filter(Boolean))].sort()
      if (parsed.href.includes("agent=builder") && renderedIds.join(",") === expectedIds.join(",")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(filtered, /agent=builder/)
    assert.deepEqual(renderedIds, expectedIds)
    assert.equal(String(await page.read(`(document.querySelector("[data-board-count]")?.textContent || "").trim()`)), `2 of ${expectedTotal} cards`)
    await page.read(`[...document.querySelectorAll("[aria-label]")].find((node) => (node.getAttribute("aria-label") || "").startsWith("Clear Agent"))?.click()`)
    const gone = Date.now() + 8_000
    while (Date.now() < gone && String(await page.read(hrefOf)).includes("agent=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(String(await page.read(hrefOf)).includes("agent="), false)
    const restored = Date.now() + 8_000
    let restoredIds = ""
    while (Date.now() < restored) {
      restoredIds = String(await page.read(idsOf))
      if (expectedOpenIds.split(",").every((id) => restoredIds.includes(id)) && String(await page.read(`document.body.innerText`)).includes("Done 7d")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal([...new Set(restoredIds.split(",").filter(Boolean))].sort().join(","), expectedOpenIds)
    assert.equal(String(await page.read(`(document.querySelector("[data-board-count]")?.textContent || "").trim()`)), `${expectedTotal} cards`)
    assert.match(String(await page.read(`document.body.innerText`)), /Done 7d/)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 900, deviceScaleFactor: 1, mobile: true })
    assert.equal(await waitForMounted(page, `Boolean(document.querySelector("[data-filters-btn], .board-filters-btn"))`, { timeout: 8_000 }), true)
    assert.match(String(await page.read(`document.querySelector("[data-filters-btn]")?.textContent || document.querySelector(".board-filters-btn")?.textContent || ""`)), /Filters/)
    await page.read(`(() => {
      const btn = document.querySelector("[data-filters-btn]") || document.querySelector(".board-filters-btn")
      if (btn instanceof HTMLElement) btn.click()
      return Boolean(btn)
    })()`)
    assert.equal(await waitForMounted(page, `Boolean(document.querySelector("[data-filter-sheet], [data-testid='board-filters-sheet']"))`, { timeout: 8_000 }), true)
    const phone = await page.read(`(() => {
      const sheet = document.querySelector("[data-filter-sheet]") || document.querySelector("[data-testid='board-filters-sheet']")
      const text = sheet?.innerText || ""
      return {
        epic: text.includes("Epic"),
        agent: text.includes("Agent"),
        type: text.includes("Type"),
        blocked: text.includes("Blocked only"),
        page: document.documentElement.scrollWidth,
        inner: window.innerWidth,
      }
    })()`) as { epic: boolean; agent: boolean; type: boolean; blocked: boolean; page: number; inner: number }
    assert.equal(phone.epic && phone.agent && phone.type && phone.blocked, true)
    const sheet = String(await page.read(`(document.querySelector("[data-filter-sheet]") || document.querySelector("[data-testid='board-filters-sheet']"))?.innerText || ""`))
    assert.match(sheet, /Epic/)
    assert.match(sheet, /Agent/)
    assert.match(sheet, /Type/)
    assert.match(sheet, /Blocked/)
    assert.ok(phone.page <= phone.inner + 1, `overflow ${phone.page}`)
    assert.match(await openMenu("Epic"), new RegExp(epic.id))
    assert.equal(await page.read(clickNamed(epic.id)), true)
    assert.equal(await page.read(clickNamed("Apply")), true)
    const applied = Date.now() + 8_000
    while (Date.now() < applied && !String(await page.read(hrefOf)).includes("epic=")) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.match(String(await page.read(hrefOf)), new RegExp(epic.id))
    assert.equal(loose.startsWith("T-"), true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("epic, agent and filter menus stay inside 1280 and 820", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  board.link(readyTask({ board } as never, "Ship the ledger"), { type: "part_of", target: epic.id })
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url.replace("/#", "/legacy#")}&domain=engineering&dscreen=board` })
    assert.equal(await waitForMounted(page, `Boolean(document.querySelector("[data-filter='epic']"))`, { timeout: 30_000 }), true)
    for (const width of [1280, 820]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false })
      for (const name of ["epic", "agent", "filter"]) {
        await page.read(`document.querySelector("[data-filter='${name}']")?.click()`)
        const box = await page.read(`(() => {
          const menu = document.querySelector("[data-menu='${name}']")?.closest(".pick-menu")
          if (!menu) return null
          const rect = menu.getBoundingClientRect()
          const view = document.documentElement.clientWidth
          return { left: rect.left, right: rect.right, view, overflow: document.documentElement.scrollWidth > view + 1 }
        })()`) as { left: number; right: number; view: number; overflow: boolean } | null
        assert.ok(box, `${name} at ${width}`)
        assert.equal(box.overflow, false, `${name} overflow at ${width}`)
        assert.ok(box.left >= -1 && box.right <= box.view + 1, `${name} box ${box.left}-${box.right} view ${box.view}`)
        await page.read(`document.querySelector("[data-filter='${name}']")?.click()`)
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("board recovers from a transient /api/board failure on clear filters", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  const feature = readyTask({ board } as never, "Ship the ledger")
  board.link(feature, { type: "part_of", target: epic.id })
  readyTask({ board } as never, "Loose card")
  const allBoardRecords = board.list()
  const expectedTotal = allBoardRecords.length
  const expectedOpenIds = allBoardRecords.filter((r) => r.status !== "done").map((r) => r.id).sort().join(",")
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url.replace("/#", "/legacy#")}&domain=engineering&dscreen=board` })
    assert.equal(await waitForMounted(page, `Boolean(document.querySelector("[data-filter='epic']"))`, { timeout: 30_000 }), true)
    const menuUntil = Date.now() + 8_000
    let menu = ""
    while (Date.now() < menuUntil) {
      menu = String(await page.read(`(() => { if (!document.querySelector("[data-menu='agent']")) document.querySelector("[data-filter='agent']")?.click(); return document.querySelector("[data-menu='agent']")?.innerText || "" })()`))
      if (menu.includes("builder")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(menu, /builder/)
    await page.read(`document.querySelector("[data-menu='agent'] [data-option='builder']")?.click()`)
    await page.read(`document.querySelector("[data-menu='agent'] [data-apply]")?.click()`)
    const filteredUntil = Date.now() + 8_000
    let filtered = ""
    while (Date.now() < filteredUntil) {
      filtered = String(await page.read(`(document.querySelector("[data-board-count]")?.textContent || "").trim()`))
      if (filtered === `2 of ${expectedTotal} cards` && String(await page.read("location.hash")).includes("agent=builder")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(filtered, `2 of ${expectedTotal} cards`)
    await page.read(`(() => {
      const orig = window.fetch
      window.__boardFailsLeft = 2
      window.fetch = function(input, init) {
        const url = String(input instanceof Request ? input.url : input)
        const params = new URL(url, location.origin).searchParams
        if (window.__boardFailsLeft > 0 && url.includes("/api/board?") && params.get("scope") === "all" && !params.has("agent")) {
          window.__boardFailsLeft -= 1
          return Promise.reject(new TypeError("transient"))
        }
        return orig.call(this, input, init)
      }
      return true
    })()`)
    await page.read(`(() => {
      window.__boardCounts = []
      const target = document.querySelector("[data-board-count]")
      const note = () => window.__boardCounts.push((target?.textContent || "").trim())
      note()
      const observer = new MutationObserver(note)
      observer.observe(target, { childList: true, characterData: true, subtree: true })
      window.__boardCountObserver = observer
      document.querySelector("[data-clear-filters]")?.click()
      return true
    })()`)
    const restored = Date.now() + 8_000
    let summary = { count: "", ids: "" }
    while (Date.now() < restored) {
      summary = await page.read(`({
        count: (document.querySelector("[data-board-count]")?.textContent || "").trim(),
        ids: [...document.querySelectorAll("[data-board] .bcard-id")].map((node) => (node.textContent || "").trim()).sort().join(","),
      })`) as typeof summary
      if (summary.count === `${expectedTotal} cards` && summary.ids === expectedOpenIds) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const snapshot = await page.read(`(() => {
      window.__boardCountObserver?.disconnect()
      return { counts: window.__boardCounts || [], failsLeft: window.__boardFailsLeft }
    })()`) as { counts: string[]; failsLeft: number }
    assert.equal(snapshot.failsLeft, 0)
    assert.equal(snapshot.counts.includes("0 cards"), false)
    assert.equal(summary.count, `${expectedTotal} cards`)
    assert.equal(summary.ids, expectedOpenIds)
  } finally {
    await page.close()
    await web.close()
  }
})

test("snapshot refresh retries itself after a transient failure on clear filters", { skip: chromeBrowserSkip() }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const epic = board.file({ kind: "epic", title: "Board filtering", fields: { acceptance: "filters" } }, "owner")
  const feature = readyTask({ board } as never, "Ship the ledger")
  board.link(feature, { type: "part_of", target: epic.id })
  readyTask({ board } as never, "Loose card")
  const expectedTotal = board.list().length
  board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `${web.url.replace("/#", "/legacy#")}&domain=engineering&dscreen=board` })
    assert.equal(await waitForMounted(page, `Boolean(document.querySelector("[data-filter='agent']"))`, { timeout: 30_000 }), true)
    const menuUntil = Date.now() + 8_000
    let menu = ""
    while (Date.now() < menuUntil) {
      menu = String(await page.read(`(() => { if (!document.querySelector("[data-menu='agent']")) document.querySelector("[data-filter='agent']")?.click(); return document.querySelector("[data-menu='agent']")?.innerText || "" })()`))
      if (menu.includes("builder")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(menu, /builder/)
    await page.read(`document.querySelector("[data-menu='agent'] [data-option='builder']")?.click()`)
    await page.read(`document.querySelector("[data-menu='agent'] [data-apply]")?.click()`)
    const filteredUntil = Date.now() + 8_000
    let filtered = ""
    while (Date.now() < filteredUntil) {
      filtered = String(await page.read(`(document.querySelector("[data-board-count]")?.textContent || "").trim()`))
      if (filtered === `2 of ${expectedTotal} cards`) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(filtered, `2 of ${expectedTotal} cards`)
    await page.read(`(() => {
      const orig = window.fetch
      window.__snapFailsLeft = 1
      window.__sawOffline = false
      const note = () => { if ((document.querySelector("[data-status]")?.textContent || "").includes("Offline · reconnecting")) window.__sawOffline = true }
      new MutationObserver(note).observe(document.body, { subtree: true, childList: true, characterData: true })
      window.fetch = function(input, init) {
        const url = String(input instanceof Request ? input.url : input)
        if (window.__snapFailsLeft > 0 && url.includes("/api/snapshot")) {
          window.__snapFailsLeft -= 1
          return Promise.reject(new TypeError("transient"))
        }
        return orig.call(this, input, init)
      }
      document.querySelector("[data-clear-filters]")?.click()
      return true
    })()`)
    const restored = Date.now() + 8_000
    let summary = { count: "", offline: false, failsLeft: 1 }
    while (Date.now() < restored) {
      summary = await page.read(`({
        count: (document.querySelector("[data-board-count]")?.textContent || "").trim(),
        offline: window.__sawOffline === true || (document.querySelector("[data-status]")?.textContent || "").includes("Offline · reconnecting"),
        failsLeft: window.__snapFailsLeft,
      })`) as typeof summary
      if (summary.count === `${expectedTotal} cards` && summary.failsLeft === 0 && summary.offline) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(summary.failsLeft, 0)
    assert.equal(summary.offline, true)
    assert.equal(summary.count, `${expectedTotal} cards`)
    assert.equal(await page.read(`(document.querySelector("[data-status]")?.textContent || "").includes("Offline · reconnecting")`), false)
  } finally {
    await page.close()
    await web.close()
  }
})
