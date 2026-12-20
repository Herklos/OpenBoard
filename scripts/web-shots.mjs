import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig } from "../src/config.ts"
import { deposit, pendingHash } from "../src/inbox.ts"
import { acquireLock } from "../src/lock.ts"
import { Board, stepLabel } from "../src/store.ts"
import { SHOT_DRAWER_SIZES, SHOT_DRAWER_STATES, SHOT_HOME, SHOT_HOME_SIZES, SHOT_NEED_STATES, SHOT_OVERLAYS, SHOT_SCREENS, SHOT_SIZES, SHOT_THEMES } from "../src/web/shot-plan.ts"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const axeSource = readFileSync(join(root, "node_modules/axe-core/axe.min.js"), "utf8")
const shots = process.env.SHOTS || mkdtempSync(join(tmpdir(), "ob-web-shots-"))
console.log(shots)
const sizes = SHOT_SIZES.map((row) => [...row])
const schemes = [...SHOT_THEMES]
const probeSize = [360, 780]
const screens = SHOT_SCREENS.map((row) => [...row])
const needStates = [...SHOT_NEED_STATES]
const overlays = [...SHOT_OVERLAYS]

function findChrome() {
  const candidates = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean)
  return candidates.find((path) => existsSync(path))
}

function cli(dir, args) {
  const child = spawn(process.execPath, [join(root, "src/main.ts"), ...args], { cwd: dir })
  return new Promise((resolve) => child.on("exit", resolve))
}

function clearInbox(boardDir) {
  const inbox = join(boardDir, "inbox")
  mkdirSync(join(inbox, "rejected"), { recursive: true })
  mkdirSync(join(inbox, "done"), { recursive: true })
  for (const name of readdirSync(inbox)) {
    if (name.endsWith(".json")) rmSync(join(inbox, name), { force: true })
  }
  for (const bucket of ["rejected", "done"]) {
    for (const name of readdirSync(join(inbox, bucket))) {
      if (name.endsWith(".json")) rmSync(join(inbox, bucket, name), { force: true })
    }
  }
}

function dropLock(boardDir) {
  try { unlinkSync(join(boardDir, "log", ".lock")) } catch { /* none */ }
}

function seedRefused(boardDir, needsId) {
  const name = `20260101T120000000Z-${"a".repeat(16)}.json`
  writeFileSync(join(boardDir, "inbox", "rejected", name), `${JSON.stringify({
    version: 1,
    id: "a".repeat(16),
    created_at: new Date().toISOString(),
    by: { user: "shots" },
    action: "approve",
    args: { id: needsId },
    error: { code: "stale_approval", message: "changed after it was shown" },
  })}\n`)
}

async function fill(dir) {
  if (await cli(dir, ["init"]) !== 0) throw new Error("init failed")
  if (await cli(dir, ["domain", "install", "projects"]) !== 0) throw new Error("domain projects failed")
  if (await cli(dir, ["domain", "install", "growth"]) !== 0) throw new Error("domain growth failed")
  if (await cli(dir, ["domain", "install", "ops"]) !== 0) throw new Error("domain ops failed")
  writeFileSync(join(dir, ".board/workflows/fail-task.yaml"), "name: fail-task\napplies_to: task\nflow:\n  - step: builder.implement\n  - step: reviewer.verify\n    max_loops: 1\n    on_exhausted: fail\n")
  const board = Board.open(join(dir, ".board/log/events.ndjson"), loadConfig(join(dir, ".board")))
  const plan = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
  const spec = board.file({ kind: "spec_row", title: "Visible work" }, "planner")
  board.claim("planner", plan)
  board.submit(plan.session, spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" })
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" })
  const cite = [spec.id]
  const file = (title, extra = {}) => board.file({ kind: "task", title, cites: cite, workflow: "coding-task", ...extra }, "planner")
  const pass = { evidence: { check: "npm test", exit_code: 0 } }
  const progress = file("Paint the columns")
  board.claim("builder", { session: "s-prog", model: "openai/gpt-6.2-sol", agent: "builder" })
  const review = file("Check the contrast")
  board.claim("builder", { session: "s-revb", model: "openai/gpt-6.2-sol", agent: "builder" })
  board.submit("s-revb", review.id, pass)
  board.claim("reviewer", { session: "s-rev", model: "anthropic/claude-opus-5-5", agent: "reviewer" })
  const done = file("Ship the tokens")
  board.claim("builder", { session: "s-doneb", model: "openai/gpt-6.2-sol", agent: "builder" })
  board.submit("s-doneb", done.id, pass)
  board.claim("reviewer", { session: "s-done", model: "anthropic/claude-opus-5-5", agent: "reviewer" })
  board.verify("s-done", done.id, { verdict: "accept" })
  const needs = file("Decide the empty copy")
  board.claim("builder", { session: "s-need", model: "openai/gpt-6.2-sol", agent: "builder" })
  board.requestApproval("s-need", needs.id, "The empty board needs a sentence.")
  const held = file("Hold the remote font")
  board.claim("builder", { session: "s-heldb", model: "openai/gpt-6.2-sol", agent: "builder" })
  board.submit("s-heldb", held.id, pass)
  board.claim("reviewer", { session: "s-held", model: "anthropic/claude-opus-5-5", agent: "reviewer" })
  board.verify("s-held", held.id, { verdict: "blocked", reason: "no remote font" })
  const failed = file("Exhaust the loop", { workflow: "fail-task" })
  board.claim("builder", { session: "s-failb", model: "openai/gpt-6.2-sol", agent: "builder" })
  board.submit("s-failb", failed.id, pass)
  board.claim("reviewer", { session: "s-fail", model: "anthropic/claude-opus-5-5", agent: "reviewer" })
  board.verify("s-fail", failed.id, { verdict: "reject", reason: "the check failed" })
  file("Write the page shell")
  file("Separate the title from the meta")
  file(`<img src=x onerror=alert(1)>${"A".repeat(80)}`)
  file("Keep the token in the fragment")
  const blocker = file("Land the build warning")
  file("Wait for the build warning", { dependsOn: [blocker.id] })
  void progress
  board.file({ kind: "roadmap_phase", title: "Web", workflow: "roadmap-change" }, "roadmapper")
  board.file({ kind: "release", title: "0.1.0", workflow: "release-initial" }, "releaser")
  board.note("runner_stopped", { role: "builder", outcome: "failed", session: "s-old", cause: { kind: "tests_failed", message: "npm test exited 1" } })
  board.note("runner_suspended", { role: "builder", failures: 3, until: new Date(Date.now() + 3600_000).toISOString(), level: 1, cause: { kind: "tests_failed", message: "npm test exited 1" }, fingerprint: { config: "demo", model: "demo" } })
  board.file({ kind: "decision", title: "Ship the palette", workflow: "decision-record" }, "owner")
  board.submit("s-split", spec.id, { summary: "Filed the implementation tasks" })
  const approval = board.file({ kind: "spec_row", title: "Approve the release copy" }, "planner")
  board.claim("planner", { ...plan, session: "s-gate-plan" }, approval.id)
  board.submit("s-gate-plan", approval.id, { summary: "Ready for approval" })
  board.claim("reviewer", { session: "s-gate-review", model: "openai/gpt-6.2-sol", agent: "reviewer" }, approval.id)
  const record = board.verify("s-gate-review", approval.id, { verdict: "accept" })
  const seen = {
    phase: record.run.phase,
    step: stepLabel(record.flow[record.run.pos]) ?? "",
    pendingHash: pendingHash(record),
  }
  const needsId = approval.id
  board.close()
  return { needsId, seen, drawerIds: { blocked: held.id, running: progress.id, review: needs.id, done: done.id } }
}

const dir = mkdtempSync(join(tmpdir(), "ob-shots-"))
const boardDir = join(dir, ".board")
const fixture = await fill(dir).catch((error) => {
  console.error(`fixture: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})

const web = spawn(process.execPath, [join(root, "src/main.ts"), "web", "--port", "0"], { cwd: dir })
let out = ""
web.stdout.setEncoding("utf8")
web.stderr.setEncoding("utf8")
web.stdout.on("data", (chunk) => { out += chunk })
web.stderr.on("data", (chunk) => { out += chunk })
const started = Date.now()
while (!/#t=/.test(out) && Date.now() - started < 8000) await new Promise((resolve) => setTimeout(resolve, 30))
const match = out.match(/http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]{22}/)
if (!match) {
  console.error(out)
  web.kill("SIGTERM")
  process.exit(1)
}
const page = `${match[0].replace("/#", "/legacy#")}&debug=layout&scheme=light&screen=needs`
function redactHref(href) {
  return href.replace(/([?#&])(t|token)=[^&#]*/g, "$1$2=<redacted>")
}
let tokenStillInBar = false
let initialTitleMissing = false
const browser = findChrome()
if (!browser) {
  console.log("no Chrome or Chromium found; screenshots skipped")
  web.kill("SIGTERM")
  process.exit(0)
}
if (process.env.SHOTS) mkdirSync(shots, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), "ob-chrome-"))
const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
let debug = ""
chrome.stderr.setEncoding("utf8")
chrome.stderr.on("data", (chunk) => { debug += chunk })
const debugStart = Date.now()
while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - debugStart < 8000) await new Promise((resolve) => setTimeout(resolve, 30))
const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
if (!port) {
  console.error("chrome started without a debug port")
  chrome.kill("SIGTERM")
  web.kill("SIGTERM")
  process.exit(1)
}
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
if (!target) {
  console.error("chrome started without a page target")
  chrome.kill("SIGTERM")
  web.kill("SIGTERM")
  process.exit(1)
}
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) })
let seq = 0
const pending = new Map()
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data)
  const done = pending.get(message.id)
  if (done) { pending.delete(message.id); done(message) }
})
const send = (method, params) => new Promise((resolve) => {
  const id = ++seq
  pending.set(id, resolve)
  ws.send(JSON.stringify({ id, method, params }))
})
await send("Runtime.enable")
await send("Page.enable")
const read = async (expression) => {
  const message = await send("Runtime.evaluate", { expression, returnByValue: true })
  return message.result?.result?.value
}
await send("Page.navigate", { url: page })
const bootUntil = Date.now() + 8000
let href = ""
let bootHeading = ""
while (Date.now() < bootUntil) {
  href = String(await read("location.href") ?? "")
  bootHeading = String(await read("document.querySelector('h1')?.textContent || ''") ?? "")
  if ((bootHeading.includes("Home") || bootHeading.includes("Needs me")) && !href.includes("token=") && !/#t=/.test(href)) break
  await new Promise((resolve) => setTimeout(resolve, 100))
}
console.log(`browser href ${redactHref(href)}`)
console.log(`browser h1 ${bootHeading}`)
if (!bootHeading.includes("Home") && !bootHeading.includes("Needs me")) {
  console.log("initial title is not Home")
  initialTitleMissing = true
}
if (/(?:^|[?#&])(?:t|token)=/.test(href)) {
  console.log("token still in address bar")
  tokenStillInBar = true
}
const results = []
let shotFailed = false
const verdictOf = (probe, width) => !probe ? "not measured" : probe.innerWidth === width && probe.scrollWidth <= probe.innerWidth && probe.smallTargets.length === 0 && probe.overflowing.length === 0 ? "ok" : "fail"

async function waitTheme(width, scheme) {
  const sized = Date.now() + 8000
  let inner = 0
  while (Date.now() < sized) {
    inner = Number(await read("window.innerWidth") ?? 0)
    const got = String(await read("document.documentElement.dataset.theme || ''") ?? "")
    if (inner === width && got === scheme) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return inner
}

async function axeViolations() {
  if (!await read("typeof axe !== 'undefined'")) await read(axeSource)
  const message = await send("Runtime.evaluate", {
    expression: `axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`,
    awaitPromise: true,
    returnByValue: true,
  })
  const value = message.result?.result?.value
  return Array.isArray(value) ? value : ["axe did not run"]
}

async function capturePng(name, width, height, scheme) {
  const violations = await axeViolations()
  if (violations.length) {
    shotFailed = true
    console.log(`axe ${name} ${width}x${height}-${scheme} ${violations.join("; ")}`)
  }
  const shot = await send("Page.captureScreenshot", { format: "png" })
  const file = join(shots, `${name}-${width}x${height}-${scheme}.png`)
  writeFileSync(file, Buffer.from(shot.result.data, "base64"))
  return file
}

async function gotoNeeds(width) {
  const until = Date.now() + 8000
  let heading = ""
  while (Date.now() < until) {
    const inner = Number(await read("window.innerWidth") ?? 0)
    await read(`location.hash = "screen=needs"`)
    heading = String(await read("document.querySelector('h1')?.textContent || ''") ?? "")
    if (heading.includes("Needs me") && inner === width) break
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return heading
}

async function closeOverlays() {
  await read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`)
  await read(`document.querySelector('[data-back]')?.click()`)
  await read(`document.querySelector('[data-compose-close]')?.click()`)
  await read(`(() => { const d = document.querySelector('#composer'); if (d?.open && typeof d.close === 'function') d.close(); const detail = document.querySelector('#detail'); if (detail && !detail.hasAttribute('hidden')) { detail.innerHTML = ''; detail.setAttribute('hidden', ''); detail.removeAttribute('aria-modal'); detail.removeAttribute('role') } })()`)
  const until = Date.now() + 4000
  while (Date.now() < until) {
    const open = Boolean(await read(`!!(document.querySelector('#composer')?.open || (document.querySelector('#detail') && !document.querySelector('#detail').hasAttribute('hidden')))`))
    if (!open) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function refreshProbe() {
  await new Promise((resolve) => setTimeout(resolve, 200))
  await read(`(() => {
    const probeEl = document.querySelector('#layout-probe')
    if (!probeEl) return
    const overflowing = []
    const smallTargets = []
    const insideScroll = (el) => {
      let node = el.parentElement
      while (node) {
        const computed = getComputedStyle(node)
        if (/(auto|scroll)/.test(computed.overflowX) || /(auto|scroll)/.test(computed.overflowY)) {
          const rect = node.getBoundingClientRect()
          if (rect.left >= -1 && rect.right <= window.innerWidth + 1) return true
        }
        node = node.parentElement
      }
      return false
    }
    const selectorOf = (el) => {
      const id = el.id ? '#' + el.id : ''
      const cls = [...el.classList].slice(0, 2).map((name) => '.' + name).join('')
      return el.tagName.toLowerCase() + id + cls
    }
    document.querySelectorAll('body *').forEach((el) => {
      if (el.id === 'layout-probe' || el.closest('#layout-probe') || el.closest('[hidden]')) return
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && (rect.left < -1 || rect.right > window.innerWidth + 1) && !insideScroll(el) && overflowing.length < 20) overflowing.push(selectorOf(el))
    })
    const minTarget = matchMedia('(pointer: coarse)').matches ? 44 : 40
    document.querySelectorAll('nav button, button, summary, .chip').forEach((el) => {
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return
      if ((el.offsetWidth > 0 && el.offsetWidth < minTarget) || (el.offsetHeight > 0 && el.offsetHeight < minTarget)) {
        if (smallTargets.length < 20) smallTargets.push(selectorOf(el))
      }
    })
    probeEl.textContent = JSON.stringify({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      overflowing,
      smallTargets,
    })
  })()`)
}

for (const scheme of schemes) {
  await read(`location.hash = ${JSON.stringify(`debug=layout&scheme=${scheme}`)}`)
  for (const [width, height] of [probeSize, ...sizes]) {
    const capture = sizes.some(([w, h]) => w === width && h === height)
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 720 })
    await send("Page.reload", {})
    await waitTheme(width, scheme)
    if (!capture) {
      const probeUntil = Date.now() + 8000
      let probeText = ""
      while (Date.now() < probeUntil) {
        await read(`location.hash = "screen=needs"`)
        const heading = String(await read("document.querySelector('h1')?.textContent || ''") ?? "")
        probeText = String(await read("document.querySelector('#layout-probe')?.textContent || ''") ?? "")
        if (heading.includes("Needs me") && probeText) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      let probe = null
      try { probe = probeText ? JSON.parse(probeText) : null } catch { probe = null }
      const verdict = verdictOf(probe, width)
      if (verdict !== "ok") shotFailed = true
      console.log(`probe ${scheme} ${width}x${height} ${verdict}`)
      continue
    }
    for (const [name, label] of screens) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 720 })
      const until = Date.now() + 8000
      let heading = ""
      let inner = 0
      const route = name === "board" || name === "tasks" || name === "specs"
        ? `domain=engineering&dscreen=${name}`
        : `screen=${name}`
      await read(`location.hash = ${JSON.stringify(`debug=layout&scheme=${scheme}&${route}`)}`)
      const headingSelector = "h1"
      const expected = label
      let ready = false
      while (Date.now() < until) {
        inner = Number(await read("window.innerWidth") ?? 0)
        if (name === "activity") await read(`document.querySelector('[data-activity-filter="all"][aria-pressed="false"]')?.click()`)
        heading = String(await read(`document.querySelector(${JSON.stringify(headingSelector)})?.textContent || ''`) ?? "")
        ready = heading.includes(expected) && inner === width
        if (ready) break
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      if (!ready) shotFailed = true
      const probeText = String(await read("document.querySelector('#layout-probe')?.textContent || ''") ?? "")
      let probe = null
      try { probe = probeText ? JSON.parse(probeText) : null } catch { probe = null }
      const file = await capturePng(name, width, height, scheme)
      const verdict = verdictOf(probe, width)
      if (verdict !== "ok") shotFailed = true
      results.push({ file, width, scheme, heading, verdict, probe })
      console.log(`${file} ${verdict} ${heading}`)
      if (name === "agents") await read(`document.querySelector('[aria-label="Close"]')?.click()`)
    }

    await gotoNeeds(width)
    await closeOverlays()
    await read(`document.querySelector('.bcard, [data-row]')?.click()`)
    const drawerUntil = Date.now() + 8000
    let drawerOpen = false
    while (Date.now() < drawerUntil) {
      drawerOpen = Boolean(await read(`!!document.querySelector('.drawer')`))
      if (drawerOpen) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!drawerOpen) shotFailed = true
    await refreshProbe()
    {
      const probeText = String(await read("document.querySelector('#layout-probe')?.textContent || ''") ?? "")
      let probe = null
      try { probe = probeText ? JSON.parse(probeText) : null } catch { probe = null }
      const file = await capturePng(overlays[0], width, height, scheme)
      const verdict = verdictOf(probe, width)
      if (verdict !== "ok") shotFailed = true
      results.push({ file, width, scheme, heading: overlays[0], verdict, probe })
      console.log(`${file} ${verdict} ${overlays[0]}`)
    }
    await closeOverlays()

    await read(`document.querySelector('[data-slot="new"] button')?.click()`)
    const composerUntil = Date.now() + 8000
    let composerOpen = false
    while (Date.now() < composerUntil) {
      composerOpen = Boolean(await read(`!!document.querySelector('[data-composer]')`))
      if (composerOpen) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!composerOpen) shotFailed = true
    await refreshProbe()
    {
      const probeText = String(await read("document.querySelector('#layout-probe')?.textContent || ''") ?? "")
      let probe = null
      try { probe = probeText ? JSON.parse(probeText) : null } catch { probe = null }
      const file = await capturePng("composer", width, height, scheme)
      const verdict = verdictOf(probe, width)
      if (verdict !== "ok") shotFailed = true
      results.push({ file, width, scheme, heading: "composer", verdict, probe })
      console.log(`${file} ${verdict} composer`)
    }
    await closeOverlays()
    await read(`location.hash = ${JSON.stringify(`screen=states&scheme=${scheme}`)}`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    await refreshProbe()
    {
      const file = await capturePng("states", width, height, scheme)
      results.push({ file, width, scheme, heading: "states" })
      console.log(`${file} states`)
    }
    await read(`document.querySelector('[data-slot="search"] button')?.click()`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    await refreshProbe()
    {
      const file = await capturePng("search", width, height, scheme)
      results.push({ file, width, scheme, heading: "search" })
      console.log(`${file} search`)
    }
    await closeOverlays()
  }
}

let writerLock = null
for (const scheme of schemes) {
  for (const [width, height] of sizes) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 720 })
    await read(`location.hash = ${JSON.stringify(`debug=layout&scheme=${scheme}`)}`)

    for (const state of needStates) {
      clearInbox(boardDir)
      if (writerLock) { try { writerLock.release() } catch { /* already */ } writerLock = null }
      dropLock(boardDir)

      if (state === "queued") {
        writerLock = acquireLock(join(boardDir, "log"))
        deposit(boardDir, "approve", { id: fixture.needsId }, fixture.seen, new Date(), "web")
      } else if (state === "stalled") {
        deposit(boardDir, "approve", { id: fixture.needsId }, fixture.seen, new Date(), "web")
      } else if (state === "refused") {
        seedRefused(boardDir, fixture.needsId)
      }

      await send("Page.reload", {})
      await waitTheme(width, scheme)
      await gotoNeeds(width)
      await closeOverlays()

      const readyUntil = Date.now() + 8000
      let ready = false
      while (Date.now() < readyUntil) {
        if (state === "queued") {
          ready = Boolean(await read(`!!document.querySelector('.card.is-queued') && !document.querySelector('.card.is-stalled')`))
        } else if (state === "stalled") {
          ready = Boolean(await read(`!!document.querySelector('.card.is-stalled')`))
        } else if (state === "refused") {
          ready = Boolean(await read(`!!document.querySelector('.refused, [role="alert"]')`))
        } else {
          ready = Boolean(await read(`!!document.querySelector('[data-act="reject"]')`))
        }
        if (ready) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }

      if (!ready && state !== "reject-validation") shotFailed = true

      await refreshProbe()
      const probeText = String(await read("document.querySelector('#layout-probe')?.textContent || ''") ?? "")
      let probe = null
      try { probe = probeText ? JSON.parse(probeText) : null } catch { probe = null }
      if (state === "reject-validation") {
        await read(`(() => {
          const detail = document.querySelector('#detail')
          if (detail && !detail.hasAttribute('hidden')) document.querySelector('[data-back]')?.click()
          for (const note of document.querySelectorAll('#app textarea[data-note]')) {
            note.value = ''
            note.dispatchEvent(new Event('input', { bubbles: true }))
          }
          document.querySelector('#app [data-act="reject"]')?.click()
        })()`)
        const shown = Boolean(await read(`!!document.querySelector('#app [data-note-error]:not([hidden])') && !!document.querySelector('#app textarea[data-note][aria-invalid="true"]')`))
        if (!shown) shotFailed = true
      }
      const file = await capturePng(state, width, height, scheme)
      const verdict = verdictOf(probe, width)
      if (verdict !== "ok") shotFailed = true
      results.push({ file, width, scheme, heading: state, verdict, probe })
      console.log(`${file} ${verdict} ${state}`)
    }
  }
}

const homeStates = [...SHOT_HOME]
for (const scheme of schemes) {
  for (const [width, height] of SHOT_HOME_SIZES) {
    const at = new Date()
    const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`
    const activityFile = join(boardDir, "state", "activity", `${day}.ndjson`)
    rmSync(activityFile, { force: true })
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 720 })
    await read(`location.hash = ${JSON.stringify(`debug=layout&scheme=${scheme}`)}`)
    await send("Page.reload", {})
    await waitTheme(width, scheme)
    const openHome = async () => {
      const until = Date.now() + 8000
      let heading = ""
      while (Date.now() < until) {
        const inner = Number(await read("window.innerWidth") ?? 0)
        await read(`document.querySelector('[data-screen="home"]')?.click()`)
        heading = String(await read("document.querySelector('h1')?.textContent || ''") ?? "")
        if (heading.includes("Home") && inner === width) break
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      return heading
    }
    if (!(await openHome()).includes("Home")) shotFailed = true
    await refreshProbe()
    const idleProbeText = String(await read("document.querySelector('#layout-probe')?.textContent || ''") ?? "")
    let idleProbe = null
    try { idleProbe = idleProbeText ? JSON.parse(idleProbeText) : null } catch { idleProbe = null }
    const idleVerdict = verdictOf(idleProbe, width)
    if (idleVerdict !== "ok") shotFailed = true
    const idleFile = await capturePng(`home-${homeStates[0]}`, width, height, scheme)
    results.push({ file: idleFile, width, scheme, heading: "Home", verdict: idleVerdict, probe: idleProbe })
    console.log(`${idleFile} home ${homeStates[0]} ${idleVerdict}`)
    mkdirSync(join(boardDir, "state", "activity"), { recursive: true })
    const stamp = new Date().toISOString()
    writeFileSync(activityFile, [
      { ts: stamp, session: "s-shot", role: "builder", type: "start", model: "xai/grok-4.7" },
      { ts: stamp, session: "s-shot", role: "builder", type: "claim", card: "T-1", step: "implement" },
      { ts: stamp, session: "s-shot", role: "builder", type: "tool", tool: "bash", target: "npm test" },
    ].map((line) => JSON.stringify(line)).join("\n") + "\n")
    await send("Page.reload", {})
    await waitTheme(width, scheme)
    await openHome()
    const readyUntil = Date.now() + 8000
    let ready = false
    while (Date.now() < readyUntil) {
      ready = Boolean(await read(`!!document.querySelector(".work-live")`))
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!ready) shotFailed = true
    await refreshProbe()
    const runningProbeText = String(await read("document.querySelector('#layout-probe')?.textContent || ''") ?? "")
    let runningProbe = null
    try { runningProbe = runningProbeText ? JSON.parse(runningProbeText) : null } catch { runningProbe = null }
    const runningVerdict = !ready ? "fail" : verdictOf(runningProbe, width)
    if (runningVerdict !== "ok") shotFailed = true
    const runningFile = await capturePng(`home-${homeStates[1]}`, width, height, scheme)
    results.push({ file: runningFile, width, scheme, heading: "Home", verdict: runningVerdict, probe: runningProbe })
    console.log(`${runningFile} home ${homeStates[1]} ${runningVerdict}`)
    rmSync(activityFile, { force: true })
  }
}

for (const scheme of schemes) {
  for (const [width, height] of SHOT_DRAWER_SIZES) {
    for (const state of SHOT_DRAWER_STATES) {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 480 })
      await read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(scheme)}); document.documentElement.dataset.theme = ${JSON.stringify(scheme)}; true`)
      await read(`location.hash = ${JSON.stringify(`debug=layout&scheme=${scheme}&card=${fixture.drawerIds[state]}`)}`)
      const until = Date.now() + 8000
      let open = false
      while (Date.now() < until) {
        open = Boolean(await read(`!!document.querySelector(".drawer-title")`))
        if (open) break
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (!open) shotFailed = true
      const fixed = Boolean(await read(`(() => {
        const head = document.querySelector(".drawer-head")
        const foot = document.querySelector(".drawer-foot")
        const body = document.querySelector(".drawer-body")
        if (!head || !foot || !body) return false
        const headTop = head.getBoundingClientRect().top
        const footTop = foot.getBoundingClientRect().top
        body.scrollTop = 200
        const still = head.getBoundingClientRect().top === headTop && foot.getBoundingClientRect().top === footTop
        body.scrollTop = 0
        return still && footTop > headTop
      })()`))
      if (!fixed) shotFailed = true
      await refreshProbe()
      const file = await capturePng(`drawer-${state}`, width, height, scheme)
      results.push({ file, width, scheme, heading: state })
      console.log(`${file} drawer ${state} ${fixed ? "fixed" : "scroll"}`)
    }
  }
}

if (writerLock) { try { writerLock.release() } catch { /* ignore */ } }

console.log(JSON.stringify(results.map(({ file, width, verdict, probe }) => ({ file, width, verdict, scrollWidth: probe?.scrollWidth, innerWidth: probe?.innerWidth, overflowing: probe?.overflowing, smallTargets: probe?.smallTargets })), null, 2))
ws.close()
chrome.kill("SIGTERM")
web.kill("SIGTERM")
try { rmSync(profile, { recursive: true, force: true }) } catch { /* chrome may still be flushing the profile */ }
if (tokenStillInBar || initialTitleMissing || shotFailed) process.exit(1)
