import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { findChrome, tmpProject } from "./helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { generalContextHash, setupCard, type SetupPayload } from "../src/web/app/model.ts"

const { startWeb } = await import("../src/web/server.ts")
const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function payload(doneIds: string[], extra: Partial<SetupPayload> = {}): SetupPayload {
  const ids = ["domain", "focus", "opencode", "spec", "runner"]
  return {
    steps: ids.map((id) => ({ id, label: id, done: doneIds.includes(id) })),
    done: doneIds.length === ids.length,
    dismissed: false,
    ...extra,
  }
}

test("setup card maps /api/setup onto the five Home rows", () => {
  const none = setupCard(payload([]))
  assert.equal(none.mode, "steps")
  assert.equal(none.count, 0)
  assert.deepEqual(none.rows.map((row) => [row.id, row.label, row.done, row.command ?? row.link]), [
    ["domain", "Install a domain", false, "openboard domain install engineering"],
    ["focus", "Set the current focus", false, "context"],
    ["opencode", "Connect opencode", false, "openboard up"],
    ["spec", "File the first spec", false, "spec"],
    ["runner", "Start the runner", false, "openboard up"],
  ])
  const mid = setupCard(payload(["domain", "focus", "opencode"]))
  assert.equal(mid.mode, "steps")
  assert.equal(mid.count, 3)
  assert.deepEqual(mid.rows.map((row) => row.done), [true, true, true, false, false])
  const ready = setupCard(payload(["domain", "focus", "opencode", "spec", "runner"]))
  assert.equal(ready.mode, "done")
  assert.equal(ready.count, 5)
  assert.equal(setupCard(payload([], { dismissed: true })).mode, "hidden")
  assert.equal(setupCard(payload(["domain", "focus", "opencode", "spec", "runner"], { dismissed: true })).mode, "hidden")
  assert.equal(setupCard(null).mode, "hidden")
})

test("Open Context uses the Context tab when that screen exists", () => {
  assert.equal(generalContextHash([{ id: "context" }, { id: "home" }]), "#domain=general&dscreen=context")
  assert.equal(generalContextHash([{ id: "board" }]), "#domain=general&dscreen=board")
  assert.equal(generalContextHash([]), "#domain=general")
  assert.equal(generalContextHash(undefined), "#domain=general")
})

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-setup-chrome-"))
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

const READ = `(() => {
  const card = document.querySelector("[data-setup]")
  const bar = card?.querySelector("[role='progressbar']")
  const rows = [...(card?.querySelectorAll("[data-setup-step]") ?? [])].map((node) => ({
    id: node.getAttribute("data-setup-step"),
    label: node.querySelector("b")?.textContent ?? "",
    done: node.getAttribute("data-done") === "true",
    how: (node.querySelector("code")?.textContent || node.querySelector("a")?.textContent || "").trim(),
  }))
  const dismiss = card?.querySelector("button[aria-label='Dismiss']")
  return {
    text: card?.innerText ?? "",
    mode: card?.getAttribute("data-setup") ?? "",
    now: bar?.getAttribute("aria-valuenow") ?? "",
    max: bar?.getAttribute("aria-valuemax") ?? "",
    rows,
    dismissDisabled: dismiss ? dismiss.hasAttribute("disabled") : null,
    footnote: card?.querySelector("[data-setup-note]")?.textContent ?? "",
    home: Boolean(document.querySelector("[data-home] h1")),
  }
})()`

async function show(page: { send: (method: string, params?: object) => Promise<unknown>; read: (expression: string) => Promise<unknown> }, url: string, theme: "dark" | "light", width: number) {
  await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
  await page.send("Page.navigate", { url })
  const until = Date.now() + 20_000
  let view: { text: string; mode: string; home: boolean } | undefined
  while (Date.now() < until) {
    await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    view = await page.read(READ) as typeof view
    const themeOn = String(await page.read(`document.documentElement.dataset.theme || ""`))
    if (view?.home && themeOn === theme && view.mode) break
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  return view
}

test("the Home checklist shows 0, 3 and 5 of 5, hides when dismissed, and stays read-only", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  writeFileSync(join(project.dir, ".board", "domains", "installed.json"), JSON.stringify({ format: 1, domains: { general: { version: 1, content: "full" } } }))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const page = await openChrome(browser)
  try {
    const url = `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home`
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        const view = await show(page, url, theme, width)
        assert.equal(view?.mode, "steps", `${theme} ${width}`)
        assert.equal(view?.now, "0")
        assert.equal(view?.max, "5")
        assert.match(view?.text ?? "", /Set up this board/)
        assert.match(view?.text ?? "", /0 of 5/)
        assert.match(view?.text ?? "", /openboard domain install engineering/)
        assert.match(view?.text ?? "", /Open Context/)
        assert.match(view?.text ?? "", /New spec/)
        assert.equal(view?.rows.find((row) => row.id === "runner")?.how, "openboard up")
        assert.equal(view?.dismissDisabled, true)
        assert.match(view?.footnote ?? "", /commands still copy/)
        assert.equal(await page.read(`document.documentElement.scrollWidth > window.innerWidth + 1`), false, `${theme} ${width} overflow`)
        const wrap = await page.read(`(() => {
          const code = document.querySelector("[data-setup-step='domain'] code")
          if (!code) return null
          const style = getComputedStyle(code)
          return { white: style.whiteSpace, overflow: code.scrollWidth > code.clientWidth + 1 }
        })()`) as { white: string; overflow: boolean } | null
        if (width === 390) {
          assert.notEqual(wrap?.white, "nowrap")
          assert.equal(wrap?.overflow, false)
        }
        await page.read(axeSource)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width}`)
      }
    }
    const posts: string[] = []
    await page.read(`(() => {
      const orig = window.fetch
      window.fetch = (input, init) => {
        const path = String(input)
        if (path.includes("/api/action")) window.__posts = (window.__posts || []).concat([String(init && init.body || "")])
        return orig(input, init)
      }
    })()`)
    await page.read(`document.querySelector("[data-setup-step='domain'] button")?.click()`)
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.deepEqual(await page.read(`window.__posts || []`), [])

    const boardDir = join(project.dir, ".board")
    writeFileSync(join(boardDir, "domains", "installed.json"), JSON.stringify({ format: 1, domains: { engineering: { version: 1, content: "full" } } }))
    writeFileSync(join(boardDir, "context.yaml"), "focus: ship the checklist\n")
    const board = Board.open(project.log, loadConfig(boardDir))
    board.note("server_started", { pid: 1 })
    board.close()
    const until = Date.now() + 15_000
    let three = ""
    while (Date.now() < until) {
      three = String(await page.read(`document.querySelector("[role='progressbar']")?.getAttribute("aria-valuenow") || ""`))
      if (three === "3") break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(three, "3")
    const mid = await page.read(READ) as { rows: { id: string; done: boolean; how: string }[] }
    assert.equal(mid.rows.find((row) => row.id === "domain")?.done, true)
    assert.equal(mid.rows.find((row) => row.id === "domain")?.how, "")
    assert.equal(mid.rows.find((row) => row.id === "spec")?.how, "New spec")

    const again = Board.open(project.log, loadConfig(boardDir))
    again.file({ kind: "spec_row", title: "First spec" }, "owner")
    again.note("runner_started", { role: "builder", session: "ses-1" })
    again.close()
    const untilDone = Date.now() + 15_000
    let doneText = ""
    while (Date.now() < untilDone) {
      doneText = String(await page.read(`document.querySelector("[data-setup]")?.innerText || ""`))
      if (doneText.includes("All set")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.match(doneText, /All set/)
    assert.match(doneText, /Close checklist/)
    assert.equal(await page.read(`document.querySelector("[data-setup]")?.getAttribute("data-setup")`), "done")

    mkdirSync(join(boardDir, "state"), { recursive: true })
    writeFileSync(join(boardDir, "state", "setup.json"), JSON.stringify({ dismissed: true }) + "\n")
    const nudge = Board.open(project.log, loadConfig(boardDir))
    nudge.note("server_started", { pid: 2 })
    nudge.close()
    const untilHide = Date.now() + 15_000
    let mode = "done"
    while (Date.now() < untilHide) {
      mode = String(await page.read(`document.querySelector("[data-setup]")?.getAttribute("data-setup") || "hidden"`))
      if (mode === "hidden") break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(mode, "hidden")
  } finally {
    await page.close()
    await web.close()
  }
})

test("Dismiss posts setup_dismiss and New spec opens the composer on spec", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    const until = Date.now() + 20_000
    let ready = false
    while (Date.now() < until) {
      ready = Boolean(await page.read(`document.querySelector("button[aria-label='Dismiss']") && !document.querySelector("button[aria-label='Dismiss']").disabled`))
      if (ready) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.equal(ready, true)
    assert.equal(await page.read(`document.querySelector("[data-setup-note]")`), null)
    await page.read(`document.querySelector("[data-setup-step='focus'] a")?.click()`)
    const untilCtx = Date.now() + 10_000
    let hash = ""
    while (Date.now() < untilCtx) {
      hash = String(await page.read(`location.hash`))
      if (hash.includes("domain=general")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(hash, /domain=general/)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    const untilHome = Date.now() + 15_000
    while (Date.now() < untilHome) {
      if (await page.read(`document.querySelector("[data-setup-step='spec'] a")`)) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    await page.read(`document.querySelector("[data-setup-step='spec'] a")?.click()`)
    const untilNew = Date.now() + 10_000
    let kind = ""
    while (Date.now() < untilNew) {
      kind = String(await page.read(`document.querySelector("[data-composer] select")?.value || ""`))
      if (kind === "spec_row") break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(kind, "spec_row")
    await page.read(`document.querySelector("[data-composer]")?.closest("[role='dialog'], dialog, .dialog")?.querySelector("button")?.click()`)
    await page.read(`document.querySelector("button[aria-label='Dismiss']")?.click()`)
    const untilGone = Date.now() + 10_000
    let gone = false
    while (Date.now() < untilGone) {
      gone = (await page.read(`document.querySelector("[data-setup]")?.getAttribute("data-setup") || "hidden"`)) === "hidden"
      if (gone) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    assert.equal(gone, true)
    const inbox = join(project.dir, ".board", "inbox")
    const files = (await import("node:fs")).readdirSync(inbox).filter((name) => name.endsWith(".json"))
    const bodies = files.map((name) => readFileSync(join(inbox, name), "utf8"))
    assert.ok(bodies.some((body) => body.includes("setup_dismiss")))
  } finally {
    await page.close()
    await web.close()
  }
})
