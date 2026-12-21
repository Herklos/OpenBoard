import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { findChrome, tmpProject, chromePageList, openChromeSession, stopChrome } from "./helpers.ts"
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
  assert.equal(generalContextHash([{ id: "context" }, { id: "home" }]), "#/product/context")
  assert.equal(generalContextHash([{ id: "board" }]), "#/product/context")
  assert.equal(generalContextHash([]), "#/product/context")
  assert.equal(generalContextHash(undefined), "#/product/context")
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
    await stopChrome(chrome)
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* profile may still be open */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 30_000) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await chromePageList(port)
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const { ws, send, read } = await openChromeSession(target.webSocketDebuggerUrl, close, [["Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }]])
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

test("the Home checklist shows 0, 3 and 5 of 5, hides when dismissed, and stays read-only", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  writeFileSync(join(project.dir, ".board", "domains", "installed.json"), JSON.stringify({ format: 1, domains: { general: { version: 1, content: "full" } } }))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 }); t.after(() => web.close())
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

test("Dismiss posts setup_dismiss and New spec opens the composer on spec", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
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
      hash = String(await page.read(`location.hash + location.pathname`))
      if (hash.includes("/product/context")) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.match(hash, /\/product\/context/)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=home` })
    const untilHome = Date.now() + 15_000
    while (Date.now() < untilHome) {
      if (await page.read(`Boolean(document.querySelector("[data-setup-step='spec'] a"))`)) break
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    await page.read(`document.querySelector("[data-setup-step='spec'] a")?.click()`)
    const untilNew = Date.now() + 10_000
    let kind = ""
    while (Date.now() < untilNew) {
      kind = String(await page.read(`document.querySelector("[data-composer] select")?.value || ""`))
      if (kind === "spec") break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(kind, "spec")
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

async function until(read: (expression: string) => Promise<unknown>, expression: string) {
  const started = Date.now()
  while (Date.now() - started < 20_000) {
    if (await read(expression)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail(expression)
}

test("the new composer keeps fields, focuses the title, and stays open on a 400", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  board.file({ kind: "spec_row", title: "Bound retries" }, "owner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.read(`location.href = ${JSON.stringify(`http://127.0.0.1:${web.port}/#t=${web.token}`)}`)
    await until(page.read, `document.querySelector("[data-testid='new']") && !document.querySelector("[data-testid='new']").disabled`)
    await page.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })); true`)
    await until(page.read, `document.activeElement?.id === "composer-title"`)
    await page.read(`(() => {
      const title = document.getElementById("composer-title")
      const set = (el, value) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement; const desc = Object.getOwnPropertyDescriptor(proto.prototype, "value"); desc.set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }
      set(title, "Login fails on Safari 17")
      const kind = document.getElementById("composer-kind")
      kind.value = "bug"
      kind.dispatchEvent(new Event("change", { bubbles: true }))
      return title.value
    })()`)
    await until(page.read, `Boolean(document.getElementById("composer-steps") && document.getElementById("composer-expected") && document.getElementById("composer-actual"))`)
    await page.read(`(() => {
      const set = (el, value) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement; const desc = Object.getOwnPropertyDescriptor(proto.prototype, "value"); desc.set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }
      set(document.getElementById("composer-steps"), "Open the login page")
      const kind = document.getElementById("composer-kind")
      kind.value = "task"
      kind.dispatchEvent(new Event("change", { bubbles: true }))
      return true
    })()`)
    await until(page.read, `(document.querySelector("[data-composer]")?.innerText || "").includes("kept if you switch back")`)
    await page.read(`(() => {
      const kind = document.getElementById("composer-kind")
      kind.value = "bug"
      kind.dispatchEvent(new Event("change", { bubbles: true }))
      return document.getElementById("composer-steps")?.value || ""
    })()`)
    await until(page.read, `document.getElementById("composer-steps")?.value === "Open the login page"`)
    await page.read(`(() => { document.querySelector(".composer-add")?.click(); return true })()`)
    await until(page.read, `[...document.querySelectorAll("[role='option']")].some((row) => (row.textContent || "").includes("Bound retries"))`)
    await page.read(`[...document.querySelectorAll("[role='option']")].find((row) => (row.textContent || "").includes("Bound retries")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); true`)
    await until(page.read, `Boolean(document.querySelector("[aria-label='Remove parent S-1']"))`)
    await page.read(`(() => { const kind = document.getElementById("composer-kind"); kind.value = "epic"; kind.dispatchEvent(new Event("change", { bubbles: true })); return true })()`)
    await until(page.read, `(document.querySelector("[data-composer]")?.innerText || "").includes("an epic can't be under a spec")`)
    await page.read(`(() => { const kind = document.getElementById("composer-kind"); kind.value = "task"; kind.dispatchEvent(new Event("change", { bubbles: true })); return true })()`)
    await until(page.read, `document.getElementById("composer-title").value === "Login fails on Safari 17"`)
    await page.read(`(() => {
      const orig = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url
        if (url.includes("/api/action")) return Promise.resolve(new Response(JSON.stringify({ error: "invalid", message: "nope" }), { status: 400, headers: { "content-type": "application/json" } }))
        return orig(input, init)
      }
      document.querySelector("[data-composer] button[type=submit]")?.click()
      return true
    })()`)
    await until(page.read, `Boolean(document.querySelector("[data-testid='composer'] [role='alert']"))`)
    assert.match(String(await page.read(`document.querySelector("[data-testid='composer'] [role='alert']").textContent`)), /Could not file: nope/)
    assert.equal(await page.read(`Boolean(document.querySelector("[data-testid='composer']"))`), true)
    await page.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true, ctrlKey: true })); true`)
    await until(page.read, `Boolean(document.getElementById("search-q"))`)
    await page.read(`(() => {
      const field = document.getElementById("search-q")
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
      desc.set.call(field, "Bound retries")
      field.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await until(page.read, `[...document.querySelectorAll("[data-testid='search'] button")].some((node) => (node.textContent || "").includes("Bound retries"))`)
    await page.read(`[...document.querySelectorAll("[data-testid='search'] button")].find((node) => (node.textContent || "").includes("Bound retries")).click(); true`)
    await until(page.read, `(document.querySelector("[data-testid='card-detail']")?.innerText || "").includes("Bound retries")`)
  } finally {
    await page.close()
    await web.close()
  }
})

test("a feature under an approved spec on the board shows no spec warning", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const approved = board.file({ kind: "spec_row", title: "Approved spec" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, approved.id)
  board.submit("s-plan", approved.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, approved.id)
  board.verify("s-crit", approved.id, { verdict: "accept" })
  board.decide(approved.id, "approve")
  board.file({ kind: "spec_row", title: "Draft spec" }, "planner")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    const paint = (token: string) => `(() => {
      const probe = document.getElementById("layout-probe")
      probe.style.color = "var(${token})"
      return getComputedStyle(probe).color
    })()`
    await page.read(`location.href = ${JSON.stringify(`http://127.0.0.1:${web.port}/legacy#t=${web.token}`)}`)
    await until(page.read, `document.querySelector("[data-slot='new'] button") && !document.querySelector("[data-slot='new'] button").disabled`)
    await page.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })); true`)
    await until(page.read, `Boolean(document.getElementById("composer-title"))`)
    await page.read(`document.documentElement.dataset.theme = "dark"; true`)
    const ink3 = String(await page.read(paint("--ink-3")))
    const accent = String(await page.read(paint("--accent")))
    const placeholder = String(await page.read(`getComputedStyle(document.getElementById("composer-title"), "::placeholder").color`))
    assert.equal(placeholder, ink3)
    const disc = String(await page.read(`(() => {
      const button = document.querySelector(".composer-disc")
      const chev = button && button.querySelector(".chev")
      return JSON.stringify({
        color: getComputedStyle(button).color,
        expanded: button.getAttribute("aria-expanded"),
        svg: Boolean(chev && chev.querySelector("svg")),
        turned: chev ? getComputedStyle(chev).transform : "",
      })
    })()`))
    const collapsed = JSON.parse(disc) as { color: string; expanded: string; svg: boolean; turned: string }
    assert.equal(collapsed.color, accent)
    assert.equal(collapsed.expanded, "false")
    assert.equal(collapsed.svg, true)
    assert.equal(collapsed.turned, "none")
    await page.read(`document.querySelector(".composer-disc").click(); true`)
    await until(page.read, `document.querySelector(".composer-disc").getAttribute("aria-expanded") === "true"`)
    const turned = String(await page.read(`getComputedStyle(document.querySelector(".composer-disc .chev")).transform`))
    assert.notEqual(turned, "none")
    const lineBox = JSON.parse(String(await page.read(`(() => {
      const line = getComputedStyle(document.querySelector(".composer-lines input"))
      const title = getComputedStyle(document.getElementById("composer-title"))
      return JSON.stringify({ radius: line.borderRadius, title: title.borderRadius, pad: line.paddingLeft, titlePad: title.paddingLeft, bg: line.backgroundColor, titleBg: title.backgroundColor, border: line.borderTopWidth + " " + line.borderTopStyle + " " + line.borderTopColor, titleBorder: title.borderTopWidth + " " + title.borderTopStyle + " " + title.borderTopColor })
    })()`))) as { radius: string; title: string; pad: string; titlePad: string; bg: string; titleBg: string; border: string; titleBorder: string }
    assert.equal(lineBox.radius, lineBox.title)
    assert.equal(lineBox.pad, lineBox.titlePad)
    assert.equal(lineBox.bg, lineBox.titleBg)
    assert.equal(lineBox.border, lineBox.titleBorder)
    assert.notEqual(lineBox.radius, "0px")
    await page.read(`document.getElementById("composer-kind").value = "task"; document.getElementById("composer-kind").dispatchEvent(new Event("change", { bubbles: true })); true`)
    await until(page.read, `document.querySelector("[data-composer] .segmented button[aria-pressed='true']")`)
    await page.read(`document.documentElement.dataset.theme = "dark"; true`)
    const fill = (token: string) => `(() => { const probe = document.getElementById("layout-probe"); probe.style.background = "var(${token})"; return getComputedStyle(probe).backgroundColor })()`
    const accentSoft = String(await page.read(fill("--accent-soft")))
    const selectedBg = String(await page.read(`getComputedStyle(document.querySelector("[data-composer] .segmented button[aria-pressed='true']")).backgroundColor`))
    const selectedInk = String(await page.read(`getComputedStyle(document.querySelector("[data-composer] .segmented button[aria-pressed='true']")).color`))
    const idle = String(await page.read(`getComputedStyle(document.querySelector("[data-composer] .segmented button[aria-pressed='false']")).color`))
    const ink = String(await page.read(paint("--ink")))
    const ink2 = String(await page.read(paint("--ink-2")))
    assert.equal(selectedBg, accentSoft)
    assert.equal(selectedInk, ink)
    assert.equal(idle, ink2)
    await page.read(`document.documentElement.dataset.theme = "light"; true`)
    const accentSoftLight = String(await page.read(fill("--accent-soft")))
    const selectedLight = String(await page.read(`getComputedStyle(document.querySelector("[data-composer] .segmented button[aria-pressed='true']")).backgroundColor`))
    const selectedInkLight = String(await page.read(`getComputedStyle(document.querySelector("[data-composer] .segmented button[aria-pressed='true']")).color`))
    const inkLight = String(await page.read(paint("--ink")))
    assert.equal(selectedLight, accentSoftLight)
    assert.equal(selectedInkLight, inkLight)
    const titleLight = String(await page.read(`getComputedStyle(document.getElementById("composer-title"), "::placeholder").color`))
    const ink3Light = String(await page.read(paint("--ink-3")))
    assert.equal(titleLight, ink3Light)
    await page.read(`document.querySelector(".composer-add").click(); true`)
    await until(page.read, `[...document.querySelectorAll("[role='option']")].some((row) => row.textContent.includes("Approved spec"))`)
    await page.read(`[...document.querySelectorAll("[role='option']")].find((row) => row.textContent.includes("Approved spec")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); true`)
    await until(page.read, `document.querySelector("[aria-label='Remove parent S-1']") && !document.getElementById("composer-warn")`)
    await page.read(`document.querySelector("[aria-label='Remove parent S-1']").click(); true`)
    await until(page.read, `document.querySelector(".composer-add")`)
    await page.read(`document.querySelector(".composer-add").click(); true`)
    await until(page.read, `[...document.querySelectorAll("[role='option']")].some((row) => row.textContent.includes("Draft spec"))`)
    await page.read(`[...document.querySelectorAll("[role='option']")].find((row) => row.textContent.includes("Draft spec")).dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); true`)
    await until(page.read, `document.getElementById("composer-warn")`)
  } finally {
    await page.close()
    await web.close()
  }
})

test("a read-only link disables New", { skip: chromeBrowserSkip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.read(`location.href = ${JSON.stringify(`http://127.0.0.1:${web.port}/#t=${web.token}`)}`)
    await until(page.read, `Boolean(document.querySelector("[data-testid='new']"))`)
    await until(page.read, `document.querySelector("[data-testid='new']").disabled === true`)
    assert.match(String(await page.read(`document.querySelector("[data-testid='new']").title`)), /Read-only/)
    await page.read(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true })); true`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await page.read(`Boolean(document.querySelector("[data-testid='composer']"))`), false)
    await until(page.read, `Boolean(document.querySelector("[data-setup-step='spec'] a"))`)
    await page.read(`document.querySelector("[data-setup-step='spec'] a")?.click(); true`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await page.read(`Boolean(document.querySelector("[data-testid='composer']"))`), false)
  } finally {
    await page.close()
    await web.close()
  }
})
