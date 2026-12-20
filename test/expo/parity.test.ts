import assert from "node:assert/strict"
import { test } from "node:test"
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
  { name: "board", expo: "/x/board", expect: ["Implement bounded retry helper", "Add retry unit tests"] },
  { name: "needs", expo: "/x/needs", expect: ["Dark mode contrast tokens", "Default timeout value?"] },
  { name: "activity", expo: "/x/activity", expect: ["Activity", "Sessions"] },
  { name: "agents", expo: "/x/agents", expect: ["Agents", "planner"] },
  { name: "settings", expo: "/x/settings", expect: ["Settings", "Model & provider fallbacks", "Agents"] },
  { name: "product/signals", expo: "/x/product/signals", expect: ["Mobile users report slow initial load"] },
  { name: "product/decisions", expo: "/x/product/decisions", expect: ["Adopt Expo Router static export"] },
  { name: "product/context", expo: "/x/product/context", expect: ["OpenBoard is a local-first board", "Unified Expo web and mobile app"] },
  { name: "stats", expo: "/x/stats", expect: ["Stats"] },
] as const

const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900, mobile: false },
  { name: "820", width: 820, height: 1024, mobile: false },
  { name: "390", width: 390, height: 844, mobile: true },
] as const

const SCHEMES = ["dark", "light"] as const

async function clickCenter(chrome: Awaited<ReturnType<typeof openChrome>>, selectorExpr: string) {
  const raw = await chrome.read(`(() => {
    const el = ${selectorExpr};
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  })()`)
  assert.ok(raw, `element found for click: ${selectorExpr}`)
  const { x, y } = JSON.parse(String(raw)) as { x: number; y: number }
  await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 })
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 })
}

test("Expo /x/ renders all ported screens cleanly across 1440/820/390 dark+light with Preact parity", { skip: chromeSkip(findChrome(), process.env), timeout: 180_000 }, async () => {
  built()
  const browser = findChrome()
  assert.ok(browser)
  const { project } = seedParityProject()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const chrome = await openChrome(browser, "expo-parity")
  try {
    await chrome.send("Page.enable")
    await chrome.send("Runtime.enable")
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: COLLECTOR })

    const base = `http://127.0.0.1:${web.port}`
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/x/#t=${web.token}` })
    const booted = await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")')
    assert.equal(booted, true, "root /x/#t=<token> renders live Board cards")
    const rootState = JSON.parse(String(await chrome.read('JSON.stringify({ href: location.href, errors: window.__parityErrors })'))) as { href: string; errors: string[] }
    assert.equal(rootState.href.includes(web.token), false, "token is dropped from URL")
    assert.deepEqual(rootState.errors, [], "root /x/ has no console, hydration, rejection, or CSP errors")

    await chrome.send("Page.navigate", { url: "about:blank" })
    await chrome.until('location.href === "about:blank"')
    await chrome.send("Page.navigate", { url: `${base}/x/#/product/context&t=${web.token}` })
    const ctxBooted = await chrome.until('location.pathname === "/x/product/context" && document.body.innerText.includes("OpenBoard is a local-first board")')
    assert.equal(ctxBooted, true, "hash-boot deep link #/product/context navigates to /x/product/context")

    for (const vp of VIEWPORTS) {
      await chrome.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile })
      for (const scheme of SCHEMES) {
        await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] })
        for (const route of ROUTES) {
          await chrome.send("Page.navigate", { url: `${base}${route.expo}` })
          const ready = await chrome.until(`document.body && ${route.expect.map((s) => `document.body.innerText.includes(${JSON.stringify(s)})`).join(" && ")}`)
          assert.equal(ready, true, `${vp.name} ${scheme} ${route.name} renders expected content`)
          const check = JSON.parse(String(await chrome.read('JSON.stringify({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, errors: window.__parityErrors })'))) as {
            scrollW: number
            clientW: number
            errors: string[]
          }
          assert.ok(check.scrollW <= check.clientW + 1, `${vp.name} ${scheme} ${route.name} has horizontal overflow: ${check.scrollW} > ${check.clientW}`)
          assert.deepEqual(check.errors, [], `${vp.name} ${scheme} ${route.name} errors: ${check.errors.join("; ")}`)
        }
      }
    }

    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/x/board` })
    await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.includes("Implement bounded retry helper"))')
    const detailOpened = await chrome.until('document.body.innerText.includes("Close") && document.body.innerText.includes("Retry policy bounds")')
    assert.equal(detailOpened, true, "clicking a board card opens CardDetailSheet")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Close")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=tab]")].find((e) => e.innerText.trim() === "Roadmap")')
    const roadmapOpened = await chrome.until('document.body.innerText.includes("Unified mobile + web app")')
    assert.equal(roadmapOpened, true, "Roadmap tab displays seeded roadmap phase")

    await chrome.send("Page.navigate", { url: `${base}/x/settings` })
    await chrome.until('document.body && document.body.innerText.includes("Appearance")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Light")')
    const lightBg = await chrome.until('getComputedStyle(document.querySelector("#root > div > div > div")).backgroundColor === "rgb(246, 247, 249)"')
    assert.equal(lightBg, true, "Light theme preference updates shell surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Dark")')
    const darkBg = await chrome.until('getComputedStyle(document.querySelector("#root > div > div > div")).backgroundColor === "rgb(13, 17, 23)"')
    assert.equal(darkBg, true, "Dark theme preference updates shell surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=link]")].find((e) => e.innerText.trim() === "Agents")')
    const agentsReached = await chrome.until('location.pathname === "/x/agents" && document.body.innerText.includes("planner")')
    assert.equal(agentsReached, true, "Settings Agents link reaches /x/agents")

    await chrome.send("Page.navigate", { url: `${base}/x/needs` })
    await chrome.until('document.body && document.body.innerText.includes("Dark mode contrast tokens")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Approve")')
    const approved = await chrome.until('!document.body.innerText.includes("Dark mode contrast tokens")')
    assert.equal(approved, true, "Approving S-2 in Needs me clears it from waiting approvals")

    await chrome.send("Page.navigate", { url: `${base}/#t=${web.token}` })
    const preactBoard = await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")')
    assert.equal(preactBoard, true, "Preact board renders the same fixture card")
    await chrome.send("Page.navigate", { url: `${base}/#/needs` })
    const preactNeeds = await chrome.until('document.body && document.body.innerText.includes("Default timeout value?")')
    assert.equal(preactNeeds, true, "Preact needs reflects the same remaining question after Expo approval")
  } finally {
    await chrome.close()
    await web.close()
  }
})
