import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { drainInbox } from "../../src/inbox.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { built, findChrome } from "../helpers.ts"
import { openChrome } from "../ui/chrome-page.ts"
import { seedParityProject } from "./parity-fixture.ts"

const { startWeb } = await import("../../src/web/server.ts")

function chromeSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

const COLLECTOR = `
  window.__parityErrors = [];
  window.addEventListener("error", (e) => window.__parityErrors.push("error: " + (e.message || e.error)));
  window.addEventListener("unhandledrejection", (e) => window.__parityErrors.push("rejection: " + ((e.reason && e.reason.message) || e.reason)));
  window.addEventListener("securitypolicyviolation", (e) => window.__parityErrors.push("csp: " + e.violatedDirective + " " + e.blockedURI));
  const origErr = console.error.bind(console);
  console.error = (...args) => { window.__parityErrors.push("console.error: " + args.map(String).join(" ")); origErr(...args); };
`

const ROUTES = [
  { name: "board", expo: "/x/board", preact: "/#/board", shared: ["Dark mode contrast tokens"], expoOnly: ["Roadmap"] },
  { name: "roadmap", expo: "/x/?view=roadmap", preact: "/#/board/roadmap", shared: ["v0.13 Unified App"], expoOnly: [] },
  { name: "needs", expo: "/x/needs", preact: "/#/needs", shared: ["Dark mode contrast tokens", "Offline queue backoff", "Default timeout value?"], expoOnly: [] },
  { name: "activity", expo: "/x/activity", preact: "/#/activity", shared: ["T-1", "S-1", "View log ·"], expoOnly: ["Today ·"] },
  { name: "agents", expo: "/x/agents", preact: "/#/agents", shared: ["planner", "builder"], expoOnly: ["Agents"] },
  { name: "settings", expo: "/x/settings", preact: "/#/settings", shared: ["Settings", "Appearance", "Runner"], expoOnly: ["Model & provider fallbacks", "20-session cap", "Agents"] },
  { name: "product/signals", expo: "/x/product/signals", preact: "/#/product/signals", shared: ["Mobile users report slow initial load"], expoOnly: [] },
  { name: "product/decisions", expo: "/x/product/decisions", preact: "/#/product/decisions", shared: ["Adopt Expo Router static export"], expoOnly: [] },
  { name: "product/context", expo: "/x/product/context", preact: "/#/product/context", shared: ["OpenBoard is a local-first board", "Unified Expo web and mobile app", "OB1", "Change board state only through the board_* tools"], expoOnly: [] },
  { name: "stats", expo: "/x/stats", preact: "/#/stats", shared: ["Stats", "Throughput", "Occupancy"], expoOnly: ["Cards finished", "0 requeued · 0 held"] },
] as const

const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "820", width: 820, height: 1024, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
] as const

const SCHEMES = [
  { name: "dark", bg: "rgb(13, 17, 23)" },
  { name: "light", bg: "rgb(246, 247, 249)" },
] as const

async function clickCenter(chrome: Awaited<ReturnType<typeof openChrome>>, selectorExpr: string) {
  const raw = await chrome.read(`(() => {
    const el = ${selectorExpr};
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  })()`)
  assert.ok(raw, `element found for click: ${selectorExpr}`)
  const { x, y } = JSON.parse(String(raw)) as { x: number; y: number }
  await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
}

async function assertNoErrors(chrome: Awaited<ReturnType<typeof openChrome>>, label: string) {
  const errs = JSON.parse(String(await chrome.read("JSON.stringify(window.__parityErrors)"))) as string[]
  assert.deepEqual(errs, [], `${label} errors: ${errs.join("; ")}`)
}

async function waitForInboxFile(boardDir: string, timeoutMs = 10_000) {
  const dir = join(boardDir, "inbox")
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      if (readdirSync(dir).some((name) => name.endsWith(".json"))) return
    } catch { /* dir not created yet */ }
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  throw new Error("Timed out waiting for queued inbox action file")
}

test("Expo /x/ matches Preact / across all ported screens, 1440/820/390, dark+light, and interactive flows", { skip: chromeSkip(findChrome(), process.env), timeout: 240_000 }, async () => {
  built()
  const browser = findChrome()
  assert.ok(browser)
  const { project, board, boardDir } = seedParityProject()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const chrome = await openChrome(browser, "expo-parity")
  try {
    await chrome.send("Page.enable")
    await chrome.send("Runtime.enable")
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: COLLECTOR })

    const base = `http://127.0.0.1:${web.port}`
    for (const route of ROUTES) {
      const res = await fetch(`${base}${route.expo.split("?")[0]}`)
      assert.equal(res.status, 200, `Direct GET ${route.expo} returns HTTP 200`)
    }

    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/#/board&t=${web.token}` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")'), true, "Preact root boots with token")
    await chrome.read('localStorage.setItem("openboard-scheme", "system")')
    await assertNoErrors(chrome, "Preact boot")

    await chrome.send("Page.navigate", { url: `${base}/x/#t=${web.token}` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")'), true, "Expo root /x/#t=<token> renders live Board cards")
    const href = String(await chrome.read("location.href"))
    assert.equal(href.includes(web.token), false, "token is dropped from URL")
    await assertNoErrors(chrome, "Expo root /x/")

    // Direct-load hydration regression checks for parameterized static routes
    await chrome.send("Page.navigate", { url: `${base}/x/activity?q=builder` })
    assert.equal(await chrome.until('(() => { const input = document.querySelector("input"); return Boolean(input && input.value === "builder" && document.body.innerText.includes("T-1") && !document.body.innerText.includes("S-2")); })()'), true, "Direct load /x/activity?q=builder hydrates cleanly and filters out non-builder rows")
    await assertNoErrors(chrome, "Expo /x/activity?q=builder")

    await chrome.send("Page.navigate", { url: `${base}/x/?view=roadmap` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("v0.13 Unified App")'), true, "Direct load /x/?view=roadmap hydrates cleanly")
    await assertNoErrors(chrome, "Expo /x/?view=roadmap")

    await chrome.send("Page.navigate", { url: `${base}/x/stats?since=30d` })
    assert.equal(await chrome.until('(() => { const b = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b && b.getAttribute("aria-selected") === "true"); })()'), true, "Direct load /x/stats?since=30d hydrates cleanly with 30 days selected")
    await assertNoErrors(chrome, "Expo /x/stats?since=30d")

    await chrome.send("Page.navigate", { url: `${base}/x/settings?focus=daily-limit` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("20-session cap")'), true, "Direct load /x/settings?focus=daily-limit hydrates cleanly")
    await assertNoErrors(chrome, "Expo /x/settings?focus=daily-limit")

    await chrome.send("Page.navigate", { url: "about:blank" })
    await chrome.until('location.href === "about:blank"')
    await chrome.send("Page.navigate", { url: `${base}/x/#/product/context&t=${web.token}` })
    assert.equal(await chrome.until('location.pathname === "/x/product/context" && document.body.innerText.includes("OpenBoard is a local-first board")'), true, "hash-boot deep link #/product/context navigates to /x/product/context")
    await assertNoErrors(chrome, "Expo hash-boot deep link")

    for (const vp of VIEWPORTS) {
      await chrome.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile })
      for (const scheme of SCHEMES) {
        await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme.name }] })
        for (const route of ROUTES) {
          const expoNeed = [...route.shared, ...route.expoOnly]
          await chrome.send("Page.navigate", { url: `${base}${route.expo}` })
          const expoReady = await chrome.until(`document.body && document.querySelector('[data-testid="app-shell"]') && getComputedStyle(document.querySelector('[data-testid="app-shell"]')).backgroundColor === ${JSON.stringify(scheme.bg)} && ${expoNeed.map((s) => `document.body.innerText.includes(${JSON.stringify(s)})`).join(" && ")}`)
          assert.equal(expoReady, true, `Expo ${vp.name} ${scheme.name} ${route.name} renders live fixture content`)
          if (route.name === "stats") {
            const matched = await chrome.until('/Cards finished[\\s\\S]{0,40}\\b2\\b/i.test(document.body.innerText)')
            assert.equal(matched, true, `Expo ${vp.name} ${scheme.name} stats shows Cards finished = 2`)
          }
          const check = JSON.parse(String(await chrome.read(`JSON.stringify({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, bg: getComputedStyle(document.querySelector('[data-testid="app-shell"]')).backgroundColor })`))) as { scrollW: number; clientW: number; bg: string }
          assert.ok(check.scrollW <= check.clientW + 1, `Expo ${vp.name} ${scheme.name} ${route.name} overflow: ${check.scrollW} > ${check.clientW}`)
          assert.equal(check.bg, scheme.bg, `Expo ${vp.name} ${scheme.name} ${route.name} applies ${scheme.name} theme surface`)
          await assertNoErrors(chrome, `Expo ${vp.name} ${scheme.name} ${route.name}`)

          await chrome.send("Page.navigate", { url: `${base}${route.preact}` })
          const preactReady = await chrome.until(`(() => { if (!document.body) return false; if (document.documentElement.dataset.theme !== ${JSON.stringify(scheme.name)}) return false; if (getComputedStyle(document.body).backgroundColor !== ${JSON.stringify(scheme.bg)}) return false; const all = document.body.innerText + " " + [...document.querySelectorAll("input,textarea")].map((e) => e.value).join(" "); return ${route.shared.map((s) => `all.includes(${JSON.stringify(s)})`).join(" && ")}; })()`)
          assert.equal(preactReady, true, `Preact ${vp.name} ${scheme.name} ${route.name} renders matching fixture content and ${scheme.name} theme`)
          if (route.name === "stats") {
            const matched = await chrome.until('document.querySelector(".kpis p strong")?.textContent?.trim() === "2"')
            assert.equal(matched, true, `Preact ${vp.name} ${scheme.name} stats shows finished cards = 2`)
          }
          const pCheck = JSON.parse(String(await chrome.read(`JSON.stringify({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth })`))) as { scrollW: number; clientW: number }
          assert.ok(pCheck.scrollW <= pCheck.clientW + 1, `Preact ${vp.name} ${scheme.name} ${route.name} overflow: ${pCheck.scrollW} > ${pCheck.clientW}`)
          await assertNoErrors(chrome, `Preact ${vp.name} ${scheme.name} ${route.name}`)
        }
      }
    }

    // 1440 dark: Board card detail + Roadmap + Activity session log + Agents -> Activity + Stats range toggle (Expo & Preact)
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/x/board` })
    await chrome.until('Boolean(document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\'))')
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\')')
    assert.equal(await chrome.until('document.querySelector(\'[data-testid="card-detail"]\') && document.querySelector(\'[data-testid="card-detail"]\').innerText.includes("Dark mode contrast tokens")'), true, "Expo card detail opens")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Close"]\')')
    assert.equal(await chrome.until('!document.querySelector(\'[data-testid="card-detail"]\')'), true, "Expo card detail closes")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=tab]")].find((e) => e.innerText.trim() === "Roadmap")')
    assert.equal(await chrome.until('document.body.innerText.includes("v0.13 Unified App")'), true, "Expo Roadmap tab displays seeded release")
    await assertNoErrors(chrome, "Expo 1440 dark board/roadmap")

    await chrome.send("Page.navigate", { url: `${base}/#/board` })
    await chrome.until('document.body && document.body.innerText.includes("Dark mode contrast tokens")')
    await clickCenter(chrome, '[...document.querySelectorAll("a.bcard-title")].find((e) => e.innerText.includes("Dark mode contrast tokens"))')
    assert.equal(await chrome.until('Boolean(document.getElementById("card-title")) && document.getElementById("card-title").innerText.includes("Dark mode contrast tokens") && Boolean(document.querySelector(\'[aria-label^="Close"]\'))'), true, "Preact card detail opens")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label^="Close"]\')')
    assert.equal(await chrome.until('!document.getElementById("card-title")'), true, "Preact card detail closes")
    await assertNoErrors(chrome, "Preact 1440 dark board")

    await chrome.send("Page.navigate", { url: `${base}/x/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.includes("View log ·"))')
    assert.equal(await chrome.until('Boolean(document.querySelector(\'[data-testid="session-log"]\')) && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("npm test -- retry") && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("Step 1")'), true, "Expo SessionLogSheet renders seeded transcript")
    await clickCenter(chrome, 'document.querySelector(\'[data-testid="session-log"] [aria-label="Close"]\')')
    assert.equal(await chrome.until('!document.querySelector(\'[data-testid="session-log"]\')'), true, "Expo SessionLogSheet closes")
    await assertNoErrors(chrome, "Expo 1440 dark activity")

    await chrome.send("Page.navigate", { url: `${base}/#/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, '[...document.querySelectorAll("a, button")].find((e) => e.innerText.includes("View log ·"))')
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("npm test -- retry") && Boolean(document.querySelector(\'[aria-label="Close"]\'))'), true, "Preact session log renders seeded transcript")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Close"]\')')
    await assertNoErrors(chrome, "Preact 1440 dark activity")

    // Paired Agents -> Activity navigation on both Expo and Preact
    await chrome.send("Page.navigate", { url: `${base}/x/agents` })
    await chrome.until('Boolean(document.querySelector(\'[aria-label="Open builder activity"]\'))')
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Open builder activity"]\')')
    assert.equal(await chrome.until('location.pathname === "/x/activity" && location.search.includes("q=builder") && document.querySelector("input")?.value === "builder"'), true, "Expo Agents role row navigates to filtered Activity")
    await assertNoErrors(chrome, "Expo 1440 dark agents->activity")

    await chrome.send("Page.navigate", { url: `${base}/#/agents` })
    await chrome.until('document.body && document.body.innerText.includes("builder")')
    await clickCenter(chrome, '[...document.querySelectorAll("a, button, [role=button]")].find((e) => e.innerText.includes("builder"))')
    assert.equal(await chrome.until('location.hash.includes("activity") && location.hash.includes("builder")'), true, "Preact Agents role row navigates to filtered Activity")
    await assertNoErrors(chrome, "Preact 1440 dark agents->activity")

    // Stats range control state transition (7 days -> 30 days) on both Expo and Preact
    await chrome.send("Page.navigate", { url: `${base}/x/stats` })
    assert.equal(await chrome.until('(() => { if (!/Cards finished[\\s\\S]{0,40}\\b2\\b/i.test(document.body?.innerText || "")) return false; const b7 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "7 days"); const b30 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b7?.getAttribute("aria-selected") === "true" && b30?.getAttribute("aria-selected") !== "true"); })()'), true, "Expo Stats starts on 7 days")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days")')
    assert.equal(await chrome.until('(() => { const b30 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b30?.getAttribute("aria-selected") === "true" && location.search.includes("since=30d")); })()'), true, "Expo Stats switches to 30 days and updates URL")
    await assertNoErrors(chrome, "Expo 1440 dark stats")

    await chrome.send("Page.navigate", { url: `${base}/#/stats` })
    assert.equal(await chrome.until('(() => { const b7 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "7 days"); const b30 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b7?.getAttribute("aria-pressed") === "true" && b30?.getAttribute("aria-pressed") !== "true"); })()'), true, "Preact Stats starts on 7 days")
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days")')
    assert.equal(await chrome.until('(() => { const b30 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b30?.getAttribute("aria-pressed") === "true" && location.hash.includes("since=30d")); })()'), true, "Preact Stats switches to 30 days and updates hash")
    await assertNoErrors(chrome, "Preact 1440 dark stats")

    // 820 light: Product tab switching (Expo & Preact) + Expo Board card detail
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 820, height: 1024, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] })

    await chrome.send("Page.navigate", { url: `${base}/x/product/signals` })
    await chrome.until('document.body && document.body.innerText.includes("Mobile users report slow initial load")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim().startsWith("Decisions"))')
    assert.equal(await chrome.until('location.pathname === "/x/product/decisions" && document.body.innerText.includes("Adopt Expo Router static export")'), true, "Expo 820 light switches Signals -> Decisions")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim().startsWith("Context"))')
    assert.equal(await chrome.until('location.pathname === "/x/product/context" && document.body.innerText.includes("OB1")'), true, "Expo 820 light switches Decisions -> Context")
    await assertNoErrors(chrome, "Expo 820 light product tabs")

    await chrome.send("Page.navigate", { url: `${base}/#/product/signals` })
    await chrome.until('document.body && document.body.innerText.includes("Mobile users report slow initial load")')
    await clickCenter(chrome, '[...document.querySelectorAll("a, button")].find((e) => e.innerText.trim().startsWith("Decisions"))')
    assert.equal(await chrome.until('document.body.innerText.includes("Adopt Expo Router static export")'), true, "Preact 820 light switches Signals -> Decisions")
    await assertNoErrors(chrome, "Preact 820 light product tabs")

    // 390 dark/light: Mobile card detail (both), Settings theme toggle (both), Settings -> Agents, Activity log
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/x/board` })
    await chrome.until('Boolean(document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\'))')
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\')')
    assert.equal(await chrome.until('Boolean(document.querySelector(\'[data-testid="card-detail"]\'))'), true, "Expo 390 card detail opens")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Close"]\')')
    assert.equal(await chrome.until('!document.querySelector(\'[data-testid="card-detail"]\')'), true, "Expo 390 card detail closes")
    await assertNoErrors(chrome, "Expo 390 board card")

    await chrome.send("Page.navigate", { url: `${base}/#/board` })
    await chrome.until('document.body && document.body.innerText.includes("Dark mode contrast tokens")')
    await clickCenter(chrome, '[...document.querySelectorAll("a.bcard-title")].find((e) => e.innerText.includes("Dark mode contrast tokens"))')
    assert.equal(await chrome.until('Boolean(document.getElementById("card-title")) && document.getElementById("card-title").innerText.includes("Dark mode contrast tokens")'), true, "Preact 390 card detail opens")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label^="Close"]\')')
    assert.equal(await chrome.until('!document.getElementById("card-title")'), true, "Preact 390 card detail closes")
    await assertNoErrors(chrome, "Preact 390 board card")

    await chrome.send("Page.navigate", { url: `${base}/x/settings` })
    await chrome.until('document.body && document.body.innerText.includes("20-session cap")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Light")')
    assert.equal(await chrome.until('getComputedStyle(document.querySelector(\'[data-testid="app-shell"]\')).backgroundColor === "rgb(246, 247, 249)"'), true, "Expo 390 Light theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Dark")')
    assert.equal(await chrome.until('getComputedStyle(document.querySelector(\'[data-testid="app-shell"]\')).backgroundColor === "rgb(13, 17, 23)"'), true, "Expo 390 Dark theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=link]")].find((e) => e.innerText.trim() === "Agents")')
    assert.equal(await chrome.until('location.pathname === "/x/agents" && document.body.innerText.includes("planner")'), true, "Expo 390 Settings Agents link reaches /x/agents")
    await assertNoErrors(chrome, "Expo 390 settings/agents")

    await chrome.send("Page.navigate", { url: `${base}/x/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.includes("View log ·"))')
    assert.equal(await chrome.until('Boolean(document.querySelector(\'[data-testid="session-log"]\')) && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("npm test -- retry")'), true, "Expo 390 session log renders transcript")
    await clickCenter(chrome, 'document.querySelector(\'[data-testid="session-log"] [aria-label="Close"]\')')
    await assertNoErrors(chrome, "Expo 390 activity log")

    await chrome.send("Page.navigate", { url: `${base}/#/settings` })
    await chrome.until('document.body && document.body.innerText.includes("Appearance")')
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Light")')
    assert.equal(await chrome.until('document.documentElement.dataset.theme === "light" && getComputedStyle(document.body).backgroundColor === "rgb(246, 247, 249)"'), true, "Preact 390 Light theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Dark")')
    assert.equal(await chrome.until('document.documentElement.dataset.theme === "dark" && getComputedStyle(document.body).backgroundColor === "rgb(13, 17, 23)"'), true, "Preact 390 Dark theme toggle updates surface")
    await assertNoErrors(chrome, "Preact 390 settings")

    // Needs me dual-frontend approval + same-document SSE delivery verification (Expo approves S-2, Preact approves S-3)
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Page.navigate", { url: `${base}/x/needs` })
    await chrome.until('document.body && document.body.innerText.includes("Dark mode contrast tokens") && document.body.innerText.includes("Offline queue backoff")')
    await chrome.read('window.__sameDoc = "expo-needs-doc"')
    await clickCenter(chrome, '[...document.querySelectorAll("button, [role=button]")].find((e) => e.innerText.trim().startsWith("Approve"))')
    assert.equal(await chrome.until('document.body.innerText.includes("Pending")'), true, "Expo approve queues Pending inbox action")
    await waitForInboxFile(boardDir)
    const beforeDrain = Number(await chrome.read('performance.getEntriesByType("resource").filter((r) => r.name.includes("/api/snapshot")).length'))
    await drainInbox(board, boardDir)
    assert.equal(await chrome.until(`document.body && document.body.innerText.includes("Default timeout value?") && (!document.body.innerText.includes("Dark mode contrast tokens") || !document.body.innerText.includes("Offline queue backoff")) && performance.getEntriesByType("resource").filter((r) => r.name.includes("/api/snapshot")).length > ${beforeDrain}`), true, "Expo Needs me refreshes on SSE event after inbox drain")
    assert.equal(await chrome.read("window.__sameDoc"), "expo-needs-doc", "Expo live refresh stayed in the same document without reload")
    await assertNoErrors(chrome, "Expo needs approve")

    await chrome.send("Page.navigate", { url: `${base}/#/needs` })
    await chrome.until('document.body && document.body.innerText.includes("Default timeout value?") && Boolean([...document.querySelectorAll("button")].find((e) => e.innerText.trim().startsWith("Approve")))')
    await chrome.read('window.__sameDoc = "preact-needs-doc"')
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim().startsWith("Approve"))')
    await waitForInboxFile(boardDir)
    await drainInbox(board, boardDir)
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Default timeout value?") && !document.body.innerText.includes("Dark mode contrast tokens") && !document.body.innerText.includes("Offline queue backoff")'), true, "Preact Needs me approval drains and clears remaining spec_row")
    assert.equal(await chrome.read("window.__sameDoc"), "preact-needs-doc", "Preact live refresh stayed in the same document without reload")
    await assertNoErrors(chrome, "Preact needs approve")
  } finally {
    await chrome.close()
    await web.close()
  }
})
