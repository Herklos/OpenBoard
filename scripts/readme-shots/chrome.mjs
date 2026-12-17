import { spawn } from "node:child_process"
import { existsSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export function withHash(printed, hash) {
  const token = new URL(printed).hash.replace(/^#/, "").replace(/^t=/, "")
  const path = hash.replace(/^#/, "")
  return `${printed.split("#")[0]}#${path}&t=${token}`
}

export function findChrome() {
  const candidates = [process.env.CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean)
  return candidates.find((path) => existsSync(path))
}

export async function launchChrome() {
  const bin = findChrome()
  if (!bin) throw new Error("CHROME is not set and no Chromium binary was found")
  const profile = mkdtempSync(join(tmpdir(), "ob-readme-chrome-"))
  const chrome = spawn(bin, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < 8000) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { chrome.kill("SIGTERM"); throw new Error("chrome started without a debug port") }
  let target
  const listed = Date.now()
  while (!target && Date.now() - listed < 4000) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
    if (!target) await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!target) { chrome.kill("SIGTERM"); throw new Error("chrome started without a page target") }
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
  const evalJs = async (expression) => {
    const message = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    if (message.result?.exceptionDetails) return `error:${message.result.exceptionDetails.text || message.result.exceptionDetails.exception?.description || "eval failed"}`
    return message.result?.result?.value
  }
  return {
    chrome, ws, send, evalJs,
    async stop() { ws.close(); chrome.kill("SIGTERM") },
  }
}

export async function metrics(send, width, height, dpr) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile: false })
}

export async function png(send) {
  const shot = await send("Page.captureScreenshot", { format: "png" })
  return Buffer.from(shot.result.data, "base64")
}
