import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { attachChromePage, findChrome, openChromeSession, stylesReadySource, tmpProject, waitFor } from "../helpers.ts"

const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

function seed(dir: string, show: boolean): string {
  const root = join(dir, ".board")
  mkdirSync(join(root, "state/activity"), { recursive: true })
  mkdirSync(join(root, "state/sessions"), { recursive: true })
  const ts = new Date().toISOString()
  const day = ts.slice(0, 10)
  const board = Board.open(join(dir, ".board/log/events.ndjson"), loadConfig(join(dir, ".board")))
  const card = board.file({ kind: "spec_row", title: "Ship the log" }, "owner").id
  board.note("runner_started", { role: "builder", session: "ses_7f3a", model: "gpt-5.5", agent: "builder" })
  board.close()
  const activity = [
    { ts, session: "ses_7f3a", role: "builder", type: "start", model: "gpt-5.5", card },
    { ts, session: "ses_7f3a", role: "builder", type: "tool", tool: "read", target: "src/a.ts", ok: true, ms: 40, card },
    { ts, session: "ses_7f3a", role: "builder", type: "end", outcome: "advanced", card },
    { ts, session: "ses_legacy", role: "builder", type: "start", model: "gpt-5.5", card: "T-17" },
    { ts, session: "ses_legacy", role: "builder", type: "tool", tool: "read", target: "old.ts", ok: true, ms: 10, card: "T-17" },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n"
  writeFileSync(join(root, `state/activity/${day}.ndjson`), activity)
  const lines = [
    { ts, id: "p1", type: "text", add: "Hello log\n\n# Title\n\n- item\n\n1. one\n2. two\n3. three\n4. four\n\n```\ncode\n```", end: true },
    { ts, id: "r1", type: "reasoning", add: "I thought hard", end: true, ms: 12000 },
    { ts, id: "c1", type: "tool", tool: "read", status: "completed", target: "src/a.ts", meta: "3 lines", output: "file body", ms: 40 },
    { ts, id: "c2", type: "tool", tool: "read", status: "completed", target: "src/b.ts", meta: "2 lines", output: "more", ms: 20 },
    { ts, id: "p2", type: "text", add: `${"pad\n".repeat(30)}tail`, end: true },
    { ts, id: "c3", type: "tool", tool: "bash", status: "completed", target: "npm test", output: "ok", clipped: "212 lines" },
    { ts, id: "c4", type: "tool", tool: "read", status: "completed", target: ".env", secret: true },
    { ts, id: "c5", type: "tool", tool: "read", status: "running", target: "src/c.ts" },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n"
  writeFileSync(join(root, "state/sessions/ses_7f3a.ndjson"), lines)
  if (show) writeFileSync(join(root, "config.yaml"), `${readFileSync(join(root, "config.yaml"), "utf8")}\nobservability:\n  terminal: quiet\n  show: [text, reasoning, output]\n  keep_days: 9\n`, "utf8")
  return card
}

test("the session log drawer opens, covers the states and stays axe-clean", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 300_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const card = seed(project.dir, true)
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  t.after(() => web.close())
  const chrome = await attachChromePage(browser, "log")
  const session = await openChromeSession(chrome.webSocketDebuggerUrl, chrome.close, [["Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }]])
  t.after(async () => { session.ws.close(); await chrome.close() })
  const read = session.read
  const send = session.send
  const axe = async () => {
    await read(axeSource)
    await read(stylesReadySource)
    return await read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id + " " + item.impact + " " + item.help))`) as string[]
  }
  await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=activity` })
  assert.equal(await waitFor(async () => Boolean(await read(`document.body.innerText.includes("View log")`))), true)
  await read(`[...document.querySelectorAll("a,button")].find((node) => (node.textContent || "").includes("View log"))?.click()`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Hello log")), true)
  assert.equal(await read(`document.querySelector(".slg .md .h")?.textContent`), "Title")
  assert.equal(await read(`document.querySelector(".slg .md li")?.textContent`), "item")
  assert.equal(await read(`document.querySelector(".slg pre code")?.textContent`), "code")
  assert.equal(await read(`document.querySelector(".slg button.tr")?.getAttribute("aria-expanded")`), "false")
  await read(`document.querySelector(".slg button.tr")?.click()`)
  assert.equal(await read(`document.querySelector(".slg button.tr")?.getAttribute("aria-expanded")`), "true")
  assert.equal(await read(`document.body.innerText.includes("I thought hard")`), true)
  assert.equal(await read(`document.body.innerText.includes("Read 2 files")`), true)
  await read(`[...document.querySelectorAll("button.tc-row")].filter((node) => (node.textContent || "").includes("Read 2 files")).at(-1)?.click()`)
  assert.match(String(await read(`document.body.innerText`)), /Read src\/c\.ts stopped/)
  await read(`[...document.querySelectorAll("button.tc-row")].find((node) => (node.textContent || "").includes("npm test"))?.click()`)
  assert.match(String(await read(`document.body.innerText`)), /Showing first 3 KB and last 1 KB · 212 lines hidden/)
  await read(`[...document.querySelectorAll("button.tc-row")].find((node) => (node.textContent || "").includes(".env") && !(node.textContent || "").includes("files"))?.click()`)
  assert.equal(await read(`document.body.innerText.includes("Output not kept for this file.")`), true)
  await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); node.style.maxHeight = "120px"; node.scrollTop = 0; node.dispatchEvent(new Event("scroll", { bubbles: true })); return node.scrollHeight > node.clientHeight + 32 })()`)
  assert.equal(await read(`document.querySelector("button.jump")`), null)
  const liveRoot = join(project.dir, ".board")
  const liveTs = new Date().toISOString()
  appendFileSync(join(liveRoot, `state/activity/${liveTs.slice(0, 10)}.ndjson`), JSON.stringify({ ts: liveTs, session: "ses_live", role: "builder", type: "start", model: "gpt-5.5", card: "T-9" }) + "\n")
  writeFileSync(join(liveRoot, "state/sessions/ses_live.ndjson"), [
    JSON.stringify({ ts: liveTs, id: "p", type: "text", add: `${"- row\n".repeat(40)}marker-a`, end: true }),
    JSON.stringify({ ts: liveTs, id: "c", type: "tool", tool: "bash", status: "completed", target: "echo live", input: "echo live --full", output: "ok" }),
    JSON.stringify({ ts: liveTs, id: "z", type: "text", add: "after the tool", end: true }),
    "",
  ].join("\n"))
  await read(`location.hash = "#/activity&session=ses_live"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("marker-a")), true)
  const opened = await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); node.style.maxHeight = "120px"; node.scrollTop = node.scrollHeight; node.dispatchEvent(new Event("scroll", { bubbles: true })); document.querySelector("button.tc-row")?.click(); return node.scrollTop })()`) as number
  appendFileSync(join(liveRoot, "state/sessions/ses_live.ndjson"), JSON.stringify({ ts: new Date().toISOString(), id: "o", type: "text", add: "marker-open", end: true }) + "\n")
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("marker-open")), true)
  const stayed = await read(`document.querySelector("[aria-label='Session log']").scrollTop`) as number
  assert.ok(Math.abs(stayed - opened) < 4)
  const away = await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); node.style.maxHeight = "120px"; node.scrollTop = Math.max(0, node.scrollHeight - node.clientHeight - 200); node.dispatchEvent(new Event("scroll", { bubbles: true })); return node.scrollTop })()`) as number
  appendFileSync(join(liveRoot, "state/sessions/ses_live.ndjson"), JSON.stringify({ ts: new Date().toISOString(), id: "q", type: "text", add: "marker-b", end: true }) + "\n")
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("marker-b")), true)
  const held = await read(`document.querySelector("[aria-label='Session log']").scrollTop`) as number
  assert.ok(Math.abs(held - away) < 4)
  await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); node.scrollTop = Math.max(0, node.scrollHeight - node.clientHeight - 8); node.dispatchEvent(new Event("scroll", { bubbles: true })); return node.scrollTop })()`)
  assert.equal(await waitFor(async () => (await read(`document.querySelector("button.jump")`)) == null), true)
  appendFileSync(join(liveRoot, "state/sessions/ses_live.ndjson"), JSON.stringify({ ts: new Date().toISOString(), id: "r", type: "text", add: "marker-c", end: true }) + "\n")
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("marker-c")), true)
  assert.equal(await waitFor(async () => Number(await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); return node.scrollHeight - node.scrollTop - node.clientHeight })()`)) <= 32), true)
  await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); node.scrollTop = 0; node.dispatchEvent(new Event("scroll", { bubbles: true })); return true })()`)
  await read(`document.querySelector("button.jump").click()`)
  assert.equal(await waitFor(async () => (await read(`document.activeElement === document.querySelector("[aria-label='Session log']")`)) === true), true)
  assert.equal(await waitFor(async () => Boolean(await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); return node.scrollHeight - node.scrollTop - node.clientHeight <= 32 })()`))), true)
  await read(`(() => { const node = [...document.querySelectorAll("button.tc-row")].find((item) => (item.textContent || "").includes("echo live")); if (node?.getAttribute("aria-expanded") !== "true") node?.click(); return true })()`)
  assert.match(String(await read(`document.querySelector("button.tc-row[aria-expanded='true']")?.getAttribute("aria-controls") || ""`)), /\S/)
  assert.equal(await read(`(() => { const id = document.querySelector("button.tc-row[aria-expanded='true']")?.getAttribute("aria-controls"); return Boolean(id && document.getElementById(id)) })()`), true)
  assert.equal(await read(`document.querySelector(".blk pre")?.tabIndex`), 0)
  const scroller = "[aria-label='Session log']"
  await read(`(() => { const node = document.querySelector(${JSON.stringify(scroller)}); node.style.maxHeight = "120px"; node.scrollTop = 0; node.dispatchEvent(new Event("scroll", { bubbles: true })); node.focus(); return true })()`)
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "End", code: "End", windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35 })
  assert.equal(await waitFor(async () => Boolean(await read(`(() => { const node = document.querySelector(${JSON.stringify(scroller)}); return node.scrollHeight - node.scrollTop - node.clientHeight <= 32 })()`))), true)
  for (const theme of ["dark", "light"] as const) {
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    assert.deepEqual(await axe(), [], theme)
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  for (const theme of ["dark", "light"] as const) {
    await read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
    assert.deepEqual(await axe(), [], `mobile ${theme}`)
  }
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await read(`location.hash = "#/activity&session=ses_missing"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("This log was deleted.")), true)
  assert.equal(await read(`document.body.innerText.includes("Logs are kept for 9 days")`), true)
  assert.equal(await read(`document.querySelector(".drawer-state .pill")?.textContent`), "Ended")
  await read(`location.hash = "#/activity&session=ses_legacy"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Recorded before full logs")), true)
  await read(`location.hash = "#/&session=ses_7f3a"`)
  assert.equal(await waitFor(async () => String(await read(`document.querySelector(".drawer-title")?.textContent || ""`)).includes("builder")), true)
  await read(`location.hash = "#/agents&session=ses_7f3a"`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  await read(`document.querySelector("[aria-label='Close']")?.click()`)
  await read(`location.hash = "#/activity"`)
  assert.equal(await waitFor(async () => !(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  assert.equal(await waitFor(async () => Boolean(await read(`!![...document.querySelectorAll("a.linkish")].find((node) => (node.textContent || "").includes("View log"))`))), true)
  await read(`(() => { const link = [...document.querySelectorAll("a.linkish")].find((node) => (node.textContent || "").includes("View log")); link.focus(); const href = link.getAttribute("href") || ""; link.click(); if (!location.hash.includes("session=")) location.hash = href; return true })()`)
  assert.equal(await waitFor(async () => (await read(`document.activeElement?.id`)) === "log-title"), true)
  await read(`document.querySelector("[aria-label='Close']")?.click()`)
  assert.equal(await waitFor(async () => String(await read(`document.activeElement?.textContent || ""`)).includes("View log")), true)
  await read(`location.hash = ${JSON.stringify(`#/activity&card=${card}&session=ses_7f3a`)}`)
  assert.equal(await waitFor(async () => (await read(`document.activeElement?.id`)) === "log-title"), true)
  await read(`(() => { const back = [...document.querySelectorAll(".drawer-head a.linkish, .drawer-head button.linkish")].find((node) => (node.textContent || "").includes(${JSON.stringify(card)})); back.focus(); back.click(); return true })()`)
  assert.equal(await waitFor(async () => !(await read(`document.querySelector("[aria-label='Session log']")`)) && Boolean(await read(`document.querySelector(".drawer, [aria-label='Session log']")`))), true)
  await read(`location.hash = "#/log/ses_7f3a"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Hello log")), true)
  await read(`history.back()`)
  assert.equal(await waitFor(async () => !(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  await read(`document.querySelector("[data-status]")?.click()`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("[data-agents-pop] a.linkish")`))), true)
  await read(`(() => { const link = document.querySelector("[data-agents-pop] a.linkish"); link.focus(); link.click(); return document.activeElement === link })()`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Hello log")), true)
  await read(`history.back()`)
  assert.equal(await waitFor(async () => !(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  await read(`location.hash = "#/activity&session=ses_7f3a"`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector(".slg")`))), true)
  const hidden = await read(`(() => { const items = [...document.querySelectorAll(".slg .md ol li")]; return items.length >= 4 && items.map((node) => node.textContent).join(",") === "one,two,three,four" && items.every((node) => getComputedStyle(node).display !== "none" && node.getBoundingClientRect().height > 0) })()`)
  assert.equal(hidden, true)
  const cmdBoard = join(project.dir, ".board")
  const cmdWriter = attachTranscript(cmdBoard, { owns: () => true, show: () => ["text", "reasoning", "output"] })
  cmdWriter.onEvent({
    type: "message.part.updated",
    data: {
      sessionID: "ses_cmd",
      part: { id: "t", callID: "c-bash", type: "tool", tool: "bash", state: { status: "completed", input: { command: "echo REALCMD-77", description: "just a label" }, output: "ok" } },
    },
  })
  cmdWriter.flush()
  cmdWriter.close()
  await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=activity&session=ses_cmd` })
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("echo REALCMD-77")), true)
  await read(`[...document.querySelectorAll("button.tc-row")].find((node) => (node.textContent || "").includes("echo REALCMD-77"))?.click()`)
  const copied = await read(`(() => { window.__copied = ""; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText(text) { window.__copied = text; return Promise.resolve() } } }); const block = [...document.querySelectorAll(".blk")].find((node) => (node.querySelector(".bh")?.childNodes[0]?.textContent || "") === "Command"); block?.querySelector("button.copy")?.click(); return window.__copied })()`)
  assert.equal(copied, "echo REALCMD-77")
  await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=activity` })
  assert.equal(await waitFor(async () => Boolean(await read(`document.body.innerText.includes("View log")`))), true)
  const streamTs = new Date().toISOString()
  appendFileSync(join(liveRoot, `state/activity/${streamTs.slice(0, 10)}.ndjson`), JSON.stringify({ ts: streamTs, session: "ses_stream", role: "builder", type: "start", model: "gpt-5.5", card: "T-3" }) + "\n")
  writeFileSync(join(liveRoot, "state/sessions/ses_stream.ndjson"), JSON.stringify({ ts: streamTs, id: "same", type: "text", add: `${"line\n".repeat(30)}stream-a` }) + "\n")
  await read(`location.hash = "#/activity&session=ses_stream"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("stream-a")), true)
  await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); node.style.maxHeight = "90px"; node.scrollTop = node.scrollHeight; node.dispatchEvent(new Event("scroll", { bubbles: true })); return true })()`)
  for (const bit of ["stream-b", "stream-c", "stream-d"]) {
    appendFileSync(join(liveRoot, "state/sessions/ses_stream.ndjson"), JSON.stringify({ ts: new Date().toISOString(), id: "same", type: "text", add: ` ${bit} ${"x".repeat(180)}` }) + "\n")
    assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes(bit)), true)
    const gap = Number(await read(`(() => { const node = document.querySelector("[aria-label='Session log']"); return node.scrollHeight - node.scrollTop - node.clientHeight })()`))
    assert.ok(gap <= 48, bit)
  }
  await read(`location.hash = "#/agents"`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("[data-agents] [aria-label='Open builder activity']")`))), true)
  await read(`document.querySelector("[data-agents] [aria-label='Open builder activity']").focus()`)
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  assert.equal(await waitFor(async () => String(await read(`location.hash`)).includes("activity") && String(await read(`location.hash`)).includes("builder")), true)
  assert.equal(await read(`document.querySelector("[aria-label='Session log']")`), null)
  await read(`location.hash = "#/agents"`)
  assert.equal(await waitFor(async () => Boolean(await read(`[...document.querySelectorAll("[data-agents] a.linkish")].find((node) => (node.textContent || "").startsWith("View log"))`))), true)
  await read(`[...document.querySelectorAll("[data-agents] a.linkish")].find((node) => (node.textContent || "").startsWith("View log")).focus()`)
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  assert.equal(String(await read(`location.hash`)).includes("/activity?q="), false)
  for (let i = 0; i < 8 && await read(`document.querySelector("[aria-label='Session log']")`); i++) {
    await new Promise((resolve) => setTimeout(resolve, 80))
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
  }
  assert.equal(await read(`document.querySelector("[aria-label='Session log']")`), null)
  await read(`location.hash = "#/activity"`)
  assert.equal(await waitFor(async () => Boolean(await read(`[...document.querySelectorAll("a.linkish")].find((node) => (node.getAttribute("href") || "").includes(${JSON.stringify(`card=${card}`)}))`))), true)
  await read(`[...document.querySelectorAll("a.linkish")].find((node) => (node.getAttribute("href") || "").includes(${JSON.stringify(`card=${card}`)})).click()`)
  assert.equal(await waitFor(async () => Boolean(await read(`[...document.querySelectorAll(".drawer-head button.linkish")].find((node) => (node.textContent || "").includes(${JSON.stringify(card)}))`))), true)
  await read(`[...document.querySelectorAll(".drawer-head button.linkish")].find((node) => (node.textContent || "").includes(${JSON.stringify(card)})).click()`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("#card-title")`)) && !(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  await read(`[...document.querySelectorAll("a.linkish")].find((node) => (node.getAttribute("href") || "").includes(${JSON.stringify(`card=${card}`)})).click()`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("[aria-label='Session log']")`))), true)
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
  assert.equal(await waitFor(async () => (await read(`document.activeElement === document.body`)) === false), true)
  const paint = async (label: string) => {
    for (const width of [1280, 390]) {
      await send("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 800, deviceScaleFactor: width === 390 ? 2 : 1, mobile: width === 390 })
      for (const theme of ["dark", "light"] as const) {
        await read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`)
        assert.deepEqual(await axe(), [], `${label} ${theme} ${width}`)
      }
    }
  }
  await read(`location.hash = "#/activity&session=ses_7f3a"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Hello log")), true)
  await paint("live")
  const started = new Date().toISOString()
  appendFileSync(join(liveRoot, `state/activity/${started.slice(0, 10)}.ndjson`), JSON.stringify({ ts: started, session: "ses_fresh", role: "builder", type: "start", model: "gpt-5.5", card: "T-1" }) + "\n")
  await read(`location.hash = "#/activity&session=ses_fresh"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("hasn't written anything yet")), true)
  assert.equal(String(await read(`document.body.innerText`)).includes("Started with gpt-5.5"), true)
  assert.equal(await read(`document.body.innerText.includes("Recorded before full logs")`), false)
  await paint("just-started")
  await read(`location.hash = "#/activity&session=ses_legacy"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Recorded before full logs")), true)
  await paint("legacy")
  await read(`location.hash = "#/activity&session=ses_missing"`)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("This log was deleted.")), true)
  await paint("deleted")
  const paused: string[] = []
  session.ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { method?: string; params?: { requestId?: string; request?: { url?: string } } }
    if (message.method !== "Fetch.requestPaused" || !message.params?.requestId) return
    const url = message.params.request?.url ?? ""
    if (url.includes("/api/session/") && url.includes("/log")) paused.push(message.params.requestId)
    else void send("Fetch.continueRequest", { requestId: message.params.requestId }).catch(() => undefined)
  })
  await send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] })
  await read(`location.hash = "#/activity&session=ses_block"`)
  assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector("[aria-label='Loading log']")`))), true)
  await paint("loading")
  const pending = paused.splice(0)
  for (const requestId of pending) await send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => undefined)
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Couldn't load this log")), true)
  await paint("couldn't-load")
  await send("Fetch.disable").catch(() => undefined)
  const { startWeb: startAgain } = await import("../../src/web/server.ts")
  writeFileSync(join(project.dir, ".board/config.yaml"), readFileSync(join(project.dir, ".board/config.yaml"), "utf8").replace(/show:\s*\[[^\]]*\]/g, "show: []"), "utf8")
  const gated = await startAgain({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  t.after(() => gated.close())
  await send("Page.navigate", { url: `http://127.0.0.1:${gated.port}/legacy#t=${gated.token}&screen=activity&session=ses_7f3a` })
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("Not recorded")), true)
  await paint("gated")
  const quiet = await startAgain({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  t.after(() => quiet.close())
  await send("Page.navigate", { url: `http://127.0.0.1:${quiet.port}/legacy#t=${quiet.token}&screen=activity&session=ses_7f3a` })
  assert.equal(await waitFor(async () => String(await read(`document.body.innerText`)).includes("hidden on read-only links")), true)
  await paint("read-only")
})
