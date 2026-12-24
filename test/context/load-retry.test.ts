import assert from "node:assert/strict"
import { test } from "node:test"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { attachChromePage, findChrome, tmpProject, waitFor, openChromeSession } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

const abortFirst = (paths: string[]) => `(() => {
  const real = window.fetch.bind(window)
  const hit = new Set()
  window.__failedOnce = 0
  window.fetch = (input, init) => {
    const url = String(typeof input === "string" ? input : input?.url || "")
    const path = ${JSON.stringify(paths)}.find((p) => url.includes(p) && !hit.has(p))
    if (!path) return real(input, init)
    hit.add(path)
    window.__failedOnce += 1
    return Promise.reject(new TypeError("Failed to fetch"))
  }
})()`

test("context and rules recover when their first load fails with Failed to fetch", { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await attachChromePage(browser, "web-context-abort")
  const session = await openChromeSession(page.webSocketDebuggerUrl, page.close, [])
  t.after(async () => { session.ws.close(); await page.close(); await web.close() })
  await session.send("Page.addScriptToEvaluateOnNewDocument", { source: abortFirst(["/api/context", "/api/rules"]) })
  await session.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=general&dscreen=context` })
  let text = ""
  const ok = await waitFor(async () => {
    text = String(await session.read(`document.querySelector("[data-context]")?.innerText || ""`) ?? "")
    return text.includes("OB1") && !text.includes("Read-only link")
  }, { timeout: 30_000, interval: 100 })
  assert.equal(Number(await session.read("window.__failedOnce || 0")) > 0, true, "no context or rules request was failed")
  assert.equal(ok, true, `context did not recover after an failed load: ${text}`)
})
