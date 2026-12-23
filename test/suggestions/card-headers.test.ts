import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { attachChromePage, findChrome, tmpProject, waitFor } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "web-card-headers")
  const ws = new WebSocket(page.webSocketDebuggerUrl)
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
  return { send, read, close: async () => { ws.close(); await page.close() } }
}

type Page = Awaited<ReturnType<typeof openChrome>>

async function show(page: Page, url: string, theme: "dark" | "light", ready: string) {
  await page.send("Page.navigate", { url })
  const ok = await waitFor(async () => {
    await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    return (await page.read(`document.documentElement.dataset.theme === ${JSON.stringify(theme)} && Boolean(${ready})`)) === true
  }, { timeout: 30_000, interval: 80 })
  assert.equal(ok, true, `not ready: ${ready}`)
}

const inspect = (card: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(card)})
  if (!el) return { missing: "card" }
  const head = el.querySelector(":scope > .card-head")
  if (!head) return { missing: "card-head" }
  const kids = [...head.children]
  const h2 = head.querySelector(":scope > h2")
  const actions = head.querySelector(":scope > .card-actions")
  const status = head.querySelector(":scope > .scan-status")
  const box = (node) => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } }
  const buttons = actions ? [...actions.querySelectorAll("button")].map((b) => {
    const svg = b.querySelector("svg")
    const art = svg ? svg.querySelectorAll("path, circle, line, polyline, rect, polygon").length : 0
    return { label: b.getAttribute("aria-label"), cls: b.className, svg: b.querySelectorAll("svg").length, art, ...box(b) }
  }) : []
  const bg = actions ? [...actions.querySelectorAll("button")].map((b) => getComputedStyle(b).backgroundColor + "|" + getComputedStyle(b).borderTopColor) : []
  return {
    first: kids[0] === h2 ? "h2" : kids[0]?.className,
    absolute: [...el.querySelectorAll("*")].some((n) => getComputedStyle(n).position === "absolute" && n.closest(".card-head")),
    scanBar: Boolean(el.querySelector(".scan-bar")),
    head: box(head), h2: h2 ? box(h2) : null, actions: actions ? box(actions) : null, status: status ? { ...box(status), text: status.innerText, tone: status.dataset.tone, live: status.getAttribute("aria-live"), dot: Boolean(status.querySelector(".scan-dot")) } : null,
    buttons, bg, card: box(el),
  }
})()`

type Info = {
  missing?: string; first?: string; absolute?: boolean; scanBar?: boolean
  head: { left: number; right: number; top: number; bottom: number }
  h2: { left: number; right: number; top: number; bottom: number } | null
  actions: { left: number; right: number; top: number; bottom: number; width: number } | null
  status: { top: number; text: string; tone?: string; live: string | null; dot: boolean } | null
  buttons: { label: string; cls: string; svg: number; art: number; left: number; right: number; top: number; height: number }[]
  bg: string[]; card: { left: number; right: number }
}

test("card headers group actions on the right with secondary and accent buttons", { skip: skip(findChrome(), process.env), timeout: 240_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const base = `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`
  const axe = async () => {
    await page.read(axeSource)
    return await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
  }
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await show(page, `${base}&v=${theme}-${width}`, theme, `document.querySelector(".rules .card-actions") && document.querySelector(".context-form .card-actions")`)
        const rules = await page.read(inspect(".rules")) as Info
        const context = await page.read(inspect(".context-form")) as Info
        const where = `${theme} ${width}`
        for (const [name, info] of [["rules", rules], ["context", context]] as const) {
          assert.equal(info.missing, undefined, `${name} ${where}: ${info.missing}`)
          assert.equal(info.first, "h2", `${name} ${where}: title first in header`)
          assert.equal(info.scanBar, false, `${name} ${where}: legacy scan-bar`)
          assert.equal(info.absolute, false, `${name} ${where}: absolute header child`)
          assert.ok(info.actions, `${name} ${where}: actions cluster`)
        }
        assert.deepEqual(rules.buttons.map((b) => b.label), ["Generate more", "Add rule"], where)
        assert.match(rules.buttons[0]!.cls, /\bbtn-secondary\b/, where)
        assert.match(rules.buttons[0]!.cls, /\bbtn-sm\b/, where)
        assert.match(rules.buttons[1]!.cls, /\bbtn-accent\b/, where)
        assert.ok(rules.buttons.every((b) => b.svg === 1 && b.art > 0), `rules icons ${where}`)
        assert.deepEqual(context.buttons.map((b) => b.label), ["Generate from the repo"], where)
        assert.match(context.buttons[0]!.cls, /\bbtn-secondary\b/, where)
        assert.ok(context.buttons[0]!.svg === 1 && context.buttons[0]!.art > 0, `context icon ${where}`)
        const generateButtons = Number(await page.read(`document.querySelectorAll('[aria-label="Generate from the repo"]').length`))
        assert.equal(generateButtons, 1, `single generate control ${where}`)
        assert.notEqual(rules.bg[0], rules.bg[1], `secondary differs from accent ${where}`)
        if (width === 1280) {
          for (const info of [rules, context]) {
            const last = info.buttons.at(-1)!
            assert.ok(info.card.right - last.right < 40, `actions right-aligned ${where}: ${info.card.right - last.right}`)
            assert.ok(info.buttons[0]!.left > info.h2!.right, `actions after title ${where}`)
          }
          assert.ok(rules.buttons[1]!.left - rules.buttons[0]!.right <= 10, `8px gap ${where}`)
        } else {
          assert.ok(rules.buttons[0]!.top >= rules.h2!.bottom - 1, `rules buttons wrap under title ${where}`)
          assert.ok(Math.abs(rules.buttons[0]!.right - rules.buttons[0]!.left - (rules.buttons[1]!.right - rules.buttons[1]!.left)) < 2, `equal halves ${where}`)
          assert.ok(rules.buttons.every((b) => b.height >= 44), `touch height ${where}`)
          const headWidth = context.head.right - context.head.left
          assert.ok(context.buttons[0]!.right - context.buttons[0]!.left > headWidth * 0.9, `context full width ${where}: ${context.buttons[0]!.right - context.buttons[0]!.left} of ${headWidth}`)
          assert.ok(context.buttons[0]!.top >= context.h2!.bottom - 1, `context button wraps under title ${where}`)
          const rulesWidth = rules.head.right - rules.head.left
          assert.ok(rules.buttons[1]!.right - rules.buttons[0]!.left > rulesWidth * 0.9, `rules halves span the row ${where}`)
        }
        assert.deepEqual(await axe(), [], `axe ${where}`)
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("scan start network failure is announced", { skip: skip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await show(page, `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`, "dark", `document.querySelector(".rules button[aria-label='Generate more']")`)
    await page.read(`(() => {
      const orig = window.fetch
      window.fetch = function(input, init) {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input)
        const body = init && typeof init.body === "string" ? init.body : ""
        if (url.includes("/api/action") && body.includes("scan.start")) return Promise.reject(new TypeError("network"))
        return orig.call(this, input, init)
      }
    })()`)
    await page.read(`document.querySelector(".rules button[aria-label='Generate more']").click()`)
    const shown = await waitFor(async () => (await page.read(`document.querySelector(".rules .scan-status")?.innerText || ""`))?.toString().includes("Couldn't save. Try again") === true, { timeout: 10_000, interval: 50 })
    assert.equal(shown, true, "status shows the save error")
    const live = String(await page.read(`document.querySelector("[data-live='polite']")?.textContent || ""`) ?? "")
    assert.equal(live, "Couldn't save. Try again")
  } finally {
    await page.close()
    await web.close()
  }
})

test("a refused scan start replaces an earlier finished status", { skip: skip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const status = `(() => { const s = document.querySelector(".rules .scan-status"); return s ? { text: s.querySelector(".txt")?.textContent || "", tone: s.dataset.tone || "" } : null })()`
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      const orig = window.fetch
      window.fetch = async function(input, init) {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input)
        const body = init && typeof init.body === "string" ? init.body : ""
        if (url.includes("/api/action") && body.includes("scan.start")) return new Response(JSON.stringify({ error: "Scan refused." }), { status: 409, headers: { "content-type": "application/json" } })
        const response = await orig.call(this, input, init)
        if (!url.includes("/api/rules")) return response
        const data = await response.json()
        data.scan = { state: "nothing_new", finishedAt: "2026-12-18T15:27:00.000Z" }
        return new Response(JSON.stringify(data), { status: response.status, headers: { "content-type": "application/json" } })
      }
    })()` })
    await show(page, `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`, "dark", `document.querySelector(".rules button[aria-label='Generate more']")`)
    const before = await waitFor(async () => String((await page.read(`(${status})?.text || ""`))).includes("No new rules to suggest"), { timeout: 10_000, interval: 50 })
    assert.equal(before, true, "status shows the earlier nothing_new line")
    assert.equal((await page.read(`(${status}).tone`) as string), "ok")
    await page.read(`document.querySelector(".rules button[aria-label='Generate more']").click()`)
    const shown = await waitFor(async () => (await page.read(`(${status})?.text || ""`)) === "Scan refused.", { timeout: 10_000, interval: 50 })
    assert.equal(shown, true, `refused start replaces the earlier status: ${JSON.stringify(await page.read(status))}`)
    assert.equal((await page.read(`(${status}).tone`) as string), "danger")
  } finally {
    await page.close()
    await web.close()
  }
})

test("rescan from nothing_new queues immediately and blocks a second POST", { skip: skip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      window.__scanPosts = 0
      const orig = window.fetch
      window.fetch = async function(input, init) {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input)
        const body = init && typeof init.body === "string" ? init.body : ""
        if (url.includes("/api/action") && body.includes("scan.start")) {
          window.__scanPosts += 1
          await new Promise((resolve) => setTimeout(resolve, 400))
          return new Response(JSON.stringify({ requestId: "scan-" + window.__scanPosts }), { status: 202, headers: { "content-type": "application/json" } })
        }
        const response = await orig.call(this, input, init)
        if (!url.includes("/api/rules")) return response
        const data = await response.json()
        data.scan = { state: "nothing_new", finishedAt: "2026-12-18T15:27:00.000Z" }
        return new Response(JSON.stringify(data), { status: response.status, headers: { "content-type": "application/json" } })
      }
    })()` })
    await show(page, `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`, "dark", `document.querySelector(".rules button[aria-label='Generate more']")`)
    const ready = await waitFor(async () => String(await page.read(`document.querySelector(".rules .scan-status .txt")?.textContent || ""`)).includes("No new rules to suggest"), { timeout: 10_000, interval: 50 })
    assert.equal(ready, true, "terminal nothing_new is visible")
    await page.read(`document.querySelector(".rules button[aria-label='Generate more']").click()`)
    const queued = await waitFor(async () => {
      const label = String(await page.read(`document.querySelector(".rules .card-actions button")?.getAttribute("aria-label") || ""`))
      const disabled = await page.read(`document.querySelector(".rules .card-actions button")?.disabled === true`)
      const status = String(await page.read(`document.querySelector(".rules .scan-status .txt")?.textContent || ""`))
      return label === "Queued…" && disabled === true && status.includes("Waiting for a free agent")
    }, { timeout: 5_000, interval: 20 })
    assert.equal(queued, true, "rescan from nothing_new becomes queued immediately")
    await page.read(`document.querySelector(".rules .card-actions button")?.click()`)
    await page.read(`document.querySelector(".rules button[aria-label='Generate more']")?.click()`)
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(Number(await page.read(`window.__scanPosts || 0`)), 1, "only one scan.start POST")
  } finally {
    await page.close()
    await web.close()
  }
})
