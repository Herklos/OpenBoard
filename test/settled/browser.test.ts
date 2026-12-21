import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { drainInbox } from "../../src/inbox.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { foldQuestions } from "../../src/routing/questions.ts"
import { readSettledAcks, settledView } from "../../src/routing/settled.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { Board } from "../../src/store.ts"
import { A, approvedSpecAndTask, attachChromePage, findChrome, stylesReadySource, tmpProject, openChromeSession } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
const PLANNER = { session: "s-plan", model: "anthropic/claude-opus-5-5-unbroken-model-identifier-0123456789abcdef", agent: "planner" }

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "settled-ui")
  const { ws, send, read } = await openChromeSession(page.webSocketDebuggerUrl, page.close)
  const until = async (expression: string) => {
    const end = Date.now() + 30_000
    while (Date.now() < end) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await page.close() } }
}

test("planner-first questions, settled review, drawer, and settings", { skip: skip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const config = readFileSync(join(boardDir, "config.yaml"), "utf8").replace("enabled: true", "enabled: false")
  writeFileSync(join(boardDir, "config.yaml"), config + "\nrouting:\n  questions: planner_first\n  timeout_minutes: 30\n")
  const board = Board.open(project.log, loadConfig(boardDir))
  const seeded = approvedSpecAndTask({ board } as Parameters<typeof approvedSpecAndTask>[0])
  const task = seeded.task.id
  board.claim("builder", A, task)
  board.block(A.session, task, "question", "Which library?", "technical")
  board.requestApproval(A.session, task, "the check is not green")
  board.decide(task, "reject", "not yet")
  const heldRef = foldQuestions(board.events, task).find((item) => item.question === "Which library?")!.ref
  plannerAnswerQuestion(board, boardDir, task, heldRef, "None, rule OB7.", PLANNER)
  const other = board.file({ kind: "task", title: "Route a question", cites: [seeded.s.id] }, "planner")
  board.claim("builder", A, other.id)
  board.block(A.session, other.id, "question", "Retry count?", "technical")
  const retryRef = foldQuestions(board.events, other.id).find((item) => item.question === "Retry count?")!.ref
  board.release(A.session, other.id)
  plannerAnswerQuestion(board, boardDir, other.id, retryRef, "Use 3.", PLANNER)
  const retrySeq = foldQuestions(board.events, other.id).find((item) => item.ref === retryRef)!.answerSeq!
  board.overrule({ seq: retrySeq, text: "Use 5.", sendBack: false })
  board.claim("builder", A, other.id)
  const shipQ = `Ship this week? ${"Library".repeat(12)}`
  board.block(A.session, other.id, "question", shipQ, "product")
  const shipRef = foldQuestions(board.events, other.id).find((item) => item.question.startsWith("Ship this week?"))!.ref
  board.release(A.session, other.id)
  board.escalate(other.id, shipRef, "product call", "planner", { role: "planner" })
  const mix = board.file({ kind: "task", title: "Mixed gate", cites: [seeded.s.id] }, "planner")
  board.claim("builder", A, mix.id)
  board.block(A.session, mix.id, "question", "Override the gate?", "technical")
  const mixRef = foldQuestions(board.events, mix.id).find((item) => item.question === "Override the gate?")!.ref
  board.requestApproval(A.session, mix.id, "the check is not green")
  board.escalate(mix.id, mixRef, "needs the owner", "planner", { role: "planner" })
  const extra = board.file({ kind: "task", title: "Keep one open", cites: [seeded.s.id] }, "planner")
  board.claim("builder", A, extra.id)
  board.block(A.session, extra.id, "question", "Cache it?", "technical")
  const extraRef = foldQuestions(board.events, extra.id)[0]!.ref
  board.release(A.session, extra.id)
  plannerAnswerQuestion(board, boardDir, extra.id, extraRef, "Yes.", PLANNER)
  const stay = board.file({ kind: "task", title: "Stay focused", cites: [seeded.s.id] }, "planner")
  board.claim("builder", A, stay.id)
  board.block(A.session, stay.id, "question", "Keep the cache?", "product")
  const stayRef = foldQuestions(board.events, stay.id)[0]!.ref
  board.release(A.session, stay.id)
  board.escalate(stay.id, stayRef, "product call", "planner", { role: "planner" })
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, open: true, write: true }); t.after(() => web.close())
  const land = () => drainInbox(board, boardDir)
  const page = await openChrome(browser)
  const overflow = `document.documentElement.scrollWidth <= window.innerWidth + 1`
  try {
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.querySelector("[data-needs-you]"))`), true)
    const home = String(await page.read(`document.querySelector("[data-needs-you]")?.parentElement?.innerText || ""`))
    assert.match(home, /settled without you/)
    await page.read(`location.hash = "#/needs"; true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".need.q") && document.querySelector(".settled"))`), true)
    const badge = String(await page.read(`document.querySelector("[data-needs] .needs-badge")?.textContent || "0"`))
    const items = Number(await page.read(`document.querySelectorAll("[data-needs-page] .need").length`))
    assert.ok(Number(badge) <= items)
    const filters = String(await page.read(`[...document.querySelectorAll("[aria-label='Filters'] button")].map((b) => b.textContent).join("|")`))
    assert.match(filters, /Settled \d+/)
    assert.match(filters, /All /)
    const all = Number(/All (\d+)/.exec(filters)?.[1] ?? -1)
    const settledN = Number(/Settled (\d+)/.exec(filters)?.[1] ?? 0)
    assert.ok(settledN >= 1)
    assert.ok(all < items + settledN)
    await page.read(`[...document.querySelectorAll("[aria-label='Filters'] button")].find((b) => (b.textContent || "").startsWith("Questions")).click(); true`)
    assert.equal(await page.until(`Boolean(!document.querySelector(".settled") && document.querySelector(".need.q"))`), true)
    await page.read(`[...document.querySelectorAll("[aria-label='Filters'] button")].find((b) => (b.textContent || "").startsWith("Settled")).click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".settled") && !document.querySelector(".need.q"))`), true)
    await page.read(`[...document.querySelectorAll("[aria-label='Filters'] button")].find((b) => (b.textContent || "").startsWith("All")).click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".settled") && document.querySelector(".need.q"))`), true)
    const question = String(await page.read(`document.querySelector(".need.q")?.innerText || ""`))
    assert.match(question, /builder asked/)
    assert.match(question, /planner passed it on/)
    assert.match(question, /you/)
    assert.match(question, /Planner:/)
    assert.match(question, /product call/)
    assert.match(question, /builder asks · written by the agent/)
    assert.match(question, /is waiting on this/)
    const narrow = async (expectQuestion: boolean) => {
      for (const width of [320, 390, 820]) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 820 })
        for (const theme of ["dark", "light"] as const) {
          await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
          await page.read(`location.hash = "#/needs"; true`)
          assert.equal(await page.until(expectQuestion ? `Boolean(document.querySelector(".need.q"))` : `Boolean(document.querySelector(".settled"))`), true)
          if (expectQuestion) assert.match(String(await page.read(`document.querySelector(".need.q")?.innerText || ""`)), /Ship this week/)
          const wide = Boolean(await page.read(overflow))
          assert.equal(wide, true, `${theme} ${width}`)
          const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id + " " + item.impact + " " + item.help))`) as string[]
          assert.deepEqual(axe, [], `${theme} ${width} ${JSON.stringify(axe)}`)
        }
      }
    }
    await page.read(stylesReadySource)
    await page.read(`${axeSource}\n;void 0`)
    const mixed = String(await page.read(`(() => { const card = [...document.querySelectorAll("article.need:not(.q)")].find((el) => (el.innerText || "").includes("Override the gate?")); return card ? card.innerText : "" })()`))
    assert.match(mixed, /needs the owner/)
    await page.read(`(() => { const card = [...document.querySelectorAll("article.need:not(.q)")].find((el) => (el.innerText || "").includes("Override the gate?")); card.querySelector("textarea").click(); return true })()`)
    assert.equal(await page.read(`!document.querySelector(".drawer")`), true)
    await narrow(true)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.read(`document.querySelector(".need.q .q-acts .btn-accent").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".need.q .q-err"))`), true)
    const described = String(await page.read(`document.querySelector(".need.q .q-acts .btn-accent").getAttribute("aria-describedby") || ""`))
    const errId = String(await page.read(`document.querySelector(".need.q .q-err")?.id || ""`))
    assert.equal(described, errId)
    assert.ok(errId)
    await page.read(`(() => { const area = document.querySelector(".need.q textarea"); area.value = "Not this week."; area.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    await page.read(`document.querySelector("article.need.q").focus(); true`)
    assert.equal(await page.read(`document.activeElement === document.querySelector("article.need.q")`), true)
    await page.read(`document.querySelector(".need.q .q-acts .btn-accent").focus(); true`)
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
    assert.equal(await page.until(`(document.querySelector(".toast")?.textContent || "").includes("queued")`), true)
    assert.match(String(await page.read(`document.querySelector(".need.q .btn-accent")?.textContent || ""`)), /Queued/)
    await page.read(`(() => { const area = [...document.querySelectorAll(".need.q textarea")].find((node) => (node.closest("article")?.innerText || "").includes("Keep the cache")); area.focus(); area.value = "Yes keep it."; area.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    assert.equal(await page.read(`document.activeElement?.tagName === "TEXTAREA" && (document.activeElement.closest("article")?.innerText || "").includes("Keep the cache")`), true)
    await land()
    assert.equal(await page.until(`!(document.body.innerText || "").includes("Ship this week")`), true)
    assert.equal(foldQuestions(board.events, other.id).find((item) => item.question.startsWith("Ship this week?"))?.answer, "Not this week.")
    assert.equal(await page.read(`document.activeElement?.tagName === "TEXTAREA" && (document.activeElement.closest("article")?.innerText || "").includes("Keep the cache") && document.activeElement.value === "Yes keep it."`), true)
    const settled = String(await page.read(`document.querySelector(".settled")?.innerText || ""`))
    assert.match(settled, /Settled without you/)
    const week = settledView(board, boardDir).week
    const pct = Math.round((week.overruleRate ?? 0) * 100)
    assert.match(settled, new RegExp(`Last 7 days: ${week.settled} settled · ${week.overruled} overruled \\(${pct}%\\)`))
    const order = await page.read(`(() => {
      const page = document.querySelector("[data-needs-page]")
      const settled = document.querySelector(".settled")
      const rejected = document.querySelector("[data-rejected-files]")
      const rules = [...page.querySelectorAll("h2")].find((h) => (h.textContent || "").includes("Context"))
      const questions = [...page.querySelectorAll("h2")].find((h) => (h.textContent || "").trim().startsWith("Questions"))
      const pos = (el) => el ? el.getBoundingClientRect().top : -1
      return { q: pos(questions), rules: pos(rules), s: pos(settled), r: rejected ? pos(rejected) : 1e9 }
    })()`) as { q: number; rules: number; s: number; r: number }
    assert.ok(order.s > order.q)
    if (order.rules > 0) assert.ok(order.s > order.rules)
    assert.ok(order.s < order.r)
    await page.read(`document.querySelector(".settled [aria-label^='Details']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".settled .s-dl"))`), true)
    await page.read(`document.querySelector(".settled [aria-label^='Overrule:']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".settled .s-form"))`), true)
    await page.read(`(() => { const cancel = document.querySelector(".settled .s-form .btn-ghost"); cancel.focus(); cancel.click(); return true })()`)
    assert.equal(await page.until(`(document.activeElement?.getAttribute("aria-label") || "").startsWith("Overrule")`), true)
    await page.read(`document.querySelector(".settled [aria-label^='Overrule:']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".settled .s-form"))`), true)
    const form = String(await page.read(`document.querySelector(".settled .s-form")?.innerText || ""`))
    assert.match(form, /Ready|moved|hasn't used|answer/)
    const back = Boolean(await page.read(`!![...document.querySelectorAll(".settled .s-form label")].find((el) => (el.textContent || "").includes("Send card back to Ready"))`))
    assert.equal(back, true)
    assert.match(form, /Cannot show whether|already used|has moved on/)
    await page.read(`(() => { const box = document.querySelector(".settled .s-form input[type=checkbox]"); box.click(); return box.checked })()`)
    await page.read(`document.querySelector(".settled .s-form .btn-accent").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector(".settled .q-err"))`), true)
    await page.read(`(() => { const area = document.querySelector(".settled .s-form textarea"); area.value = "Use the stdlib."; area.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    await page.read(`document.querySelector(".settled .s-form .btn-accent").click(); true`)
    assert.equal(await page.until(`(document.querySelector(".toast")?.textContent || "").includes("Overruled")`), true)
    await land()
    assert.equal(await page.until(`(document.querySelector(".settled")?.innerText || "").includes("Use the stdlib.")`), true)
    assert.equal(foldQuestions(board.events, task).some((item) => item.overruledAnswer === "Use the stdlib."), true)
    assert.equal(board.get(task).run.phase, "queued")
    await page.read(`document.querySelector(".settled [aria-label^='Fine:']").click(); true`)
    assert.equal(await page.until(`(document.querySelector(".toast")?.textContent || "").includes("queued")`), true)
    await land()
    assert.equal(await page.until(`Boolean(document.querySelector(".settled .pill-ok"))`), true)
    assert.ok(readSettledAcks(boardDir).size >= 1)
    await page.read(`document.querySelector(".need .btn-ghost, .settled .idchip").click(); true`)
    await page.read(`(() => { const chip = document.querySelector(".settled .idchip"); if (chip) chip.click(); return true })()`)
    assert.equal(await page.until(`Boolean(document.querySelector(".drawer")) && (document.querySelector(".drawer")?.innerText || "").includes("answered without you")`), true)
    const drawer = String(await page.read(`document.querySelector(".drawer")?.innerText || ""`))
    assert.match(drawer, /answered without you/)
    assert.match(drawer, /Use 5\.|Use the stdlib\./)
    await page.read(`document.querySelector(".drawer [aria-label='Close (Esc)']")?.click(); true`)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/settings&t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.querySelector("[data-questions-settings]")) && [...document.querySelectorAll("[data-settings] h2")].some((node) => node.textContent === "Runner")`), true)
    const place = await page.read(`(() => {
      const heads = [...document.querySelectorAll("[data-settings] h2")].map((h) => h.textContent || "")
      return heads
    })()`) as string[]
    const qi = place.indexOf("Questions")
    assert.ok(qi > place.indexOf("Appearance") && qi < place.indexOf("Runner"))
    assert.equal(await page.read(`document.querySelector("[data-questions-settings] input[value='planner_first']")?.checked === true`), true)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    assert.equal(await page.until(`Boolean(document.querySelector("[data-timeout-minutes]"))`), true)
    assert.match(String(await page.read(`document.querySelector("[data-timeout-minutes]")?.closest("label")?.innerText || ""`)), /minutes/)
    const timeoutWidth = Number(await page.read(`document.querySelector("[data-timeout-minutes]").getBoundingClientRect().width`))
    assert.ok(timeoutWidth >= 60, String(timeoutWidth))
    assert.equal(await page.read(overflow), true)
    await page.read(`(() => { window.__settingsPuts = []; const orig = window.fetch.bind(window); window.fetch = async (input, init) => { const url = typeof input === "string" ? input : input.url; const res = await orig(input, init); if (init && String(init.method || "").toUpperCase() === "PUT" && url.includes("/api/settings")) window.__settingsPuts.push({ status: res.status, body: String(init.body || "") }); return res }; return true })()`)
    await page.read(`document.querySelector("[data-timeout-minutes]").focus(); true`)
    assert.equal(await page.read(`document.activeElement === document.querySelector("[data-timeout-minutes]")`), true)
    await page.read(`(() => { const input = document.querySelector("[data-timeout-minutes]"); input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); return true })()`)
    assert.equal(await page.read(`window.__settingsPuts.length`), 0)
    await page.read(`(() => { const input = document.querySelector("[data-timeout-minutes]"); input.value = "15"; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); return true })()`)
    await page.read(`${axeSource}\n;void 0`)
    const timeoutAxe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id + " " + item.impact + " " + item.help))`) as string[]
    assert.deepEqual(timeoutAxe, [], JSON.stringify(timeoutAxe))
    assert.equal(await page.read(`document.querySelector("[data-timeout-minutes]")?.value`), "15")
    assert.equal(await page.until(`(document.querySelector(".toast")?.textContent || "").includes("15 minutes")`), true)
    assert.match(readFileSync(join(boardDir, "config.yaml"), "utf8"), /timeout_minutes: 15/)
    await page.read(`document.querySelector("[data-questions-settings] input[value='owner']").click(); true`)
    assert.equal(await page.until(`(document.querySelector(".toast")?.textContent || "").includes("comes to you")`), true)
    assert.match(readFileSync(join(boardDir, "config.yaml"), "utf8"), /questions: owner/)
    await page.read(`(() => { const input = document.querySelector("#max_sessions_per_day"); input.focus(); input.value = "4"; input.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
    assert.equal(await page.until(`document.querySelector("#max_sessions_per_day")?.value === "4"`), true)
    await page.read(`document.querySelector("#max_sessions_per_day").dispatchEvent(new FocusEvent("focusout", { bubbles: true })); true`)
    assert.equal(await page.until(`window.__settingsPuts.some((row) => row.body.includes("runner.max_sessions_per_day") && row.status === 200)`), true)
    assert.equal(await page.read(`window.__settingsPuts.some((row) => row.status === 409)`), false)
    assert.match(readFileSync(join(boardDir, "config.yaml"), "utf8"), /max_sessions_per_day: 4/)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#/needs&t=${web.token}` })
    await page.read(stylesReadySource)
    await page.read(`${axeSource}\n;void 0`)
    for (const width of [1280, 820, 390, 320]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 800 : 900, deviceScaleFactor: 1, mobile: width === 390 })
      for (const theme of ["dark", "light"] as const) {
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(`location.hash = "#/needs"; true`)
        assert.equal(await page.until(`Boolean(document.querySelector(".settled"))`), true)
        const wide = Boolean(await page.read(overflow))
        assert.equal(wide, true, `${theme} ${width}`)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id + " " + item.impact + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${JSON.stringify(axe)}`)
      }
    }
  } finally {
    await page.close()
    board.close()
  }
})
