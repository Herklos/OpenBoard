import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { cardVersions } from "../../src/card-version.ts"
import { loadConfig } from "../../src/config.ts"
import { decisionSeen, pendingHash } from "../../src/inbox.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { Board } from "../../src/store.ts"
import { choosePayload, decidePayload } from "../../src/web/app/model.ts"
import { approveBody } from "../../src/web/app/ui/action.ts"
import { attachChromePage, findChrome, tmpProject, waitFor } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

test("action buttons keep contrast at 1440, 820 and 390 in both themes", async (t) => {
  const chrome = findChrome()
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Ship the digest" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await attachChromePage(chrome, "web-action-feedback")
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try { await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) }) } catch (error) { await page.close(); throw error }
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
  try {
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1440, 820, 390] as const) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=needs` })
        await waitFor(async () => String(await read(`document.querySelector("[data-action='approve']")?.textContent ?? ""`) ?? "").includes("Approve"), { timeout: 30_000, interval: 50 })
        await read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await read(axeSource)
        const box = await read(`(() => {
          const button = document.querySelector("[data-action='approve']")
          const style = button ? getComputedStyle(button) : null
          const toast = getComputedStyle(document.querySelector(".toast") || document.body)
          const delay = getComputedStyle(document.documentElement).getPropertyValue("--ob-act-delay").trim()
          const bottom = getComputedStyle(document.querySelector(".toast") || document.documentElement).bottom
          return { text: button?.textContent?.trim() ?? "", minWidth: style?.minWidth ?? "", delay, live: Boolean(document.querySelector("[data-live='polite']")), bottom }
        })()`) as { text: string; minWidth: string; delay: string; live: boolean; bottom: string }
        assert.equal(box.text, "Approve", `${theme} ${width}`)
        assert.equal(box.delay, "150ms", `${theme} ${width}`)
        assert.equal(box.live, true)
        assert.notEqual(box.minWidth, "0px")
        if (width === 390) {
          const bottom = await read(`(() => { const node = document.createElement("div"); node.className = "toast"; document.body.append(node); const value = getComputedStyle(node).bottom; node.remove(); return value })()`)
          assert.equal(bottom, "68px", theme)
        }
        const axe = await read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
    const hang = `(() => {
      const orig = window.fetch.bind(window)
      window.fetch = (input, init) => String(input).includes("/api/action") ? new Promise(() => {}) : orig(input, init)
      return true
    })()`
    const snap = async (selector: string) => await read(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)})
      if (!button) return { missing: true }
      const before = getComputedStyle(button).filter
      const text = button.textContent
      button.click()
      return {
        disabled: button.disabled,
        busy: button.getAttribute("aria-busy"),
        state: button.getAttribute("data-state"),
        changed: getComputedStyle(button).filter !== before || button.textContent !== text,
      }
    })()`) as { missing?: boolean; disabled: boolean; busy: string | null; state: string | null; changed: boolean }
    const check = (shot: { missing?: boolean; disabled: boolean; busy: string | null; state: string | null; changed: boolean }) => {
      assert.equal(shot.missing, undefined)
      assert.equal(shot.disabled, true)
      assert.ok(shot.busy === "true" || shot.state === "pending")
      assert.equal(shot.changed, true)
    }
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
    await waitFor(async () => Boolean(await read(`document.querySelector(".bcard [data-action]")`)), { timeout: 30_000, interval: 50 })
    await read(hang)
    check(await snap(".bcard [data-action]"))
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/?fresh=1#t=${web.token}&screen=needs` })
    await waitFor(async () => String(await read(`document.querySelector("[data-needs-page] [data-action='approve']")?.textContent ?? ""`) ?? "").includes("Approve"), { timeout: 30_000, interval: 50 })
    await read(hang)
    check(await snap("[data-needs-page] [data-action='approve']"))
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("one-tap board actions post the approve and choose bodies the server accepts", async (t) => {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  const chrome = findChrome()
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Cache spec" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  const asked = board.file({ kind: "task", title: "Which chip?", cites: [spec.id] }, "owner")
  board.claim("builder", { session: "s-q", model: "openai/gpt", agent: "builder" }, asked.id)
  board.requestApproval("s-q", asked.id, "Which chip?", { summary: "Which chip?", options: [{ id: "keep", label: "Keep", recommended: true }, { id: "drop", label: "Drop" }] })
  const proof = board.file({ kind: "task", title: "Probe the cache", workflow: "spike", domain: "engineering" }, "owner")
  board.claim("planner", { session: "s-spike", model: "anthropic/claude", agent: "planner" }, proof.id)
  board.submit("s-spike", proof.id, { summary: "found it", evidence: { check: "ping", exit_code: 0 } })
  const versions = cardVersions(board.events)
  const chooseSeen = pendingHash(board.get(asked.id))
  const approveSeen = decisionSeen(board.get(proof.id))
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await attachChromePage(chrome, "web-action-tap")
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try { await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) }) } catch (error) { await page.close(); throw error }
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
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
    assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector(".bcard [data-action='choose']") && document.querySelector(".bcard [data-action='approve']")`)), { timeout: 30_000, interval: 50 }), true)
    await read(`(() => {
      const orig = window.fetch.bind(window)
      window.__tap = []
      window.fetch = async (input, init) => {
        const res = await orig(input, init)
        if (String(input).includes("/api/action") && init && init.body) window.__tap.push({ body: JSON.parse(String(init.body)), status: res.status })
        return res
      }
      return true
    })()`)
    await read(`(() => { document.querySelector(".bcard [data-action='choose']").click(); document.querySelector(".bcard [data-action='approve']").click(); return true })()`)
    let rows: { body: Record<string, unknown>; status: number }[] = []
    assert.equal(await waitFor(async () => {
      rows = (await read(`window.__tap`) ?? []) as { body: Record<string, unknown>; status: number }[]
      return rows.length >= 2
    }, { timeout: 10_000, interval: 50 }), true)
    const choose = rows.find((row) => row.body.action === "choose")
    const approve = rows.find((row) => row.body.action === "approve")
    assert.ok(choose && approve)
    assert.equal(choose.status, 202)
    assert.equal(approve.status, 202)
    assert.deepEqual(choose.body, approveBody(choosePayload(asked.id, "keep", chooseSeen), versions.get(asked.id), String(choose.body.clickId)))
    assert.deepEqual(approve.body, approveBody(decidePayload("approve", proof.id, approveSeen), versions.get(proof.id), String(approve.body.clickId)))
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})

test("Needs-me choose posts action choose, and approve and reject keep theirs", async (t) => {
  if (process.env[SB_PROFILE] || process.env[SB_ARGS]) { t.skip("sandbox not usable"); return }
  const chrome = findChrome()
  if (!chrome) { t.skip("no Chrome"); return }
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const spec = board.file({ kind: "spec_row", title: "Cache spec" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  const asked = board.file({ kind: "task", title: "Which chip?", cites: [spec.id] }, "owner")
  board.claim("builder", { session: "s-q", model: "openai/gpt", agent: "builder" }, asked.id)
  board.requestApproval("s-q", asked.id, "Which chip?", { summary: "Which chip?", options: [{ id: "keep", label: "Keep", recommended: true }, { id: "drop", label: "Drop" }] })
  const proof = board.file({ kind: "task", title: "Probe the cache", workflow: "spike", domain: "engineering" }, "owner")
  board.claim("planner", { session: "s-spike", model: "anthropic/claude", agent: "planner" }, proof.id)
  board.submit("s-spike", proof.id, { summary: "found it", evidence: { check: "ping", exit_code: 0 } })
  const other = board.file({ kind: "task", title: "Probe the bus", workflow: "spike", domain: "engineering" }, "owner")
  board.claim("planner", { session: "s-bus", model: "anthropic/claude", agent: "planner" }, other.id)
  board.submit("s-bus", other.id, { summary: "found it", evidence: { check: "ping", exit_code: 0 } })
  const versions = cardVersions(board.events)
  const chooseSeen = pendingHash(board.get(asked.id))
  const approveSeen = decisionSeen(board.get(proof.id))
  const rejectSeen = decisionSeen(board.get(other.id))
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await attachChromePage(chrome, "web-action-needs-choose")
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  try { await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) }) } catch (error) { await page.close(); throw error }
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
  const card = (id: string, action: string) => `[data-needs-page] [data-id=${JSON.stringify(id)}] [data-action=${JSON.stringify(action)}]`
  try {
    await send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&screen=needs` })
    assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector(${JSON.stringify(card(asked.id, "keep"))}) && document.querySelector(${JSON.stringify(card(proof.id, "approve"))}) && document.querySelector(${JSON.stringify(card(other.id, "reject"))})`)), { timeout: 30_000, interval: 50 }), true)
    await read(`(() => {
      const orig = window.fetch.bind(window)
      window.__tap = []
      window.fetch = async (input, init) => {
        const res = await orig(input, init)
        if (String(input).includes("/api/action") && init && init.body) window.__tap.push({ body: JSON.parse(String(init.body)), status: res.status })
        return res
      }
      return true
    })()`)
    await read(`document.querySelector(${JSON.stringify(card(asked.id, "keep"))}).click()`)
    await read(`document.querySelector(${JSON.stringify(card(proof.id, "approve"))}).click()`)
    await read(`document.querySelector(${JSON.stringify(card(other.id, "reject"))}).click()`)
    assert.equal(await waitFor(async () => Boolean(await read(`document.querySelector(${JSON.stringify(card(other.id, "reject"))}).closest(".action-row")?.querySelector("textarea")`)), { timeout: 5_000, interval: 50 }), true)
    await read(`(() => {
      const area = document.querySelector(${JSON.stringify(card(other.id, "reject"))}).closest(".action-row").querySelector("textarea")
      area.value = "Not the right probe"
      area.dispatchEvent(new Event("input", { bubbles: true }))
      return true
    })()`)
    await read(`document.querySelector(${JSON.stringify(card(other.id, "reject"))}).click()`)
    let rows: { body: Record<string, unknown>; status: number }[] = []
    const got = await waitFor(async () => {
      rows = (await read(`window.__tap`) ?? []) as { body: Record<string, unknown>; status: number }[]
      return rows.length >= 3
    }, { timeout: 10_000, interval: 50 })
    assert.equal(got, true, JSON.stringify(rows))
    const choose = rows.find((row) => row.body.option === "keep")
    const approve = rows.find((row) => row.body.action === "approve")
    const reject = rows.find((row) => row.body.action === "reject")
    assert.ok(choose && approve && reject)
    assert.equal(choose.body.action, "choose")
    assert.equal(choose.body.option, "keep")
    assert.equal(approve.body.action, "approve")
    assert.equal(reject.body.action, "reject")
    assert.equal(choose.status, 202)
    assert.equal(approve.status, 202)
    assert.equal(reject.status, 202)
    assert.deepEqual(choose.body, approveBody(choosePayload(asked.id, "keep", chooseSeen), versions.get(asked.id), String(choose.body.clickId)))
    assert.deepEqual(approve.body, approveBody(decidePayload("approve", proof.id, approveSeen), versions.get(proof.id), String(approve.body.clickId)))
    assert.deepEqual(reject.body, approveBody(decidePayload("reject", other.id, rejectSeen, "Not the right probe"), versions.get(other.id), String(reject.body.clickId)))
  } finally {
    ws.close()
    await page.close()
    await web.close()
  }
})
