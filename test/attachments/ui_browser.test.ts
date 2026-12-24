import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { putBytes } from "../../src/attachments/store.ts"
import { loadConfig } from "../../src/config.ts"
import { drainInbox } from "../../src/inbox.ts"
import { Board } from "../../src/store.ts"
import { attachChromePage, findChrome, stylesReadySource, tmpProject, openChromeSocket } from "../helpers.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

async function openChrome(browser: string) {
  const page = await attachChromePage(browser, "att-ui")
  const ws = await openChromeSocket(page.webSocketDebuggerUrl, page.close)
  let seq = 0
  type Reply = { result?: { result?: { value?: unknown }; root?: { nodeId: number }; nodeId?: number } }
  const pending = new Map<number, { resolve: (message: Reply) => void; reject: (error: Error) => void; method: string; timer: NodeJS.Timeout }>()
  let closed = false
  ws.addEventListener("close", () => {
    closed = true
    for (const done of pending.values()) {
      clearTimeout(done.timer)
      done.reject(new Error("debugger socket closed"))
    }
    pending.clear()
    for (const wait of waits) wait.reject(new Error("debugger socket closed"))
    waits.length = 0
  })
  const held: { requestId: string }[] = []
  const waits: { resolve: (row: { requestId: string }) => void; reject: (error: Error) => void }[] = []
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; error?: { message?: string }; method?: string; params?: { requestId: string; request?: { method?: string } }; result?: { result?: { value?: unknown }; root?: { nodeId: number }; nodeId?: number } }
    if (message.method === "Fetch.requestPaused" && message.params) {
      if (message.params.request?.method !== "PUT") {
        ws.send(JSON.stringify({ id: ++seq, method: "Fetch.continueRequest", params: { requestId: message.params.requestId } }))
        return
      }
      const wait = waits.shift()
      if (wait) wait.resolve(message.params)
      else held.push(message.params)
      return
    }
    const item = typeof message.id === "number" ? pending.get(message.id) : undefined
    if (item && typeof message.id === "number") {
      pending.delete(message.id)
      clearTimeout(item.timer)
      if (message.error && item.method === "Runtime.evaluate" && /Execution context was destroyed|Cannot find default execution context/.test(message.error.message ?? "")) item.resolve({})
      else if (message.error) item.reject(new Error(message.error.message ?? "debugger command failed"))
      else item.resolve(message)
    }
  })
  const send = (method: string, params?: object) => new Promise<Reply>((resolve, reject) => {
    if (closed || ws.readyState !== WebSocket.OPEN) {
      reject(new Error("debugger socket closed"))
      return
    }
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error("debugger command timed out"))
    }, 60_000)
    pending.set(id, { resolve, reject, method, timer })
    ws.send(JSON.stringify({ id, method, params }))
  })
  let timer: NodeJS.Timeout | undefined
  try {
    const ready = (async () => {
    await send("Runtime.enable")
    await send("Page.enable")
    await send("DOM.enable")
    await send("Fetch.enable", { patterns: [{ urlPattern: "*api/attachment*", requestStage: "Request" }] })
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
      })()
      ready.catch(() => undefined)
      await Promise.race([ready, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("debugger setup timed out")), 10_000) })])
  } catch (error) {
    ws.close()
    await page.close()
    throw error
  } finally {
    clearTimeout(timer)
  }
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  const until = async (expression: string) => {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      if (await read(`Boolean(${expression})`)) return true
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    return false
  }
  const paused = () => {
    if (held.length) return Promise.resolve(held.shift()!)
    const wait = closed ? Promise.reject<{ requestId: string }>(new Error("debugger socket closed")) : new Promise<{ requestId: string }>((resolve, reject) => waits.push({ resolve, reject }))
    wait.catch(() => undefined)
    let timer: NodeJS.Timeout | undefined
    const result = Promise.race([wait, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("attachment request was not paused")), 30_000) })]).finally(() => clearTimeout(timer))
    result.catch(() => undefined)
    return result
  }
  const setFile = async (selector: string, files: string[]) => {
    const root = (await send("DOM.getDocument")).result?.root?.nodeId
    const node = (await send("DOM.querySelector", { nodeId: root, selector })).result?.nodeId
    assert.ok(node, selector)
    await send("DOM.setFileInputFiles", { nodeId: node, files })
  }
  return { send, read, until, paused, setFile, close: async () => { ws.close(); await page.close() } }
}

test("attachments render in the composer, the drawer and on the card", { skip: skip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const board = Board.open(project.log, loadConfig(boardDir))
  const withFile = board.file({ kind: "task", title: "Has shots", workflow: "coding-task" }, "owner").id
  const empty = board.file({ kind: "task", title: "No shots", workflow: "coding-task" }, "owner").id
  const first = putBytes(boardDir, png)
  const second = putBytes(boardDir, Buffer.concat([png, Buffer.from("x")]))
  board.note("attachment_added", { id: withFile, sha256: first.sha256, name: "one.png", type: "image/png", bytes: first.bytes })
  board.note("attachment_added", { id: withFile, sha256: second.sha256, name: "two.png", type: "image/png", bytes: second.bytes })
  board.close()
  const small = join(project.dir, "note.txt")
  const big = join(project.dir, "huge.bin")
  writeFileSync(small, "hello board")
  writeFileSync(big, Buffer.alloc(10 * 1024 * 1024 + 1, 1))
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  const release = async () => { const row = await page.paused(); await page.send("Fetch.continueRequest", { requestId: row.requestId }) }
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("h1")`), true)
    await page.read(`location.hash = ${JSON.stringify(`#/board&card=${withFile}`)}; true`)
    assert.equal(await page.until(`document.body.innerText.includes("Has shots")`), true)
    const marks = await page.read(`(() => {
      const card = (title) => [...document.querySelectorAll(".bcard")].find((node) => node.textContent.includes(title))
      return { withFile: card("Has shots")?.querySelector(".bcard-att")?.textContent?.replace(/\\s+/g, " ").trim() || "", empty: Boolean(card("No shots")?.querySelector(".bcard-att")) }
    })()`) as { withFile: string; empty: boolean }
    assert.match(marks.withFile, /^2\b/)
    assert.equal(marks.empty, false)
    await page.read(`document.querySelector("[data-slot=new] button")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-composer] [data-attach]")`), true)
    await page.read(`(() => {
      const origOpen = XMLHttpRequest.prototype.open
      const origSend = XMLHttpRequest.prototype.send
      window.__heldSend = []
      window.__sawDisabled = null
      XMLHttpRequest.prototype.open = function(method, url) {
        this.__hold = method === "PUT" && String(url).includes("/api/attachment")
        return origOpen.apply(this, arguments)
      }
      XMLHttpRequest.prototype.send = function(body) {
        if (this.__hold) { window.__heldSend.push({ xhr: this, body }); return }
        return origSend.call(this, body)
      }
      window.__releaseUpload = () => {
        XMLHttpRequest.prototype.open = origOpen
        XMLHttpRequest.prototype.send = origSend
        const row = window.__heldSend.shift()
        if (!row) return false
        origSend.call(row.xhr, row.body)
        return true
      }
      const form = document.querySelector("[data-composer]")
      const obs = new MutationObserver(() => {
        if (window.__sawDisabled !== null) return
        if (!form.querySelector("[data-s=up]")) return
        window.__sawDisabled = form.querySelector("button[type=submit]")?.disabled === true
      })
      obs.observe(form, { subtree: true, childList: true, attributes: true })
      return true
    })()`)
    const heldPut = page.paused()
    await page.setFile("[data-composer] [data-attach]", [small])
    assert.equal(await page.until(`window.__heldSend.length === 1 && window.__sawDisabled !== null`), true)
    assert.equal(await page.read(`window.__sawDisabled`), true)
    assert.equal(await page.read(`document.querySelector("[data-composer] button[type=submit]")?.disabled === true`), true)
    assert.equal(await page.read(`window.__releaseUpload()`), true)
    const pausedPut = await heldPut
    await page.send("Fetch.continueRequest", { requestId: pausedPut.requestId })
    assert.equal(await page.until(`document.querySelector("[data-composer] [data-s=done]")`), true)
    assert.equal(await page.read(`document.querySelector("[data-composer] button[type=submit]")?.disabled === false`), true)
    await page.setFile("[data-composer] [data-attach]", [big])
    assert.equal(await page.until(`[...document.querySelectorAll("[data-composer] .att-i")].some((node) => node.textContent.includes("Over 10 MB"))`), true)
    assert.match(String(await page.read(`document.querySelector("#composer-hint")?.textContent || ""`)), /won't be attached/)
    await page.read(`(() => {
      const title = document.querySelector("#composer-title")
      if (title instanceof HTMLInputElement) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
        setter?.call(title, "Filed with note")
        title.dispatchEvent(new Event("input", { bubbles: true }))
      }
      return true
    })()`)
    await page.read(`document.querySelector("[data-composer] button[type=submit]")?.click(); true`)
    assert.equal(await page.until(`!document.querySelector("[data-composer]")`), true)
    const drained = Board.open(project.log, loadConfig(boardDir))
    try { await drainInbox(drained, boardDir) } finally { drained.close() }
    assert.equal(await page.until(`document.body.innerText.includes("Filed with note")`), true)
    await page.read(`([...document.querySelectorAll(".bcard")].find((el) => (el.textContent || "").includes("Filed with note")))?.querySelector("[role='button']")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".drawer [aria-label='Attachments']") && [...document.querySelectorAll(".drawer .att-i, .drawer .att-th")].some((node) => (node.textContent || "").includes("note.txt"))`), true)
    const filed = await (await fetch(`http://127.0.0.1:${web.port}/api/view/records?kind=task`, { headers: { Authorization: `Bearer ${web.token}` } })).json() as { items?: { id?: string; title?: string }[] }
    const created = (filed.items ?? []).find((row) => row.title === "Filed with note")
    assert.ok(created?.id, "filed card exists")
    const detail = await (await fetch(`http://127.0.0.1:${web.port}/api/record/${created.id}`, { headers: { Authorization: `Bearer ${web.token}` } })).json() as { attachments?: { name?: string }[] }
    assert.ok((detail.attachments ?? []).some((file) => file.name === "note.txt"), "attachment persisted on filed card")
    await page.read(`document.querySelector("[aria-label='Close']")?.click(); true`)
    assert.equal(await page.until(`!document.querySelector(".drawer")`), true)
    await page.read(`location.hash = ${JSON.stringify(`#/board&card=${withFile}`)}; true`)
    assert.equal(await page.until(`document.body.innerText.includes("Has shots")`), true)
    assert.equal(await page.until(`document.querySelector(".drawer [aria-label='Attachments']")`), true)
    assert.equal(await page.until(`document.querySelectorAll(".att-th").length === 2`), true)
    await page.read(`document.querySelector(".att-th")?.click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("1 of 2")`), true)
    await page.read(`document.querySelector("[data-lb-next]")?.click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("2 of 2")`), true)
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    assert.equal(await page.until(`!document.querySelector("[data-lightbox], [aria-label='Attachment preview']") && document.querySelector(".drawer")`), true)
    const add = release()
    add.catch(() => undefined)
    await page.setFile(".drawer [data-attach]", [small])
    await add
    assert.equal(await page.until(`[...document.querySelectorAll(".drawer .att-i")].some((node) => node.textContent.includes("note.txt"))`), true)
    await page.read(`document.querySelector(".att-c .att-x")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-toast-undo]")`), true)
    await page.read(`document.querySelector("[data-toast-undo]")?.click(); true`)
    assert.equal(await page.until(`document.querySelectorAll(".att-th").length === 2`), true)
    await page.read(`document.querySelector(".att-c .att-x")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-toast-undo]")`), true)
    const removedSha = String(await page.read(`document.querySelector("[data-toast-undo]")?.getAttribute("data-toast-undo") || ""`))
    assert.ok(removedSha)
    await page.read(`document.querySelector("[aria-label='Close']")?.click(); true`)
    assert.equal(await page.until(`!document.querySelector(".drawer")`), true)
    const afterClose = Board.open(project.log, loadConfig(boardDir))
    try { await drainInbox(afterClose, boardDir) } finally { afterClose.close() }
    const persisted = await (await fetch(`http://127.0.0.1:${web.port}/api/record/${withFile}`, { headers: { Authorization: `Bearer ${web.token}` } })).json() as { attachments?: { sha256?: string }[] }
    assert.equal((persisted.attachments ?? []).some((file) => file.sha256 === removedSha), false)
    await page.read(`location.hash = ${JSON.stringify(`#/board&card=${withFile}`)}; true`)
    assert.equal(await page.until(`document.querySelector(".drawer [aria-label='Attachments']")`), true)
    assert.equal(await page.until(`document.querySelectorAll(".att-th").length === 1`), true)
    await page.read(axeSource)
    await page.read(stylesReadySource)
    for (const theme of ["dark", "light"] as const) {
      for (const width of [1280, 820, 390] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id + " " + item.help))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})

test("Ctrl+Z restores a removed attachment and does not detach it", { skip: skip(findChrome(), process.env) }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const board = Board.open(project.log, loadConfig(boardDir))
  const id = board.file({ kind: "task", title: "Undo me", workflow: "coding-task" }, "owner").id
  const stored = putBytes(boardDir, png)
  board.note("attachment_added", { id, sha256: stored.sha256, name: "one.png", type: "image/png", bytes: stored.bytes })
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser)
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("h1")`), true)
    await page.read(`location.hash = ${JSON.stringify(`#/board&card=${id}`)}; true`)
    assert.equal(await page.until(`document.querySelectorAll(".att-th").length === 1`), true)
    await page.read(`(() => {
      const orig = window.fetch.bind(window)
      window.__detach = 0
      window.fetch = (input, init) => {
        const body = init && typeof init.body === "string" ? init.body : ""
        if (body.includes('"action":"detach"')) window.__detach++
        return orig(input, init)
      }
      return true
    })()`)
    assert.equal(await page.until(`Boolean(document.querySelector(".att-c .att-x"))`), true)
    await page.read(`document.querySelector(".att-c .att-x")?.click(); true`)
    assert.equal(await page.until(`document.querySelectorAll(".att-th").length === 0`), true)
    await page.read(`document.querySelector("[aria-label=Attachments]")?.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true })); true`)
    assert.equal(await page.until(`document.querySelectorAll(".att-th").length === 1`), true)
    assert.equal(await page.read(`window.__detach`), 0)
  } finally {
    await page.close()
    await web.close()
  }
})
