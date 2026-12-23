import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { deposit } from "../src/inbox.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { A, approvedSpecAndTask, attachChromePage, tmpProject, waitFor, waitForMounted, openChromeSession } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "web-next-needs")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  return { send, read, close: async () => { ws.close(); await page.close() } }
}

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
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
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
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await waitForMounted(browser, `Boolean(document.querySelector("[data-testid='app-shell']")) && Boolean(document.querySelector("[data-slot='new'] button")) && Boolean(document.querySelector("[data-slot='search'] button"))`, { timeout: 60_000 }), true)
    await cycle("[data-slot='new'] button")
    await cycle("[data-slot='search'] button")
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/needs#t=${web.token}` })
    assert.equal(await waitForMounted(browser, `Boolean(document.querySelector("[data-testid^='need-']"))`, { timeout: 60_000 }), true)
    await browser.read(`(() => {
      const row = document.querySelector("[data-testid^='need-']") || document.querySelector("article.need")
      const hit = row?.querySelector("button, [role='button'], a") || row
      hit?.focus?.()
      hit?.click?.()
      return true
    })()`)
    const drawerAt = Date.now()
    let drawer = ""
    while (Date.now() - drawerAt < 30_000) {
      drawer = String(await browser.read(`document.querySelector("[data-testid='card-detail']")?.innerText ?? document.querySelector(".drawer-head .drawer-title")?.textContent ?? document.querySelector(".drawer-title")?.textContent ?? ""`) ?? "")
      if (drawer.includes("Focus this spec")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(drawer, /Focus this spec/)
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
    const returned = await browser.read(`!document.querySelector("[role='dialog']")`)
    assert.equal(returned, true, "drawer")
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
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const browser = await openChrome(chrome)
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&record=${card.id}` })
    assert.equal(await waitForMounted(browser, `(document.querySelector("[data-testid='card-detail']")?.innerText || "").includes("Ledger drawer title") && (document.querySelector("[data-testid='card-detail']")?.innerText || "").includes("Timeline")`, { timeout: 30_000 }), true)
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&record=${card.id}` })
    assert.equal(await waitForMounted(browser, '(document.querySelector(".drawer-title")?.textContent || "").includes("Ledger drawer title")', { timeout: 30_000 }), true)
    assert.equal(await browser.read(`Boolean(document.querySelector(".drawer") && [...document.querySelectorAll("h3")].some((node) => (node.textContent || "").trim() === "Timeline"))`), true)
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
  // Spec review gates (pending.gate=true) render Approve; requestApproval alone is mid-step/requeue.
  const first = board.file({ kind: "spec_row", title: "First approval" }, "planner")
  board.claim("planner", { session: "s-plan-1", model: "anthropic/claude", agent: "planner" }, first.id)
  board.submit("s-plan-1", first.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-1", model: "openai/gpt", agent: "reviewer" }, first.id)
  board.verify("s-rev-1", first.id, { verdict: "accept" })
  const second = board.file({ kind: "spec_row", title: "Second approval" }, "planner")
  board.claim("planner", { session: "s-plan-2", model: "anthropic/claude", agent: "planner" }, second.id)
  board.submit("s-plan-2", second.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev-2", model: "openai/gpt", agent: "reviewer" }, second.id)
  board.verify("s-rev-2", second.id, { verdict: "accept" })
  board.close()
  deposit(join(project.dir, ".board"), "approve", { id: first.id })
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const browser = await openChrome(chrome)
  try {
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=needs` })
    assert.equal(await waitForMounted(browser, 'document.querySelectorAll("[data-testid^=need-]").length >= 2', { timeout: 30_000 }), true)
    const probe = await browser.read(`(() => {
      const tab = [...document.querySelectorAll("[role='tab']")].find((el) => ((el.getAttribute("aria-label") || "") + (el.textContent || "")).includes("Needs me"))
      return {
        count: (document.body.innerText.match(/(\\d+) waiting/) || [])[1] || "",
        listed: document.querySelectorAll("[data-testid^=need-]").length,
        badge: (() => { if (!tab) return ""; const copy = tab.cloneNode(true); copy.querySelectorAll(".vh").forEach((n) => n.remove()); return (copy.textContent || "").replace(/\\s+/g, " ").trim() })(),
      }
    })()`) as { count: string; listed: number; badge: string }
    assert.ok(probe.listed >= 2, `listed ${probe.listed}`)
    assert.equal(probe.count, String(probe.listed - 1))
    assert.equal(probe.badge, `Needs me ${probe.count}`)
    await browser.read(`(() => { for (const el of [...document.querySelectorAll("button,[role='button']")].filter((node) => (node.textContent || "").trim() === "Approve")) el.click(); return true })()`)
    assert.equal(await waitFor(async () => {
      const badge = String(await browser.read(`(() => { const tab = [...document.querySelectorAll("[role='tab']")].find((el) => ((el.getAttribute("aria-label") || "") + (el.textContent || "")).includes("Needs me")); if (!tab) return ""; const copy = tab.cloneNode(true); copy.querySelectorAll(".vh").forEach((n) => n.remove()); return (copy.textContent || "").replace(/\\s+/g, " ").trim() })()`))
      return badge.length > 0 && badge !== probe.badge
    }, { timeout: 20_000, interval: 80 }), true)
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
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const browser = await openChrome(chrome)
  try {
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=needs` })
    assert.equal(await waitForMounted(browser, `document.body.innerText.includes(${JSON.stringify(spec.id)}) && document.body.innerText.includes("T-4")`, { timeout: 30_000 }), true)
    const probe = await browser.read(`(() => {
      const card = (id) => document.querySelector("[data-testid='need-" + id + "']")
      const specCard = card(${JSON.stringify(spec.id)})
      const question = card("T-4")
      const reason = "The empty board needs a sentence."
      const text = document.body.innerText
      return {
        goal: Boolean(specCard && (specCard.textContent || "").includes("Goal:")),
        acceptance: Boolean(specCard && /Acceptance/.test(specCard.textContent || "")),
        reasonCount: question ? (question.textContent || "").split(reason).length - 1 : 0,
        approvals: text.includes("Approvals"),
        questions: text.includes("Questions"),
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      }
    })()`) as { goal: boolean; acceptance: boolean; reasonCount: number; approvals: boolean; questions: boolean; overflow: boolean }
    assert.equal(probe.goal, false)
    assert.equal(probe.acceptance, false)
    assert.equal(probe.reasonCount, 1)
    assert.equal(probe.approvals, true)
    assert.equal(probe.questions, true)
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(await browser.read(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true)
    await browser.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await waitForMounted(browser, 'Boolean([...document.querySelectorAll("[data-needs-you] li")].find((el) => (el.textContent || "").includes("T-4")))', { timeout: 30_000 }), true)
    const home = await browser.read(`(() => {
      const row = [...document.querySelectorAll("[data-needs-you] li")].find((el) => (el.textContent || "").includes("T-4"))
      const screen = document.querySelector("main.screen")
      return {
        pills: row ? [...row.querySelectorAll(".pill")].map((el) => (el.textContent || "").trim()) : [],
        left: screen ? screen.getBoundingClientRect().left : -1,
      }
    })()`) as { pills: string[]; left: number }
    const homePills = home.pills
    const homeLeft = home.left
    assert.deepEqual(homePills, ["Waiting"])
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&domain=engineering&dscreen=board` })
    assert.equal(await waitForMounted(browser, 'Boolean(document.querySelector("[data-board]")) && document.body.innerText.includes("T-4") && (document.querySelector("main.screen")?.getBoundingClientRect().left ?? -1) >= 0', { timeout: 30_000 }), true)
    const boardLeft = Number(await browser.read(`document.querySelector("[data-board]") && document.body.innerText.includes("T-4") ? document.querySelector("main.screen")?.getBoundingClientRect().left ?? -1 : -1`))
    assert.ok(Math.abs(homeLeft - boardLeft) <= 1, `column left home ${homeLeft} board ${boardLeft}`)
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=needs` })
    assert.equal(await waitForMounted(browser, `document.body.innerText.includes("Empty sections")`, { timeout: 30_000 }), true)
    await browser.read(`[...document.querySelectorAll("[role='button']")].find((el) => (el.textContent || "").includes("Empty sections"))?.click(); true`)
    assert.equal(await waitFor(async () => String(await browser.read(`document.querySelector("[data-testid='card-detail']")?.innerText || ""`) ?? "").includes("Empty sections"), { timeout: 30_000, interval: 50 }), true)
  } finally {
    await browser.close()
    await web.close()
  }
})

