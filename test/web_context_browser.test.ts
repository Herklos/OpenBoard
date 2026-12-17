import assert from "node:assert/strict"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { addAgentNote, contextVersion } from "../src/context.ts"
import { drainInbox } from "../src/inbox.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { attachChromePage, findChrome, stylesReadySource, tmpProject, waitFor } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
const axeSource = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "web-context")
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
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  return { send, read, close: async () => { ws.close(); await page.close() } }
}

async function loadedContextText(page: Awaited<ReturnType<typeof openChrome>>) {
  let text = ""
  const ok = await waitFor(async () => {
    text = String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
    return Boolean(text && !text.includes("Loading…") && text.includes("OB1"))
  }, { timeout: 60_000, interval: 50 })
  if (!ok) assert.fail(`context still loading: ${text}`)
  return text
}

async function show(page: Awaited<ReturnType<typeof openChrome>>, url: string, theme: "dark" | "light", nonce = "1") {
  const stamped = url.replace("/#", `/?v=${nonce}#`)
  await page.send("Page.navigate", { url: stamped })
  const until = Date.now() + 20_000
  while (Date.now() < until) {
    await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    const heading = String(await page.read(`document.querySelector("h1")?.textContent || ""`) ?? "")
    const got = String(await page.read(`document.documentElement.dataset.theme || ""`) ?? "")
    if (heading === "Product" && got === theme) return
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  assert.fail(`context ${theme}`)
}

test("context screen is axe-clean and blocks an over-limit save", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 180_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const axe = async () => {
    await page.read(stylesReadySource)
    await page.read(axeSource)
    return await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
  }
  const url = `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await show(page, url, theme)
        const text = await loadedContextText(page)
        assert.match(text, /No context yet/)
        assert.match(text, /Not saved yet/)
        assert.equal(await page.read(`document.querySelector("[data-bottom]") && getComputedStyle(document.querySelector("[data-bottom]")).display !== "none"`), width < 480)
        assert.deepEqual(await axe(), [], `${theme} ${width} empty`)
      }
    }
    writeFileSync(join(project.dir, ".board/context.yaml"), "pitch: Ship the board\nstage: MVP\nfocus: Notes\nguidance: Stay on the tools\n")
    mkdirSync(join(project.dir, ".board/notes"), { recursive: true })
    for (let i = 0; i < 5; i++) addAgentNote(join(project.dir, ".board"), "releaser", `Note ${i}`, "Body", new Date(`2026-12-0${i + 1}T00:00:00Z`))
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await show(page, url, theme, `filled-${theme}-${width}`)
        let text = ""
        await waitFor(async () => {
          text = String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
          return text.includes("5 of 5 notes") && text.includes("Saved")
        }, { timeout: 60_000, interval: 80 })
        assert.match(text, /5 of 5 notes/)
        assert.match(text, /Saved/)
        assert.deepEqual(await axe(), [], `${theme} ${width} filled`)
        await page.read(`(() => { const node = document.querySelector("#guidance"); node.value = ${JSON.stringify("g".repeat(4126))}; node.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
        const blocked = String(await page.read(`document.querySelector("[data-context] .context-foot")?.innerText || ""`) ?? "")
        assert.match(blocked, /Fix 1 field to save/)
        await page.read(`document.querySelector('[aria-label="Save"]').click(); true`)
        assert.equal(await page.read(`document.activeElement && document.activeElement.id`), "guidance")
        assert.deepEqual(await axe(), [], `${theme} ${width} over limit`)
        await page.read(`document.querySelector('[aria-label^="Delete note"]').click(); true`)
        let focused = ""
        await waitFor(async () => {
          focused = String(await page.read(`document.activeElement && document.activeElement.getAttribute("aria-label")`) ?? "")
          return focused === "Cancel"
        }, { timeout: 60_000, interval: 30 })
        assert.equal(focused, "Cancel")
        const hit = await page.read(`(() => {
          const node = document.querySelector('[role="dialog"] [aria-label="Cancel"]')
          const bar = document.querySelector(".shell")
          const rect = node.getBoundingClientRect()
          const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
          return { hit: node.contains(top) || top === node, bar: Number(getComputedStyle(bar).zIndex) < Number(getComputedStyle(node.closest(".dialog")).zIndex) }
        })()`) as { hit: boolean; bar: boolean }
        assert.equal(hit.hit, true, `${theme} ${width} dialog`)
        assert.equal(hit.bar, true)
        const contrast = await page.read(`(() => {
          const lum = (rgb) => {
            const parts = rgb.match(/\\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0]
            const channel = (value) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
            return 0.2126 * channel(parts[0]) + 0.7152 * channel(parts[1]) + 0.0722 * channel(parts[2])
          }
          const node = document.querySelector('[role="dialog"] [aria-label="Delete note"]')
          const style = getComputedStyle(node)
          const fg = lum(style.color)
          const bg = lum(style.backgroundColor)
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
        })()`) as number
        assert.ok(contrast >= 4.5, `${theme} delete contrast ${contrast}`)
        await page.read(`document.querySelector('[role="dialog"] [aria-label="Cancel"]').click(); true`)
        let back = ""
        await waitFor(async () => {
          back = String(await page.read(`document.activeElement && document.activeElement.getAttribute("aria-label")`) ?? "")
          return back.startsWith("Delete note")
        }, { timeout: 60_000, interval: 30 })
        assert.match(back, /^Delete note /)
        assert.deepEqual(await axe(), [], `${theme} ${width} delete`)
      }
    }
    const inbox = join(project.dir, ".board/inbox")
    const queued = existsSync(inbox) ? readdirSync(inbox).filter((name) => name.endsWith(".json")) : []
    assert.deepEqual(queued, [])
    await page.read(`(() => { const node = document.querySelector("#pitch"); node.value = "Round trip"; node.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#guidance").value = "Short"; document.querySelector("#guidance").dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    await page.read(`document.querySelector('[aria-label="Save"]').click(); true`)
    let foot = ""
    await waitFor(async () => {
      foot = String(await page.read(`document.querySelector("[data-context] .context-foot")?.innerText || ""`) ?? "")
      return /Saving/.test(foot)
    }, { timeout: 60_000, interval: 30 })
    assert.match(foot, /Saving/)
    const boardDir = join(project.dir, ".board")
    const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try { await drainInbox(board, boardDir) } finally { board.close() }
    let saved = ""
    await waitFor(async () => {
      saved = String(await page.read(`document.querySelector("#pitch")?.value || ""`) ?? "")
      return saved === "Round trip"
    }, { timeout: 60_000, interval: 100 })
    assert.equal(saved, "Round trip")
    await page.read(`document.querySelector('[aria-label^="Delete note"]').click(); true`)
    await page.read(`document.querySelector('[role="dialog"] [aria-label="Delete note"]').click(); true`)
    const again = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try { await drainInbox(again, boardDir) } finally { again.close() }
    let warn = true
    await waitFor(async () => {
      warn = Boolean(await page.read(`document.body.innerText.includes("5 of 5 notes")`))
      return !warn
    }, { timeout: 60_000, interval: 100 })
    assert.equal(warn, false)
  } finally {
    await page.close()
    await web.close()
  }
})

test("a read-only context page has no inputs", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  writeFileSync(join(project.dir, ".board/context.yaml"), "pitch: Ship\nstage: MVP\n")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  const page = await openChrome(browser)
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await show(page, `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`, theme)
        const text = await loadedContextText(page)
        assert.match(text, /Read-only link: this page was opened with --read-only\./)
        assert.equal(await page.read(`document.querySelector("[data-context] input, [data-context] textarea, [aria-label^='Delete note'], [aria-label='Save']")`), null)
        await page.read(stylesReadySource)
        await page.read(axeSource)
        const violations = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(violations, [], `${theme} ${width} read-only`)
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("save stays disabled until the first context load finishes", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const yaml = join(project.dir, ".board/context.yaml")
  writeFileSync(yaml, "pitch: Keep me\nstage: MVP\nfocus: Notes\nguidance: Stay\n")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  try {
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      const real = window.fetch.bind(window)
      window.__releaseContext = false
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url
        if (String(url).includes("/api/context") && !window.__releaseContext) {
          return new Promise((resolve, reject) => {
            const timer = setInterval(() => {
              if (!window.__releaseContext) return
              clearInterval(timer)
              real(input, init).then(resolve, reject)
            }, 20)
          })
        }
        return real(input, init)
      }
    })()` })
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await show(page, `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`, "dark")
    const held = String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
    assert.doesNotMatch(held, /No context yet/)
    assert.equal(await page.read(`document.querySelector('[aria-label="Save"]').disabled`), true)
    await page.read(`document.querySelector('[aria-label="Save"]').click(); true`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    const inbox = join(project.dir, ".board/inbox")
    const queued = existsSync(inbox) ? readdirSync(inbox).filter((name) => name.endsWith(".json")) : []
    assert.deepEqual(queued, [])
    assert.match(readFileSync(yaml, "utf8"), /Keep me/)
    await page.read(`window.__releaseContext = true`)
    let pitch = ""
    await waitFor(async () => {
      pitch = String(await page.read(`document.querySelector("#pitch")?.value || ""`) ?? "")
      return pitch === "Keep me"
    }, { timeout: 60_000, interval: 50 })
    assert.equal(pitch, "Keep me")
    assert.equal(await page.read(`document.querySelector('[aria-label="Save"]').disabled`), false)
  } finally {
    await page.close()
    await web.close()
  }
})

test("empty context generates, a ready draft saves the checked fields, and a stale context offers update", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 180_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const axe = async () => {
    await page.read(stylesReadySource)
    await page.read(axeSource)
    return await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
  }
  const url = `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`
  const boardDir = join(project.dir, ".board")
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await show(page, url, "dark")
    const empty = await loadedContextText(page)
    assert.match(empty, /No context yet/)
    assert.match(empty, /Generate from the repo/)
    await page.read(`document.querySelector('[aria-label="Generate from the repo"]').click(); true`)
    const inbox = join(boardDir, "inbox")
    let posted = ""
    await waitFor(async () => {
      const names = existsSync(inbox) ? readdirSync(inbox).filter((name) => name.endsWith(".json")) : []
      posted = names.length ? readFileSync(join(inbox, names[0]!), "utf8") : ""
      return posted.includes("context_generate")
    }, { timeout: 20_000, interval: 50 })
    assert.match(posted, /"mode":"fill"/)
    let drafting = ""
    const sawDrafting = await waitFor(async () => {
      drafting = String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
      return drafting.includes("Drafting from the repo") && !drafting.includes("Generate from the repo")
    }, { timeout: 20_000, interval: 50 })
    assert.equal(sawDrafting, true, drafting)
    const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try {
      await drainInbox(board, boardDir)
      const scan = board.list().find((record) => record.workflow === "context-scan")
      assert.ok(scan)
      board.claim("planner", { session: "s-plan", model: "anthropic/claude", agent: "planner" }, scan.id)
      board.submit("s-plan", scan.id, { summary: "scanned" })
    } finally { board.close() }
    writeFileSync(join(boardDir, "context.yaml"), "pitch: Old\nfocus: Stay\nversion: 1\nsaved_at: 2026-01-01T00:00:00.000Z\n")
    const again = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try {
      again.note("context_drafted", {
        id: "dr-abc12345",
        task: "T-1",
        baseVersion: 1,
        fields: {
          pitch: { value: "New pitch", evidence: [{ label: "README", ref: "README.md" }] },
          focus: { value: "Shift", evidence: [{ label: "docs", ref: "docs/" }] },
        },
      })
    } finally { again.close() }
    await show(page, url, "dark", "draft")
    let review = ""
    await waitFor(async () => {
      review = String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
      return review.includes("Review the draft") && review.includes("New pitch")
    }, { timeout: 20_000, interval: 80 })
    assert.match(review, /Now/)
    assert.match(review, /From/)
    assert.equal(await page.read(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true)
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await show(page, url, theme, `review-${theme}-${width}`)
        await waitFor(async () => String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "").includes("Review the draft"), { timeout: 20_000, interval: 80 })
        assert.deepEqual(await axe(), [], `${theme} ${width} review`)
        if (width === 390) assert.equal(await page.read(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true)
      }
    }
    await page.read(`document.querySelector('[aria-label="Use Current focus"]').click(); true`)
    await page.read(`document.querySelector('[aria-label="Save 1 field"]').click(); true`)
    let savedItem = ""
    await waitFor(async () => {
      const names = existsSync(inbox) ? readdirSync(inbox).filter((name) => name.endsWith(".json")) : []
      savedItem = names.map((name) => readFileSync(join(inbox, name), "utf8")).join("\n")
      return savedItem.includes("context_save")
    }, { timeout: 20_000, interval: 50 })
    assert.match(savedItem, /"decision":"accepted"/)
    assert.match(savedItem, /"decision":"rejected"/)
    const saving = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try { await drainInbox(saving, boardDir) } finally { saving.close() }
    let afterSave = ""
    let savedPitch = ""
    const sawSaved = await waitFor(async () => {
      afterSave = String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
      savedPitch = String(await page.read(`document.querySelector("#pitch")?.value || ""`) ?? "")
      return !afterSave.includes("Review the draft") && savedPitch === "New pitch" && afterSave.includes("Saved just now")
    }, { timeout: 20_000, interval: 80 })
    assert.equal(sawSaved, true, `${afterSave}\npitch=${savedPitch}`)
    let yaml = ""
    await waitFor(async () => {
      yaml = readFileSync(join(boardDir, "context.yaml"), "utf8")
      return yaml.includes("New pitch")
    }, { timeout: 20_000, interval: 50 })
    assert.match(yaml, /New pitch/)
    assert.match(yaml, /Stay/)
    assert.doesNotMatch(yaml, /Shift/)
    const savedAt = new Date(Date.now() - 40 * 86_400_000).toISOString()
    writeFileSync(join(boardDir, "context.yaml"), `pitch: Kept\nfocus: Stay\nversion: 2\nsaved_at: ${savedAt}\n`)
    const done = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try {
      const task = done.file({ kind: "task", title: "Shipped", workflow: "chore" }, "owner")
      done.claim("builder", { session: "b-stale", model: "openai/gpt", agent: "builder" }, task.id)
      done.submit("b-stale", task.id, { evidence: { check: "npm test", exit_code: 0 } })
      done.claim("reviewer", { session: "r-stale", model: "anthropic/claude", agent: "reviewer" }, task.id)
      done.verify("r-stale", task.id, { verdict: "accept" })
    } finally { done.close() }
    await show(page, url, "light", "stale")
    let stale = ""
    await waitFor(async () => {
      stale = String(await page.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
      return stale.includes("Context may be out of date") && stale.includes("Update from the repo")
    }, { timeout: 20_000, interval: 80 })
    assert.match(stale, /work has moved since/)
  } finally {
    await page.close()
    await web.close()
  }
})

test("context page uses the spacing sheet", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const measure = `(() => {
    const box = (node) => node.getBoundingClientRect()
    const screen = document.querySelector("main.screen")
    const screenStyle = getComputedStyle(screen)
    const padX = Math.round(parseFloat(screenStyle.paddingLeft))
    const padY = Math.round(parseFloat(screenStyle.paddingTop))
    const content = Math.round(screen.clientWidth - parseFloat(screenStyle.paddingLeft) - parseFloat(screenStyle.paddingRight))
    const head = box(document.querySelector(".page-head"))
    const heading = box(document.querySelector("[data-context] > h2"))
    const sub = box(document.querySelector("[data-context] > .sub"))
    const callout = document.querySelector(".context-banner")
    const form = document.querySelector(".context-form")
    const info = document.querySelector(".context-info")
    const notes = document.querySelector(".context-notes")
    const calloutBox = box(callout)
    const formBox = box(form)
    const infoBox = box(info)
    const notesBox = box(notes)
    const formStyle = getComputedStyle(form)
    const title = box(form.querySelector("h2"))
    const fields = [...form.querySelectorAll(":scope > .field")]
    const first = fields[0]
    const label = box(first.querySelector(".field-line"))
    const control = box(first.querySelector("input, textarea"))
    const side = document.querySelector(".context-side")
    return {
      padX,
      padY,
      content,
      maxWidth: screenStyle.maxWidth,
      headerGap: Math.round(heading.top - head.bottom),
      headingGap: Math.round(calloutBox.top - sub.bottom),
      calloutGap: Math.round(formBox.top - calloutBox.bottom),
      columnGap: Math.round(infoBox.left - formBox.right),
      sideWidth: Math.round(box(side).width),
      formTop: Math.round(formBox.top),
      infoTop: Math.round(infoBox.top),
      stackGap: Math.round(infoBox.top - formBox.bottom),
      notesGap: Math.round(notesBox.top - infoBox.bottom),
      cardPad: Math.round(parseFloat(formStyle.paddingTop)),
      radius: Math.round(parseFloat(formStyle.borderTopLeftRadius)),
      border: Math.round(parseFloat(formStyle.borderTopWidth)),
      titleGap: Math.round(box(first).top - title.bottom),
      fieldGap: Math.round(box(fields[1]).top - box(fields[0]).bottom),
      labelGap: Math.round(control.top - label.bottom),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    }
  })()`
  try {
    for (const width of [1440, 820, 390] as const) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 1100, deviceScaleFactor: 1, mobile: width < 480 })
      await show(page, `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`, "light", `gap-${width}`)
      await loadedContextText(page)
      const box = await page.read(measure) as {
        padX: number; padY: number; content: number; maxWidth: string; headerGap: number; headingGap: number
        calloutGap: number; columnGap: number; sideWidth: number; formTop: number; infoTop: number; stackGap: number
        notesGap: number; cardPad: number; radius: number; border: number; titleGap: number; fieldGap: number; labelGap: number; overflow: boolean
      }
      assert.equal(box.padY, 24, `${width} pad top`)
      assert.equal(box.padX, width === 1440 ? 32 : width === 820 ? 16 : 12, `${width} pad side`)
      if (width === 1440) assert.equal(box.content, 1120, "content width")
      assert.equal(box.headerGap, 16, `${width} header`)
      assert.equal(box.headingGap, 24, `${width} heading`)
      assert.equal(box.calloutGap, 24, `${width} callout`)
      assert.equal(box.notesGap, 24, `${width} notes`)
      assert.equal(box.cardPad, width === 390 ? 16 : 20, `${width} card pad`)
      assert.equal(box.radius, 12, `${width} radius`)
      assert.equal(box.border, 1, `${width} border`)
      assert.equal(box.titleGap, 16, `${width} title`)
      assert.equal(box.fieldGap, 20, `${width} fields`)
      assert.equal(box.labelGap, 6, `${width} label`)
      assert.equal(box.overflow, false, `${width} overflow`)
      if (width === 390) {
        assert.ok(box.infoTop > box.formTop, `${width} stacked`)
        assert.equal(box.stackGap, 24, `${width} stack`)
      } else {
        assert.equal(box.columnGap, 24, `${width} column`)
        assert.equal(box.sideWidth, 320, `${width} side`)
        assert.equal(box.formTop, box.infoTop, `${width} tops`)
      }
    }
    await page.read(`(() => { const input = document.querySelector("#pitch"); input.value = "x".repeat(200); input.dispatchEvent(new InputEvent("input", { bubbles: true })); })()`)
    const help = await page.read(`(() => {
      const field = document.querySelector("#pitch").closest(".field")
      const control = field.querySelector("input")
      const hint = field.querySelector("[role='alert']")
      return Math.round(hint.getBoundingClientRect().top - control.getBoundingClientRect().bottom)
    })()`) as number
    assert.equal(help, 4, "help")
  } finally {
    await page.close()
    await web.close()
  }
})

test("context rules section renders and declines a rule", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const url = `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 820, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await show(page, url, theme, `rules-${theme}-${width}`)
        const text = await loadedContextText(page)
        assert.match(text, /Rules agents follow/)
        assert.match(text, /OB1/)
        await page.read(axeSource)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width}`)
      }
    }
    await page.read(`document.querySelector('[aria-label="Edit OB9"]').click(); true`)
    await page.read(`(() => { const node = document.querySelector("#rule-note"); node.value = "we batch chores"; node.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    await page.read(`document.querySelector('[aria-label="Decline rule"]').click(); true`)
    const boardDir = join(project.dir, ".board")
    const untilFile = Date.now() + 8_000
    let raw = ""
    while (Date.now() < untilFile) {
      const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
      try { await drainInbox(board, boardDir) } finally { board.close() }
      raw = existsSync(join(boardDir, "rules.yaml")) ? readFileSync(join(boardDir, "rules.yaml"), "utf8") : ""
      if (raw.includes("we batch chores")) break
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    const until = Date.now() + 8_000
    let chip = ""
    while (Date.now() < until) {
      chip = String(await page.read(`document.querySelector("[data-rule='OB9']")?.innerText || ""`) ?? "")
      if (chip.includes("Declined") && chip.includes("we batch chores")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.match(chip, /Declined/)
    assert.match(chip, /we batch chores/)
    assert.match(raw, /OB9/)
    assert.match(raw, /we batch chores/)
  } finally {
    await page.close()
    await web.close()
  }
})

test("save keeps the context version in step with the server", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async () => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const type = async (id: string, value: string) => {
    await page.read(`(() => { const node = document.querySelector(${JSON.stringify(id)}); node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
  }
  try {
    await show(page, `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context`, "dark")
    await loadedContextText(page)
    await page.read(`(() => {
      const orig = window.fetch.bind(window)
      window.__saves = []
      window.fetch = async (input, init) => {
        const res = await orig(input, init)
        if (String(input).includes("/api/action") && init && init.body) window.__saves.push({ body: JSON.parse(String(init.body)), status: res.status })
        return res
      }
      return true
    })()`)
    await type("#pitch", "First pitch")
    await page.read(`document.querySelector('[aria-label="Save"]').click(); true`)
    assert.equal(await waitFor(async () => ((await page.read(`window.__saves.length`) ?? 0) as number) >= 1, { timeout: 10_000, interval: 50 }), true)
    const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
    try { await drainInbox(board, boardDir) } finally { board.close() }
    assert.equal(await waitFor(async () => contextVersion(boardDir).version === 1, { timeout: 10_000, interval: 50 }), true)
    await new Promise((resolve) => setTimeout(resolve, 800))
    assert.equal(await waitFor(async () => (await page.read(`document.querySelector('[aria-label="Save"]').disabled`)) === false, { timeout: 10_000, interval: 50 }), true)
    await type("#pitch", "Second pitch")
    await page.read(`document.querySelector('[aria-label="Save"]').click(); true`)
    let rows: { body: { action?: string; baseVersion?: number }; status: number }[] = []
    assert.equal(await waitFor(async () => {
      rows = (await page.read(`window.__saves`) ?? []) as typeof rows
      return rows.filter((row) => row.body.action === "context_edit").length >= 2
    }, { timeout: 10_000, interval: 50 }), true)
    const saves = rows.filter((row) => row.body.action === "context_edit")
    assert.equal(saves[0]!.body.baseVersion, 0)
    assert.equal(saves[0]!.status, 202)
    assert.equal(saves[1]!.body.baseVersion, 1)
    assert.equal(saves[1]!.status, 202)
    const banner = String(await page.read(`document.querySelector("[data-action-error]")?.textContent || document.querySelector("[data-live='assertive']")?.textContent || ""`) ?? "")
    assert.equal(banner.includes("changed"), false)
    assert.equal(banner.includes("conflict"), false)
  } finally {
    await page.close()
    await web.close()
  }
})
