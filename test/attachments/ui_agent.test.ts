import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { boardAttach } from "../../src/attachments/agent.ts"
import { putBytes } from "../../src/attachments/store.ts"
import { recordAttachments } from "../../src/attachments/view.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { runTool, TOOLS } from "../../src/tools.ts"
import { applyAttachmentTimeline, attachedDetail, attachmentGroups, authorLabel, captionText, fileMark, sessionOrdinals, youAttached, type AttachRow } from "../../src/web/app/attachments/lines.ts"
import { groupEvents, type TimelineEvent } from "../../src/web/app/model.ts"
import { A, B, PASS, approvedSpecAndTask, attachChromePage, findChrome, stylesReadySource, tmpBoard, tmpProject } from "../helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
const hostile = "<img src=x onerror=alert(1)>"

const row = (name: string, purpose?: AttachRow["purpose"], role?: string): AttachRow => ({ name, ...(purpose ? { purpose } : {}), ...(role ? { role } : {}) })

test("groups run Inputs, Outputs, Evidence and hide empty groups", () => {
  const groups = attachmentGroups([
    row("out.txt", "output", "builder"),
    row("old.png"),
    row("proof.png", "evidence", "reviewer"),
    row("yours.txt", "input"),
  ])
  assert.deepEqual(groups.map((group) => group.title), ["Inputs", "Outputs", "Evidence"])
  assert.deepEqual(groups[0]!.items.map((item) => item.name), ["old.png", "yours.txt"])
  assert.deepEqual(attachmentGroups([row("only.log", "output", "builder")]).map((group) => group.title), ["Outputs"])
  assert.deepEqual(attachmentGroups([]), [])
})

test("author, caption, and timeline lines", () => {
  assert.equal(authorLabel("reviewer"), "reviewer")
  assert.equal(authorLabel(undefined), "you")
  assert.equal(authorLabel("roadmapper"), "roadmapper")
  const at = "2026-04-02T13:29:00.000Z"
  assert.equal(captionText({ name: "after.png", purpose: "evidence", role: "reviewer", session: "s-review", model: "grok-4.7 (xai)", at, note: "passes" }, 2), "Evidence · reviewer · session 2 · grok-4.7 (xai) · 13:29")
  assert.equal(captionText({ name: "mine.png", at: "2026-04-02T13:28:00.000Z" }), "Input · you · 13:28")
  assert.equal(captionText({ name: "x.png", purpose: "output", role: "builder", session: "ses-long-id", at }), "Output · builder · ses-long · 13:29")
  assert.equal(attachedDetail([{ name: "a", purpose: "evidence" }, { name: "b", purpose: "evidence" }, { name: "c", purpose: "evidence" }]), "Attached 3 evidence files: a, b, c")
  assert.equal(attachedDetail([{ name: "a", purpose: "output" }, { name: "b", purpose: "evidence" }]), "Attached 1 output file, 1 evidence file: a, b")
  assert.equal(youAttached([{ name: "a" }, { name: "b", purpose: "input" }]), "You attached 2 input files")
  assert.equal(fileMark(3), "· 3 files")
  assert.equal(fileMark(1), "· 1 file")
})

test("timeline marks a session and a person's uploads", () => {
  const events: TimelineEvent[] = [
    { seq: 1, t: "2026-04-02T13:28:00.000Z", verb: "filed", kind: "status" },
    { seq: 2, t: "2026-04-02T13:29:00.000Z", verb: "Claimed", kind: "status", session: "s-rev", role: "reviewer" },
    { seq: 3, t: "2026-04-02T13:29:10.000Z", verb: "Attached", kind: "attach", session: "s-rev", role: "reviewer", target: "a", reason: "evidence" },
    { seq: 4, t: "2026-04-02T13:29:11.000Z", verb: "Attached", kind: "attach", session: "s-rev", role: "reviewer", target: "b", reason: "evidence" },
    { seq: 5, t: "2026-04-02T13:29:12.000Z", verb: "Attached", kind: "attach", session: "s-rev", role: "reviewer", target: "c", reason: "evidence" },
    { seq: 6, t: "2026-04-02T13:28:30.000Z", verb: "Attached", kind: "attach", target: "one.txt", reason: "input" },
    { seq: 7, t: "2026-04-02T13:28:31.000Z", verb: "Attached", kind: "attach", target: "two.txt", reason: "input" },
  ]
  assert.equal(sessionOrdinals(events).get("s-rev"), 1)
  const groups = applyAttachmentTimeline(groupEvents(events), events)
  const session = groups.find((group) => group.key === "session:s-rev")!
  assert.match(session.steps, /· 3 files/)
  assert.equal(session.events.some((event) => event.verb === "Attached 3 evidence files: a, b, c"), true)
  assert.equal(groups.some((group) => group.label === "You attached 2 input files"), true)
  assert.equal(groups.some((group) => group.label.startsWith("Attached ")), false)
})

test("recordAttachments carries agent fields and board_get stays the same", () => {
  const t = tmpBoard()
  try {
    const { task } = approvedSpecAndTask(t)
    const png = join(t.dir, "shot.png")
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]))
    t.board.note("attachment_added", { id: task.id, sha256: "ab".repeat(32), name: "note.txt", type: "text/plain", bytes: 4 })
    t.board.claim("builder", A, task.id)
    const who = { ...A, root: t.dir, model: "grok-4.7 (xai)" }
    boardAttach.run(t.board, who, { id: task.id, path: png, purpose: "evidence", note: "the screen" })
    t.board.close()
    const board = Board.open(t.logPath, loadConfig(join(t.dir, "b")))
    try {
      const got = recordAttachments(t.logPath, loadConfig(join(t.dir, "b")), task.id)
      const human = got.attachments?.find((item) => item.name === "note.txt")
      const agent = got.attachments?.find((item) => item.name === "shot.png")
      assert.equal(human?.purpose, undefined)
      assert.equal(human?.role, undefined)
      assert.equal(human?.note, undefined)
      assert.match(human?.at ?? "", /T/)
      assert.equal(agent?.purpose, "evidence")
      assert.equal(agent?.role, "builder")
      assert.equal(agent?.session, A.session)
      assert.equal(agent?.model, "grok-4.7 (xai)")
      assert.equal(agent?.note, "the screen")
      assert.match(agent?.at ?? "", /T/)
      const read = TOOLS.find((tool) => tool.name === "board_get")!
      const view = runTool(read, board, A, { id: task.id })
      const body = JSON.parse(view.text) as { attachments?: Record<string, unknown>[] }
      const file = body.attachments?.find((item) => item.name === "shot.png")
      assert.equal(file?.purpose, "evidence")
      assert.equal(file?.by, "builder")
      assert.equal(file?.session, A.session)
      assert.equal("note" in (file ?? {}), false)
      assert.equal("model" in (file ?? {}), false)
      assert.equal("role" in (file ?? {}), false)
    } finally { board.close() }
  } finally { /* closed above */ }
})

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "att-agent")
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try { await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) }) } catch (error) { await page.close(); throw error }
  let seq = 0
  const pending = new Map<number, (message: { result?: { result?: { value?: unknown } } }) => void>()
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } } }
    if (typeof message.id === "number") pending.get(message.id)?.(message)
    if (typeof message.id === "number") pending.delete(message.id)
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
  const until = async (expression: string) => {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await page.close() } }
}

test("the drawer groups agent files, notes, captions and timeline", { skip: skip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const board = Board.open(project.log, loadConfig(boardDir))
  const spec = board.file({ kind: "spec_row", title: "Slug" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = board.file({ kind: "task", title: "Make slug() hyphenate", cites: [spec.id] }, "planner")
  board.submit("s-split", spec.id, { summary: "tasks" })
  const shot = putBytes(boardDir, png)
  board.note("attachment_added", { id: task.id, sha256: shot.sha256, name: "mine.png", type: "image/png", bytes: shot.bytes })
  const evil = join(project.dir, "evil.html")
  const patch = join(project.dir, `${hostile}.txt`)
  const proof = join(project.dir, "after.png")
  writeFileSync(evil, "<p>no</p>")
  writeFileSync(patch, "patch")
  writeFileSync(proof, Buffer.concat([png, Buffer.from("z")]))
  board.claim("builder", { ...A, model: "grok-4.7 (xai)" }, task.id)
  const builder = { ...A, model: "grok-4.7 (xai)", root: project.dir }
  runTool(boardAttach, board, builder, { id: task.id, path: patch, purpose: "output", note: hostile })
  runTool(boardAttach, board, builder, { id: task.id, path: evil, purpose: "output" })
  board.submit(A.session, task.id, { evidence: PASS })
  board.claim("reviewer", { ...B, model: "gpt-6.2-sol (openai)" }, task.id)
  const reviewer = { ...B, model: "gpt-6.2-sol (openai)", root: project.dir }
  runTool(boardAttach, board, reviewer, { id: task.id, path: proof, purpose: "evidence", note: "After: e-hero" })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("h1")`), true)
    await page.read(`location.hash = ${JSON.stringify(`#/board&card=${task.id}`)}; true`)
    assert.equal(await page.until(`document.querySelector(".drawer h4")`), true)
    const heads = await page.read(`[...document.querySelectorAll(".drawer h4")].map((node) => node.textContent.replace(/\\s+/g, " ").trim())`) as string[]
    assert.deepEqual(heads, ["Inputs 1", "Outputs 2", "Evidence 1", "Part of"])
    const openRemoves = Number(await page.read(`document.querySelectorAll(".drawer .att-x, .drawer button[aria-label^='Remove ']").length`))
    const openFiles = Number(await page.read(`document.querySelectorAll(".drawer .att-n, .drawer .att-th").length`))
    assert.ok(openRemoves > 0)
    assert.ok(openFiles > 0)
    const labels = await page.read(`[...document.querySelectorAll(".att-by, .att-who")].map((node) => node.textContent.replace(/\\s+/g, " ").trim())`) as string[]
    assert.ok(labels.includes("you"))
    assert.ok(labels.includes("builder"))
    assert.ok(labels.includes("reviewer"))
    const described = await page.read(`(() => {
      const link = [...document.querySelectorAll(".att-w a")].find((node) => node.textContent.includes(".txt"))
      const id = link?.getAttribute("aria-describedby")
      const note = id ? document.getElementById(id) : null
      return { id, note: note?.textContent, html: note?.innerHTML, name: link?.querySelector(".att-n")?.textContent, dir: note?.getAttribute("dir") }
    })()`) as { id: string; note: string; html: string; name: string; dir: string }
    assert.equal(described.note, hostile)
    assert.equal(described.html.includes("<img"), false)
    assert.equal(described.name, `${hostile}.txt`)
    assert.equal(described.dir, "auto")
    const download = await page.read(`(() => {
      const link = [...document.querySelectorAll(".drawer a")].find((node) => node.textContent.includes("evil.html"))
      return { download: link?.getAttribute("download"), href: link?.getAttribute("href") }
    })()`) as { download: string; href: string }
    assert.equal(download.download, "evil.html")
    assert.equal(download.href, "#")
    await page.read(`document.querySelector(".att-th[aria-label*='reviewer']")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".lb-cap")`), true)
    const cap = String(await page.read(`document.querySelector(".lb-cap")?.innerText`))
    assert.match(cap, /Evidence · reviewer · session \d+ · gpt-6\.2-sol \(openai\) · \d{2}:\d{2}/)
    assert.match(cap, /After: e-hero/)
    assert.equal(await page.read(`document.querySelector(".lb-cap .att-note")?.innerHTML.includes("<img")`), false)
    const box = await page.read(`(() => {
      const img = document.querySelector(".lb")?.getBoundingClientRect()
      const cap = document.querySelector(".lb-cap")?.getBoundingClientRect()
      return img && cap ? { gap: cap.top - img.bottom, h: img.height } : { gap: 999, h: 999 }
    })()`) as { gap: number; h: number }
    assert.ok(box.gap <= 40 && box.gap >= -1, JSON.stringify(box))
    assert.ok(box.h < 120, JSON.stringify(box))
    await page.read(`document.querySelector("[data-lb-close]")?.click(); true`)
    assert.equal(await page.until(`!document.querySelector(".lb-cap")`), true)
    const files = String(await page.read(`[...document.querySelectorAll(".timeline-toggle")].map((node) => node.textContent).join("\\n")`))
    assert.match(files, /· \d+ file/)
    const probe = String(await page.read(`(() => {
      const node = [...document.querySelectorAll(".timeline-toggle")].find((el) => el.getAttribute("aria-expanded") === "false")
      if (!node) return ""
      node.dataset.probe = "t"
      return node.getAttribute("aria-expanded")
    })()`))
    assert.equal(probe, "false")
    await page.read(`document.querySelector(".timeline-toggle[data-probe=t]").click(); true`)
    assert.equal(await page.until(`document.querySelector(".timeline-toggle[data-probe=t]")?.getAttribute("aria-expanded") === "true"`), true)
    assert.match(String(await page.read(`document.querySelector(".timeline-toggle[data-probe=t]")?.parentElement?.innerText || ""`)), /Attached \d+/)
    await page.read(`(() => {
      document.querySelectorAll("[aria-current],[aria-selected]").forEach((node) => { node.removeAttribute("aria-current"); node.removeAttribute("aria-selected") })
      document.querySelector(".timeline-toggle[data-probe=t]").focus()
      return document.activeElement === document.querySelector(".timeline-toggle[data-probe=t]")
    })()`)
    const beforeEnter = String(await page.read(`document.querySelector(".timeline-toggle[data-probe=t]").getAttribute("aria-expanded")`))
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await new Promise((resolve) => setTimeout(resolve, 60))
    const afterEnter = String(await page.read(`document.querySelector(".timeline-toggle[data-probe=t]").getAttribute("aria-expanded")`))
    assert.notEqual(afterEnter, beforeEnter)
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(String(await page.read(`document.querySelector(".timeline-toggle[data-probe=t]").getAttribute("aria-expanded")`)), afterEnter)
    assert.equal(await page.until(`document.body.innerText.includes("Attached 1 evidence file: after.png")`), true)
    assert.match(String(await page.read(`document.body.innerText`)), /You attached 1 input file/)
    await page.read(axeSource)
    await page.read(stylesReadySource)
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        const axe = await page.read(`axe.run(document.querySelector(".drawer"), { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
        const wide = await page.read(`document.documentElement.scrollWidth <= window.innerWidth + 1`)
        assert.equal(wide, true, `${theme} ${width}`)
      }
    }
    const later = Board.open(project.log, loadConfig(boardDir))
    const extra = join(project.dir, "more.png")
    writeFileSync(extra, Buffer.concat([png, Buffer.from("q")]))
    const second = join(project.dir, "third.png")
    writeFileSync(second, Buffer.concat([png, Buffer.from("w")]))
    const third = join(project.dir, "fourth.png")
    writeFileSync(third, Buffer.concat([png, Buffer.from("e")]))
    runTool(boardAttach, later, reviewer, { id: task.id, path: extra, purpose: "evidence" })
    runTool(boardAttach, later, reviewer, { id: task.id, path: second, purpose: "evidence" })
    runTool(boardAttach, later, reviewer, { id: task.id, path: third, purpose: "evidence" })
    later.close()
    assert.equal(await page.until(`[...document.querySelectorAll(".drawer [aria-live]")].some((node) => node.textContent.includes("Reviewer attached 3 evidence files"))`), true)
    const finished = Board.open(project.log, loadConfig(boardDir))
    finished.verify(B.session, task.id, { verdict: "accept" })
    finished.close()
    assert.equal(await page.until(`document.querySelectorAll(".drawer .att-n, .drawer .att-th").length > 0 && document.querySelectorAll(".drawer .att-x, .drawer button[aria-label^='Remove ']").length === 0`), true)
  } finally {
    await page.close()
    await web.close()
  }
})
