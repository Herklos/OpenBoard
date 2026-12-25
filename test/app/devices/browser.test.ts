import assert from "node:assert/strict"
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { findChrome, tmpProject } from "../../helpers.ts"
import { openChrome } from "../../ui/chrome-page.ts"

const { startWeb } = await import("../../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

test("Settings > Devices localhost flow: pair dialog, QR, scope switch, exchange, and revoke", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()!
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const stateDir = mkdtempSync(join(tmpdir(), "ob-a13-"))
  chmodSync(stateDir, 0o700)
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))

  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, stateDir })
  t.after(() => web.close())

  const page = await openChrome(browser, "a13-devices")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/settings&t=${web.token}` })
    const pairBtnReady = await page.until(`Boolean(document.querySelector("[data-testid='pair-device-btn']"))`, 90_000)
    assert.equal(pairBtnReady, true, String(await page.read(`document.querySelector("[data-testid='settings-devices']")?.textContent ?? document.body?.innerText?.slice(0, 300) ?? ""`)))
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='devices-list']")?.textContent?.includes("No paired devices yet."))`), true)

    assert.equal(await page.read(`document.querySelector("[data-testid='devices-http-decisions-toggle']")?.getAttribute("aria-checked")`), "false")
    await page.read(`document.querySelector("[data-testid='devices-http-decisions-toggle']").click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-testid='devices-http-decisions-toggle']")?.getAttribute("aria-checked") === "true"`, 60_000), true)
    assert.match(readFileSync(join(project.dir, ".board", "config.yaml"), "utf8"), /allow_http_decisions:\s*true/)

    await page.read(`document.querySelector("[data-testid='pair-device-btn']").click(); true`)
    const ready = await page.until(`Boolean(document.querySelector("[data-testid='pair-code-value']") || document.querySelector("[data-testid='pair-device-dialog'] [role='alert']"))`)
    assert.equal(ready, true)
    const alertText = String(await page.read(`document.querySelector("[data-testid='pair-device-dialog'] [role='alert']")?.textContent || ""`))
    assert.equal(alertText, "", `unexpected pairing alert: ${alertText}`)
    const firstCode = String(await page.read(`document.querySelector("[data-testid='pair-code-value']").textContent.trim()`))
    assert.match(firstCode, /^[2-9A-HJ-KM-NP-Z]{4}-[2-9A-HJ-KM-NP-Z]{4}$/)

    const hasQr = await page.read(`Boolean(document.querySelector("svg[aria-label='Pairing QR code'] path")?.getAttribute("d"))`)
    assert.equal(hasQr, true)

    await page.read(`document.querySelector("[data-testid='pair-scope-decide']").click(); true`)
    assert.equal(await page.until(`(() => { const t = document.querySelector("[data-testid='pair-code-value']")?.textContent?.trim() || ""; return t !== ${JSON.stringify(firstCode)} && /^[2-9A-HJ-KM-NP-Z]{4}-[2-9A-HJ-KM-NP-Z]{4}$/.test(t) })()`), true)
    const decideCode = String(await page.read(`document.querySelector("[data-testid='pair-code-value']").textContent.trim()`))
    assert.match(decideCode, /^[2-9A-HJ-KM-NP-Z]{4}-[2-9A-HJ-KM-NP-Z]{4}$/)

    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    const noOverflowDialog = await page.read(`document.documentElement.scrollWidth <= window.innerWidth`)
    assert.equal(noOverflowDialog, true)

    await page.read(`${axeSource}\n;void 0`)
    const dialogViolations = await page.read(`axe.run(document.querySelector("[data-testid='pair-device-dialog']"), { resultTypes: ["violations"] }).then((r) => r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id))`) as string[]
    assert.deepEqual(dialogViolations, [])

    const exchanged = await fetch(`http://127.0.0.1:${web.port}/api/pair/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: decideCode, device_name: "Phone Test", platform: "ios" }),
    })
    assert.equal(exchanged.status, 200)
    const pairBody = await exchanged.json() as { token: string; device: { id: string } }
    assert.ok(pairBody.token.startsWith("obd_"))

    await page.read(`document.querySelector("[data-testid='pair-device-dialog'] [aria-label='Close']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='device-row-${pairBody.device.id}']"))`), true)
    const rowText = String(await page.read(`document.querySelector("[data-testid='device-row-${pairBody.device.id}']").textContent`))
    assert.match(rowText, /Phone Test/)
    assert.match(rowText, /Read and decide/)

    const noOverflowSettings = await page.read(`document.documentElement.scrollWidth <= window.innerWidth`)
    assert.equal(noOverflowSettings, true)
    const settingsViolations = await page.read(`axe.run(document.querySelector("[data-testid='settings-devices']"), { resultTypes: ["violations"] }).then((r) => r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id))`) as string[]
    assert.deepEqual(settingsViolations, [])

    await page.read(`document.querySelector("[data-testid='device-revoke-${pairBody.device.id}']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='device-revoke-confirm-${pairBody.device.id}']"))`), true)
    await page.read(`document.querySelector("[data-testid='device-revoke-confirm-${pairBody.device.id}']").click(); true`)

    assert.equal(await page.until(`!document.querySelector("[data-testid='device-row-${pairBody.device.id}']") && Boolean(document.querySelector("[data-testid='devices-ended-list']"))`), true)
    const revokedCheck = await fetch(`http://127.0.0.1:${web.port}/api/health`, {
      headers: { authorization: `Bearer ${pairBody.token}` },
    })
    assert.equal(revokedCheck.status, 401)
  } finally {
    await page.close()
  }
})

test("Settings > Devices failed regenerate cancels old session and keeps retry", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()!
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const stateDir = mkdtempSync(join(tmpdir(), "ob-a13-regen-"))
  chmodSync(stateDir, 0o700)
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))

  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, stateDir })
  t.after(() => web.close())

  const page = await openChrome(browser, "a13-devices-regen")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/settings&t=${web.token}` })
    const pairBtnReady = await page.until(`Boolean(document.querySelector("[data-testid='pair-device-btn']"))`, 90_000)
    assert.equal(pairBtnReady, true, String(await page.read(`document.querySelector("[data-testid='settings-devices']")?.textContent ?? document.body?.innerText?.slice(0, 300) ?? ""`)))
    await page.read(`document.querySelector("[data-testid='pair-device-btn']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='pair-code-value']") || document.querySelector("[data-testid='pair-device-dialog'] [role='alert']"))`), true)
    assert.equal(String(await page.read(`document.querySelector("[data-testid='pair-device-dialog'] [role='alert']")?.textContent || ""`)), "")
    const firstCode = String(await page.read(`document.querySelector("[data-testid='pair-code-value']").textContent.trim()`))

    const cancelBodies: string[] = []
    let failNextStart = false
    page.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        method?: string
        params?: { requestId?: string; request?: { url?: string; method?: string; postData?: string } }
      }
      if (message.method !== "Fetch.requestPaused" || !message.params?.requestId) return
      const url = message.params.request?.url ?? ""
      const method = message.params.request?.method ?? "GET"
      const requestId = message.params.requestId
      if (url.includes("/api/pair/cancel") && method === "POST") {
        cancelBodies.push(message.params.request?.postData ?? "")
        void page.send("Fetch.continueRequest", { requestId }).catch(() => undefined)
        return
      }
      if (failNextStart && url.includes("/api/pair/start") && method === "POST") {
        failNextStart = false
        void page.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => undefined)
        return
      }
      void page.send("Fetch.continueRequest", { requestId }).catch(() => undefined)
    })
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*api/pair/*", requestStage: "Request" }] })

    failNextStart = true
    await page.read(`document.querySelector("[data-testid='pair-regenerate']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='pair-device-dialog'] [role='alert']"))`), true)
    assert.equal(await page.until(`!document.querySelector("[data-testid='pair-session-active']") && Boolean(document.querySelector("[data-testid='pair-regenerate']"))`), true)

    const cancelDeadline = Date.now() + 20_000
    while (Date.now() < cancelDeadline && !cancelBodies.some((body) => {
      try { return Boolean(JSON.parse(body).session_id) }
      catch { return false }
    })) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(cancelBodies.some((body) => {
      try { return Boolean(JSON.parse(body).session_id) }
      catch { return false }
    }), `expected cancel for old session, got ${JSON.stringify(cancelBodies)}`)

    const exchanged = await fetch(`http://127.0.0.1:${web.port}/api/pair/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: firstCode, device_name: "Should Fail", platform: "ios" }),
    })
    assert.notEqual(exchanged.status, 200)

    await page.send("Fetch.disable").catch(() => undefined)
  } finally {
    await page.close()
  }
})

test("Settings > Devices hides management for paired device tokens and supports self-revoke", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()!
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const stateDir = mkdtempSync(join(tmpdir(), "ob-a13-rem-"))
  chmodSync(stateDir, 0o700)
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))

  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true, stateDir })
  t.after(() => web.close())

  const started = await fetch(`http://127.0.0.1:${web.port}/api/pair/start`, {
    method: "POST",
    headers: { authorization: `Bearer ${web.token}`, "content-type": "application/json" },
    body: JSON.stringify({ access: "read" }),
  })
  assert.equal(started.status, 200)
  const { code } = await started.json() as { code: string }

  const exchanged = await fetch(`http://127.0.0.1:${web.port}/api/pair/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, device_name: "Remote Browser", platform: "web" }),
  })
  assert.equal(exchanged.status, 200)
  const { token: deviceToken } = await exchanged.json() as { token: string }

  const page = await openChrome(browser, "a13-devices-remote")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/settings&t=${deviceToken}` })
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='devices-remote-note']"))`), true)
    assert.equal(await page.read(`Boolean(document.querySelector("[data-testid='pair-device-btn']"))`), false)

    await page.read(`document.querySelector("[data-testid='device-self-revoke-btn']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='device-self-revoke-confirm']"))`), true)
    await page.read(`document.querySelector("[data-testid='device-self-revoke-confirm']").click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='devices-remote-note']")?.textContent?.includes("Disconnected"))`), true)

    const after = await fetch(`http://127.0.0.1:${web.port}/api/health`, {
      headers: { authorization: `Bearer ${deviceToken}` },
    })
    assert.equal(after.status, 401)
  } finally {
    await page.close()
  }
})
