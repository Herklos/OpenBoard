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

const failLater = (path: string, skip: number) => `(() => {
  const real = window.fetch.bind(window)
  let seen = 0
  window.__failedOnce = 0
  window.fetch = (input, init) => {
    const url = String(typeof input === "string" ? input : input?.url || "")
    if (url.includes(${JSON.stringify(path)})) seen += 1
    if (url.includes(${JSON.stringify(path)}) && seen > ${skip} && seen <= ${skip} + ${path === "/api/inbox" ? 7 : 1}) {
      window.__failedOnce += 1
      return Promise.reject(new TypeError("Failed to fetch"))
    }
    return real(input, init)
  }
})()`

for (const [path, skip] of [["/api/setup", 0], ["/api/inbox", 1]] as const) {
  test(`the shell recovers when ${path === "/api/inbox" ? "the shell inbox loads fail" : "the first /api/setup load fails"} with Failed to fetch`, { skip: chromeBrowserSkip(findChrome(), process.env), timeout: 120_000 }, async (t) => {
    const browser = findChrome()
    assert.ok(browser)
    const project = tmpProject()
    assert.equal(project.cli(["init"]).code, 0)
    const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
    const page = await attachChromePage(browser, "web-shell-retry")
    const session = await openChromeSession(page.webSocketDebuggerUrl, page.close, [])
    t.after(async () => { session.ws.close(); await page.close(); await web.close() })
    await session.send("Page.addScriptToEvaluateOnNewDocument", { source: failLater(path, skip) })
    await session.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    const enabled = `(() => { const b = document.querySelector("[data-testid='new']"); return Boolean(b && !b.disabled) })()`
    await waitFor(async () => Boolean(await session.read(path === "/api/setup" ? `document.querySelector("[data-setup]")?.getAttribute("data-setup") === "steps"` : enabled)), { timeout: 15_000, interval: 100 })
    const state = String(await session.read(`JSON.stringify({ enabled: ${enabled}, failed: window.__failedOnce || 0, mode: document.querySelector("[data-setup]")?.getAttribute("data-setup") ?? null, ro: /Read-only link/.test(document.body?.innerText || ""), sw: document.querySelector("[data-testid=instance-switcher]")?.getAttribute("aria-label") })`))
    const parsed = JSON.parse(state) as { enabled: boolean; failed: number; mode: string | null }
    assert.equal(parsed.failed > 0, true, `no ${path} request was failed`)
    if (path === "/api/setup") assert.equal(parsed.mode, "steps", `checklist missing after a dropped setup load: ${state}`)
    else assert.equal(parsed.enabled, true, `New stayed disabled after a dropped ${path} load: ${state}`)
  })
}
