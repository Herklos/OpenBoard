import assert from "node:assert/strict"
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { acquireLock } from "../src/lock.ts"
import { Board } from "../src/store.ts"
import { A, approvedSpecAndTask, attachChromePage, findChrome, stylesReadySource, tmpProject, openChromeSession } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"

const { startWeb } = await import("../src/web/server.ts")

// Ceiling only: polls wait for the page; the deadline is not the normal duration.
const STATE_CEILING_MS = 30_000

function publicHref(href: string): string {
  return href.replace(/([?#&])token=[^&#]*/g, "$1token=<redacted>")
}

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string }

function call(port: number, path: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("the page loads like a browser: assets open, the API needs the bearer, and the token leaves the hash", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const page = await call(web.port, "/")
    assert.equal(page.status, 200)
    assert.match(page.headers["content-type"] ?? "", /text\/html/)
    assert.match(page.body, /\/_expo\/static\/js\/web\//)
    const src = page.body.match(/src="(\/_expo\/static\/js\/web\/[^"]+)"/)?.[1]
    assert.ok(src)
    const script = await call(web.port, src!)
    assert.equal(script.status, 200)
    assert.match(script.headers["content-type"] ?? "", /javascript/)
    const legacy = await call(web.port, "/legacy")
    assert.match(legacy.body, /src="\/app\.js"/)
    const denied = await call(web.port, "/api/snapshot")
    assert.equal(denied.status, 401)
    const allowed = await call(web.port, "/api/snapshot", { authorization: `Bearer ${web.token}` })
    assert.equal(allowed.status, 200)
    const snap = JSON.parse(allowed.body) as { views: { needs?: unknown } }
    assert.ok(snap.views.needs)
  } finally {
    await web.close()
  }
})

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "web-browser")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  const until = async (expression: string) => {
    const end = Date.now() + STATE_CEILING_MS
    while (Date.now() < end) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await page.close() } }
}

test("headless Chrome loads Needs me and drops the token from the address bar", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  const { send, read } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    const until = Date.now() + STATE_CEILING_MS
    let href = ""
    let heading = ""
    while (Date.now() < until) {
      href = String(await read("location.href") ?? "")
      heading = String(await read("document.querySelector('[role=heading]')?.textContent || ''") ?? "")
      if (heading.includes("Needs me") && !href.includes("token=") && !/#t=/.test(href)) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const seen = `h1 ${heading} href ${publicHref(href)}`
    assert.equal(href.includes("token="), false, seen)
    assert.equal(/#t=/.test(href), false, seen)
    assert.equal(href.includes(web.token), false, seen)
    assert.match(heading, /Needs me/, seen)
    const later = "cd".repeat(32)
    await read(`location.hash = ${JSON.stringify(`#token=${later}`)}`)
    const again = Date.now() + STATE_CEILING_MS
    let after = href
    while (Date.now() < again) {
      after = String(await read("location.href") ?? "")
      const stored = String(await read(`sessionStorage.getItem("openboard-token")`) ?? "")
      if (!after.includes(later) && stored === later) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(after.includes(later), false, `h1 ${heading} href ${publicHref(after)}`)
    assert.equal(String(await read(`sessionStorage.getItem("openboard-token")`) ?? ""), later)
  } finally {
    await page.close()
    await web.close()
  }
})

test("the two surfaces use the new shell at 1280 and 390", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    for (const [theme, width] of [["dark", 1280], ["light", 390]] as const) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
      await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; location.hash = "#/"; true`)
      assert.equal(await page.until(`document.querySelector("h1")?.textContent?.includes("Home")`), true, `${theme} ${width}`)
      const bar = await page.read(`(() => {
        const vis = (node) => { const copy = node.cloneNode(true); copy.querySelectorAll(".vh").forEach((n) => n.remove()); return (copy.textContent || "").replace(/\\s+/g, " ").trim() }
        const links = [...document.querySelectorAll(".nav-links a")]
        const nav = links.map(vis)
        const bottom = document.querySelector("[data-bottom]")
        const bottomShown = Boolean(bottom && getComputedStyle(bottom).display !== "none")
        const bottomItems = [...document.querySelectorAll("[data-bottom] a, [data-bottom] button")].map(vis)
        const slots = [...document.querySelectorAll("[data-slot]")].map((node) => node.getAttribute("data-slot"))
        const needs = (links.find((a) => (a.textContent || "").includes("Needs me"))?.textContent || "").replace(/\\s+/g, " ").trim()
        return { nav, bottomShown, bottomItems, domain: Boolean(document.querySelector(".domain, .domain-switch")), slots, current: document.querySelector("a.brand")?.getAttribute("aria-current") ?? "", needs }
      })()`) as { nav: string[]; bottomShown: boolean; bottomItems: string[]; domain: boolean; slots: string[]; current: string; needs: string }
      assert.deepEqual(bar.nav, ["Product", "Board", "Needs me"], `${theme} ${width}`)
      assert.match(bar.needs, /^Needs me: \d+ stuck now, \d+ approvals, \d+ rejected files?/)
      assert.equal(bar.domain, false, `${theme} ${width}`)
      assert.equal(bar.slots.includes("activity"), false, `${theme} ${width}`)
      assert.equal(bar.slots.includes("stats"), false, `${theme} ${width}`)
      assert.equal(bar.current, "page", `${theme} ${width}`)
      assert.equal(bar.bottomShown, width < 480, `${theme} ${width}`)
      if (width < 480) assert.deepEqual(bar.bottomItems, ["Home", "Product", "Board", "Needs me", "More"], `${theme} ${width}`)
      await page.read(axeSource)
      await page.read(stylesReadySource)
      const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
      assert.deepEqual(axe, [], `${theme} ${width}`)
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    const today = await page.read(`document.querySelector("a.today .vh")?.textContent?.trim()`) as string
    const activity = await page.read(`document.querySelector("a.home-activity .vh")?.textContent?.trim()`) as string
    assert.equal(today, "Today, open Stats")
    assert.equal(activity, "Activity, open Activity")
    await page.read(`document.querySelector("a.today")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("h1")?.textContent === "Stats"`), true)
    assert.equal(await page.read(`document.querySelector(".back-home")?.textContent`), "‹ Home")
    assert.match(String(await page.read(`document.body.innerText`)), /Opened from Home/)
    assert.equal(await page.read(`document.querySelector(".nav-links a[aria-current='page']")`), null)
    await page.read(`document.querySelector(".back-home")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    await page.read(`document.querySelector("a.home-activity")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("h1")?.textContent === "Activity"`), true)
    assert.match(String(await page.read(`location.hash`)), /\/activity/)
    await page.read(`location.hash = "#/product/signals"; true`)
    assert.equal(await page.until(`document.querySelector("[role='tab'][aria-selected='true']")?.textContent === "Signals"`), true)
    await page.read(`document.querySelector("[role='tablist'] a[href='#/product/decisions']")?.click(); true`)
    assert.equal(await page.until(`location.hash.includes("/product/decisions")`), true)
    await page.read(`location.hash = "#/"; true`)
    assert.equal(await page.until(`document.querySelector("[data-home]")`), true)
    await page.read(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", bubbles: true })); true`)
    assert.equal(await page.until(`location.hash.includes("/board") && document.querySelector("h1")?.textContent === "Board"`), true)
    const label = await page.read(`document.querySelector("[data-slot='new'] button")?.getAttribute("aria-label")`) as string
    assert.equal(label, "New task")
  } finally {
    await page.close()
    await web.close()
  }
})

test("a card or record hash keeps the Board on screen", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const store = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  const filed = store.file({ kind: "task", title: "Stay on board", body: "Testing task" }, "owner")
  store.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
  const page = await openChrome(browser)
  const boardUp = `[...document.querySelectorAll("[role='tab']")].some((el) => (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-selected") === "selected") && (el.textContent || "").trim() === "Board") && (document.querySelector("[data-testid='card-detail']")?.innerText || "").includes(${JSON.stringify(filed.id)})`
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board&card=${encodeURIComponent(filed.id)}` })
    assert.equal(await page.until(boardUp), true)
    await page.read(`location.hash = ${JSON.stringify(`record=${filed.id}`)}; true`)
    assert.equal(await page.until(boardUp), true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("rejected inbox files open Needs me from the Agents popover and Retry and Dismiss update the list", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const rejected = join(boardDir, "inbox", "rejected")
  mkdirSync(rejected, { recursive: true })
  const dismissId = "aaaaaaaaaaaaaaaa"
  const retryId = "bbbbbbbbbbbbbbbb"
  const writeRejected = (id: string, action: string) => {
    writeFileSync(join(rejected, `20260601T120000000Z-${id}.json`), JSON.stringify({
      version: 1, id, created_at: "2026-06-01T12:00:00.000Z", by: { user: "u" },
      action, args: { id: "S-1" }, error: { code: "stale_approval", message: "The card changed.", next: "Open it again." },
    }) + "\n")
  }
  writeRejected(dismissId, "approve")
  writeRejected(retryId, "requeue")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const lock = acquireLock(join(boardDir, "log"))
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("[data-status]")?.tagName === "BUTTON"`), true)
    assert.equal(String(await page.read(`document.querySelector("[data-status]")?.textContent || ""`)).includes("rejected"), false)
    await page.read(`document.querySelector("[data-status]").click(); true`)
    assert.equal(await page.until(`(document.querySelector("[data-agents-pop] .ap-strip")?.textContent || "").includes("rejected inbox file")`), true)
    await page.read(`document.querySelector("[data-agents-pop] .ap-strip").click(); true`)
    assert.equal(await page.until(`location.hash.includes("/needs") && (document.querySelector("[data-rejected-files]")?.innerText || "").includes("The card changed.")`), true)
    const text = String(await page.read(`document.querySelector("[data-rejected-files]")?.innerText || ""`) ?? "")
    assert.match(text, /Rejected inbox files/)
    assert.match(text, /approve/)
    assert.match(text, /S-1/)
    assert.match(text, /Open it again/)
    assert.match(text, /\.board\/inbox\/rejected\//)
    await page.read(`(() => { const row = [...document.querySelectorAll("[data-rejected-files] li")].find((item) => item.innerText.includes("approve")); row.querySelector("[aria-label='Dismiss']").click(); return true })()`)
    assert.equal(await page.until(`!(document.querySelector("[data-rejected-files]")?.innerText || "").includes("approve")`), true)
    await page.read(`(() => { const row = [...document.querySelectorAll("[data-rejected-files] li")].find((item) => item.innerText.includes("requeue")); row.querySelector("[aria-label='Retry']").click(); return true })()`)
    assert.equal(await page.until(`!document.querySelector("[data-rejected-files]")`), true)
    const waiting = readdirSync(join(boardDir, "inbox")).filter((name) => name.endsWith(".json"))
    assert.equal(waiting.length, 1)
    const queued = JSON.parse(readFileSync(join(boardDir, "inbox", waiting[0]!), "utf8")) as { action: string; error?: unknown }
    assert.equal(queued.action, "requeue")
    assert.equal(queued.error, undefined)
    assert.equal(readdirSync(rejected).some((name) => name.includes(retryId)), false)
  } finally {
    lock?.release()
    await page.close()
    await web.close()
  }
})

test("an agent card opens filtered activity and its timeline link opens the drawer", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(join(project.dir, ".board/log/events.ndjson"), loadConfig(join(project.dir, ".board")))
  const { s } = approvedSpecAndTask({ board } as never)
  const card = board.file({ kind: "task", title: "Build the ledger", cites: [s.id] }, "planner")
  board.claim("builder", A, card.id)
  board.note("runner_started", { role: "builder", session: A.session })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=agents` })
    assert.equal(await page.until(`document.querySelector("[data-agent='builder']")`), true)
    const gap = await page.read(`(() => {
      const kids = [...document.querySelector("[data-agents]").children].filter((node) => node.matches(".metrics, .card"))
      let min = Infinity
      for (let i = 1; i < kids.length; i++) min = Math.min(min, kids[i].getBoundingClientRect().top - kids[i - 1].getBoundingClientRect().bottom)
      return min
    })()`) as number
    assert.ok(gap > 0, String(gap))
    assert.equal(await page.until(`document.querySelector("[data-idle] [data-agent]")`), true)
    await page.read(readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8"))
    const listViolations = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.id === "list").map((item) => item.id + " " + item.nodes.map((node) => node.target.join(" ")).join(" | ")))`) as string[]
    assert.deepEqual(listViolations, [], listViolations?.join("; "))
    const idleRole = String(await page.read(`document.querySelector("[data-idle] [data-agent]").getAttribute("data-agent")`) ?? "")
    await page.read(`(() => {
      const row = document.querySelector("[data-idle] [data-agent='" + ${JSON.stringify(idleRole)} + "']")
      const target = row.querySelector("button, a")
      target.focus()
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      return true
    })()`)
    assert.equal(await page.until(`location.hash.includes("/activity") && location.hash.includes(${JSON.stringify("q=" + idleRole)})`), true)
    await page.read(`location.hash = "#/agents"; true`)
    assert.equal(await page.until(`document.querySelector("[data-idle] [data-agent='${idleRole}'] button, [data-idle] [data-agent='${idleRole}'] a")`), true)
    await page.read(`document.querySelector("[data-idle] [data-agent='${idleRole}'] button, [data-idle] [data-agent='${idleRole}'] a").click(); true`)
    assert.equal(await page.until(`location.hash.includes("/activity") && location.hash.includes("q=${idleRole}")`), true)
    await page.read(`location.hash = "#/agents"; true`)
    assert.equal(await page.until(`document.querySelector("[data-agent='builder']")`), true)
    await page.read(`(() => {
      const card = document.querySelector("[data-agent='builder']")
      card.focus()
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      return true
    })()`)
    assert.equal(await page.until(`location.hash.includes("/activity") && location.hash.includes("q=builder") && document.querySelector("input[aria-label='Filter by role, card or tag']")?.value === "builder"`), true)
    await page.read(`location.hash = "#/agents"; true`)
    assert.equal(await page.until(`document.querySelector("[data-agent='builder'] a")`), true)
    await page.read(`document.querySelector("[data-agent='builder'] a").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".drawer"))`), true)
    const hash = String(await page.read(`location.hash`) ?? "")
    assert.equal(hash.includes("/activity"), false)
  } finally {
    await page.close()
    await web.close()
  }
})

test("styles ready waits until finite animations and transitions finish", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: "about:blank" })
    assert.equal(await page.until(`document.body`), true)
    await page.read(`(() => {
      const style = document.createElement("style")
      style.textContent = "@keyframes fade { from { opacity: 0 } to { opacity: 1 } } #fade { animation: fade 500ms linear forwards } #spin { animation: fade 500ms linear infinite }"
      document.head.append(style)
      const fade = document.createElement("p")
      fade.id = "fade"
      fade.textContent = "fade"
      const spin = document.createElement("p")
      spin.id = "spin"
      spin.textContent = "spin"
      document.body.append(fade, spin)
      fade.style.transition = "color 400ms linear"
      fade.style.color = "rgb(0, 0, 0)"
      return true
    })()`)
    assert.equal(await page.until(`document.getAnimations().some((anim) => anim.playState === "running" && anim.effect && anim.effect.getTiming && anim.effect.getTiming().iterations !== Infinity)`), true)
    const started = Date.now()
    await page.read(stylesReadySource)
    const elapsed = Date.now() - started
    const state = await page.read(`(() => {
      const finite = document.getAnimations().filter((anim) => !(anim.effect && anim.effect.getTiming && anim.effect.getTiming().iterations === Infinity))
      return { finiteRunning: finite.some((anim) => anim.playState === "running"), infinite: document.getAnimations().some((anim) => anim.playState === "running") }
    })()`) as { finiteRunning: boolean; infinite: boolean }
    assert.equal(state.finiteRunning, false)
    assert.equal(state.infinite, true)
    assert.ok(elapsed >= 300 && elapsed < 1500, `elapsed ${elapsed}`)
  } finally {
    await page.close()
  }
})
