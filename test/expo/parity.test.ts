import assert from "node:assert/strict"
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
  { name: "needs", expo: "/x/needs", preact: "/#/needs", shared: ["Dark mode contrast tokens", "Default timeout value?"], expoOnly: [] },
  { name: "activity", expo: "/x/activity", preact: "/#/activity", shared: ["T-1", "S-1", "View log ·"], expoOnly: ["Today ·"] },
  { name: "agents", expo: "/x/agents", preact: "/#/agents", shared: ["planner", "builder"], expoOnly: ["Agents"] },
  { name: "settings", expo: "/x/settings", preact: "/#/settings", shared: ["Settings", "Appearance", "Runner"], expoOnly: ["Model & provider fallbacks", "20-session cap", "Agents"] },
  { name: "product/signals", expo: "/x/product/signals", preact: "/#/product/signals", shared: ["Mobile users report slow initial load"], expoOnly: [] },
  { name: "product/decisions", expo: "/x/product/decisions", preact: "/#/product/decisions", shared: ["Adopt Expo Router static export"], expoOnly: [] },
  { name: "product/context", expo: "/x/product/context", preact: "/#/product/context", shared: ["OpenBoard is a local-first board", "Unified Expo web and mobile app", "OB1", "Change board state only through the board_* tools"], expoOnly: [] },
  { name: "stats", expo: "/x/stats", preact: "/#/stats", shared: ["Stats", "2", "Throughput", "Occupancy"], expoOnly: ["Cards finished", "0 requeued · 0 held"] },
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
      const res = await fetch(`${base}${route.expo}`)
      assert.equal(res.status, 200, `Direct GET ${route.expo} returns HTTP 200`)
    }

    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/#/board&t=${web.token}` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")'), true, "Preact root boots with token")
    await chrome.read('localStorage.setItem("openboard-scheme", "system")')

    await chrome.send("Page.navigate", { url: `${base}/x/#t=${web.token}` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")'), true, "Expo root /x/#t=<token> renders live Board cards")
    const rootState = JSON.parse(String(await chrome.read('JSON.stringify({ href: location.href, errors: window.__parityErrors })'))) as { href: string; errors: string[] }
    assert.equal(rootState.href.includes(web.token), false, "token is dropped from URL")
    assert.deepEqual(rootState.errors, [], "root /x/ has no console, hydration, rejection, or CSP errors")

    await chrome.send("Page.navigate", { url: "about:blank" })
    await chrome.until('location.href === "about:blank"')
    await chrome.send("Page.navigate", { url: `${base}/x/#/product/context&t=${web.token}` })
    assert.equal(await chrome.until('location.pathname === "/x/product/context" && document.body.innerText.includes("OpenBoard is a local-first board")'), true, "hash-boot deep link #/product/context navigates to /x/product/context")

    for (const vp of VIEWPORTS) {
      await chrome.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile })
      for (const scheme of SCHEMES) {
        await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme.name }] })
        for (const route of ROUTES) {
          const expoNeed = [...route.shared, ...route.expoOnly]
          await chrome.send("Page.navigate", { url: `${base}${route.expo}` })
          const expoReady = await chrome.until(`document.body && document.querySelector('[data-testid="app-shell"]') && getComputedStyle(document.querySelector('[data-testid="app-shell"]')).backgroundColor === ${JSON.stringify(scheme.bg)} && ${expoNeed.map((s) => `document.body.innerText.includes(${JSON.stringify(s)})`).join(" && ")}`)
          assert.equal(expoReady, true, `Expo ${vp.name} ${scheme.name} ${route.name} renders live fixture content`)
          const check = JSON.parse(String(await chrome.read(`JSON.stringify({
            scrollW: document.documentElement.scrollWidth,
            clientW: document.documentElement.clientWidth,
            bg: document.querySelector('[data-testid="app-shell"]') ? getComputedStyle(document.querySelector('[data-testid="app-shell"]')).backgroundColor : "",
            errors: window.__parityErrors
          })`))) as { scrollW: number; clientW: number; bg: string; errors: string[] }
          assert.ok(check.scrollW <= check.clientW + 1, `Expo ${vp.name} ${scheme.name} ${route.name} overflow: ${check.scrollW} > ${check.clientW}`)
          assert.equal(check.bg, scheme.bg, `Expo ${vp.name} ${scheme.name} ${route.name} applies ${scheme.name} theme surface`)
          assert.deepEqual(check.errors, [], `Expo ${vp.name} ${scheme.name} ${route.name} errors: ${check.errors.join("; ")}`)

          await chrome.send("Page.navigate", { url: `${base}${route.preact}` })
          const preactReady = await chrome.until(`(() => { if (!document.body) return false; if (document.documentElement.dataset.theme !== ${JSON.stringify(scheme.name)}) return false; if (getComputedStyle(document.body).backgroundColor !== ${JSON.stringify(scheme.bg)}) return false; const all = document.body.innerText + " " + [...document.querySelectorAll("input,textarea")].map((e) => e.value).join(" "); return ${route.shared.map((s) => `all.includes(${JSON.stringify(s)})`).join(" && ")}; })()`)
          assert.equal(preactReady, true, `Preact ${vp.name} ${scheme.name} ${route.name} renders matching fixture content and ${scheme.name} theme`)
          const pCheck = JSON.parse(String(await chrome.read(`JSON.stringify({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth })`))) as { scrollW: number; clientW: number }
          assert.ok(pCheck.scrollW <= pCheck.clientW + 1, `Preact ${vp.name} ${scheme.name} ${route.name} overflow: ${pCheck.scrollW} > ${pCheck.clientW}`)
        }
      }
    }

    // Board card detail + Roadmap parity on Expo and Preact (1440 dark)
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/x/board` })
    await chrome.until('document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\') && getComputedStyle(document.querySelector(\'[data-testid="app-shell"]\')).backgroundColor === "rgb(13, 17, 23)"')
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\')')
    assert.equal(await chrome.until('document.querySelector(\'[data-testid="card-detail"]\') && document.querySelector(\'[data-testid="card-detail"]\').innerText.includes("Dark mode contrast tokens") && Boolean(document.querySelector(\'[aria-label="Close"]\'))'), true, "Expo clicking board card opens CardDetailSheet")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Close"]\')')
    assert.equal(await chrome.until('!document.querySelector(\'[data-testid="card-detail"]\')'), true, "Expo Close dismisses CardDetailSheet")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=tab]")].find((e) => e.innerText.trim() === "Roadmap")')
    assert.equal(await chrome.until('document.body.innerText.includes("v0.13 Unified App")'), true, "Expo Roadmap tab displays seeded release")

    await chrome.send("Page.navigate", { url: `${base}/#/board` })
    await chrome.until('document.body && document.body.innerText.includes("Dark mode contrast tokens")')
    await clickCenter(chrome, '[...document.querySelectorAll("a.bcard-title")].find((e) => e.innerText.includes("Dark mode contrast tokens"))')
    assert.equal(await chrome.until('Boolean(document.getElementById("card-title")) && document.getElementById("card-title").innerText.includes("Dark mode contrast tokens") && Boolean(document.querySelector(\'[aria-label^="Close"]\'))'), true, "Preact clicking board card opens detail drawer")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label^="Close"]\')')
    assert.equal(await chrome.until('!document.getElementById("card-title")'), true, "Preact Close dismisses detail drawer")
    await chrome.send("Page.navigate", { url: `${base}/#/board/roadmap` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("v0.13 Unified App")'), true, "Preact Roadmap displays seeded release")

    // Activity session log with real seeded transcript entry on both Expo and Preact
    await chrome.send("Page.navigate", { url: `${base}/x/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.includes("View log ·"))')
    assert.equal(await chrome.until('Boolean(document.querySelector(\'[data-testid="session-log"]\')) && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("npm test -- retry") && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("Step 1")'), true, "Expo SessionLogSheet renders seeded transcript entries")
    await clickCenter(chrome, 'document.querySelector(\'[data-testid="session-log"] [aria-label="Close"]\')')
    assert.equal(await chrome.until('!document.querySelector(\'[data-testid="session-log"]\')'), true, "Expo Close dismisses SessionLogSheet")

    await chrome.send("Page.navigate", { url: `${base}/#/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, '[...document.querySelectorAll("a, button")].find((e) => e.innerText.includes("View log ·"))')
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("npm test -- retry") && Boolean(document.querySelector(\'[aria-label="Close"]\'))'), true, "Preact session log drawer renders seeded transcript entry")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Close"]\')')

    // Settings theme toggle (both frontends) + narrow 390 Settings -> Agents link
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await chrome.send("Page.navigate", { url: `${base}/x/settings` })
    await chrome.until('document.body && document.body.innerText.includes("20-session cap")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Light")')
    assert.equal(await chrome.until('getComputedStyle(document.querySelector(\'[data-testid="app-shell"]\')).backgroundColor === "rgb(246, 247, 249)"'), true, "Expo 390 Light theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Dark")')
    assert.equal(await chrome.until('getComputedStyle(document.querySelector(\'[data-testid="app-shell"]\')).backgroundColor === "rgb(13, 17, 23)"'), true, "Expo 390 Dark theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=link]")].find((e) => e.innerText.trim() === "Agents")')
    assert.equal(await chrome.until('location.pathname === "/x/agents" && document.body.innerText.includes("planner")'), true, "Expo 390 Settings Agents link reaches /x/agents")

    await chrome.send("Page.navigate", { url: `${base}/#/settings` })
    await chrome.until('document.body && document.body.innerText.includes("Appearance")')
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Light")')
    assert.equal(await chrome.until('document.documentElement.dataset.theme === "light" && getComputedStyle(document.body).backgroundColor === "rgb(246, 247, 249)"'), true, "Preact 390 Light theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Dark")')
    assert.equal(await chrome.until('document.documentElement.dataset.theme === "dark" && getComputedStyle(document.body).backgroundColor === "rgb(13, 17, 23)"'), true, "Preact 390 Dark theme toggle updates surface")

    // Needs me approve -> live SSE update without reload (Expo) + parity on Preact
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Page.navigate", { url: `${base}/x/needs` })
    await chrome.until('document.body && document.body.innerText.includes("Dark mode contrast tokens") && Boolean([...document.querySelectorAll("button, [role=button]")].find((e) => e.innerText.trim().startsWith("Approve")))')
    await clickCenter(chrome, '[...document.querySelectorAll("button, [role=button]")].find((e) => e.innerText.trim().startsWith("Approve"))')
    assert.equal(await chrome.until('document.body.innerText.includes("Pending")'), true, "Approving S-2 queues a Pending inbox action")
    drainInbox(board, boardDir)
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Default timeout value?") && !document.body.innerText.includes("Dark mode contrast tokens")'), true, "Drained approval live-refreshes Expo Needs me via SSE without reload")
    await chrome.send("Page.navigate", { url: `${base}/#/needs` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Default timeout value?") && !document.body.innerText.includes("Dark mode contrast tokens")'), true, "Preact needs reflects the Expo approval")
  } finally {
    await chrome.close()
    await web.close()
  }
})
