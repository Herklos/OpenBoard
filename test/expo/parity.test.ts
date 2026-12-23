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
  window.__liveEvents = [];
  window.__snapshotGets = 0;
  window.__snapshotInflight = 0;
  window.addEventListener("error", (e) => window.__parityErrors.push("error: " + (e.message || e.error)));
  window.addEventListener("unhandledrejection", (e) => window.__parityErrors.push("rejection: " + ((e.reason && e.reason.message) || e.reason)));
  window.addEventListener("securitypolicyviolation", (e) => window.__parityErrors.push("csp: " + e.violatedDirective + " " + e.blockedURI));
  const origErr = console.error.bind(console);
  console.error = (...args) => { window.__parityErrors.push("console.error: " + args.map(String).join(" ")); origErr(...args); };
  const origFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const url = typeof args[0] === "string" ? args[0] : (args[0] && args[0].url) || "";
    const delay = Number(window.__boardDelayMs) || 0;
    if (delay > 0 && url.includes("/api/board")) await new Promise((resolve) => setTimeout(resolve, delay));
    const snap = url.includes("/api/snapshot");
    if (snap) { window.__snapshotGets++; window.__snapshotInflight++; }
    try {
      const res = await origFetch(...args);
      if (url.includes("/api/stream") && res.ok && res.body) {
        const dec = new TextDecoder();
        const tap = new TransformStream({ transform(chunk, ctrl) { window.__liveEvents.push(dec.decode(chunk, { stream: true })); ctrl.enqueue(chunk); } });
        return new Response(res.body.pipeThrough(tap), { status: res.status, statusText: res.statusText, headers: res.headers });
      }
      return res;
    } finally {
      if (snap) window.__snapshotInflight--;
    }
  };
`

const ROUTES = [
  { name: "board", expo: "/board", preact: "/legacy/#/board", shared: ["Dark mode contrast tokens"], expoOnly: ["Roadmap"] },
  { name: "roadmap", expo: "/?view=roadmap", preact: "/legacy/#/board/roadmap", shared: ["v0.13 Unified App"], expoOnly: [] },
  { name: "needs", expo: "/needs", preact: "/legacy/#/needs", shared: ["Dark mode contrast tokens", "Offline queue backoff", "Default timeout value?"], expoOnly: [] },
  { name: "activity", expo: "/activity", preact: "/legacy/#/activity", shared: ["T-1", "S-1", "View log ·"], expoOnly: [] },
  { name: "agents", expo: "/agents", preact: "/legacy/#/agents", shared: ["planner", "builder"], expoOnly: ["Agents"] },
  { name: "settings", expo: "/settings", preact: "/legacy/#/settings", shared: ["Settings", "Appearance", "Runner"], expoOnly: ["Model & provider fallbacks", "20-session cap", "Agents"] },
  { name: "product/signals", expo: "/product/signals", preact: "/legacy/#/product/signals", shared: ["Mobile users report slow initial load"], expoOnly: [] },
  { name: "product/decisions", expo: "/product/decisions", preact: "/legacy/#/product/decisions", shared: ["Adopt Expo Router static export"], expoOnly: [] },
  { name: "product/context", expo: "/product/context", preact: "/legacy/#/product/context", shared: ["OpenBoard is a local-first board", "Unified Expo web and mobile app", "OB1", "Change board state only through the board_* tools"], expoOnly: [] },
  { name: "stats", expo: "/stats", preact: "/legacy/#/stats", shared: ["Stats", "Throughput", "Occupancy"], expoOnly: ["Cards finished", "0 requeued · 0 held"] },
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

async function assertNoErrors(chrome: Awaited<ReturnType<typeof openChrome>>, label: string, cdpErrors: string[]) {
  const errs = JSON.parse(String(await chrome.read("JSON.stringify(window.__parityErrors)"))) as string[]
  assert.deepEqual(errs, [], `${label} errors: ${errs.join("; ")}`)
  assert.deepEqual(cdpErrors, [], `${label} browser log: ${cdpErrors.join("; ")}`)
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

function approveButtonForCardExpr(cardTitle: string) {
  return `(() => {
    const btns = [...document.querySelectorAll("button, [role=button]")].filter((e) => e.innerText.trim().startsWith("Approve"));
    return btns.find((btn) => {
      let cur = btn.parentElement;
      while (cur && cur !== document.body) {
        if (cur.innerText.includes(${JSON.stringify(cardTitle)})) return cur.querySelectorAll("button, [role=button]").length < 8 && [...cur.querySelectorAll("button, [role=button]")].filter((e) => e.innerText.trim().startsWith("Approve")).length === 1;
        cur = cur.parentElement;
      }
      return false;
    }) || null;
  })()`
}

function logButtonForCardExpr(cardId: string, sessionId?: string) {
  return `(() => {
    return [...document.querySelectorAll("[role=button]")].find((btn) => {
      if (!btn.innerText.includes("View log ·")) return false;
      if (${JSON.stringify(sessionId ?? "")} && btn.getAttribute("data-session") !== ${JSON.stringify(sessionId ?? "")}) return false;
      let cur = btn.parentElement;
      while (cur && cur !== document.body) {
        const logs = [...cur.querySelectorAll("[role=button]")].filter((e) => e.innerText.includes("View log ·"));
        const cardHit = [...cur.querySelectorAll("[role=button], [role=link], span, div, p")].some((e) => e.childNodes.length && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === ${JSON.stringify(cardId)}));
        if (cardHit && logs.length === 1 && logs[0] === btn) return true;
        cur = cur.parentElement;
      }
      return false;
    }) || null;
  })()`
}

function expoFinishedCardsExpr(count: number) {
  return `(() => [...document.querySelectorAll("div")].some((el) => {
    const kids = [...el.children];
    return kids.length >= 2 && kids[0].textContent?.trim() === "Cards finished" && kids[1].textContent?.trim() === ${JSON.stringify(String(count))};
  }))()`
}

const EXPO_OVERFLOW = `(() => {
  const root = document.documentElement;
  const clipped = [];
  if (root.scrollWidth > root.clientWidth + 1) clipped.push("root");
  for (const el of document.querySelectorAll("*")) {
    const style = getComputedStyle(el);
    const oy = style.overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    const ox = style.overflowX;
    if (ox === "auto" || ox === "scroll") continue;
    if (el.scrollWidth > el.clientWidth + 1) clipped.push(el.tagName.toLowerCase() + (el.getAttribute("data-testid") ? "#" + el.getAttribute("data-testid") : ""));
  }
  return {
    scrollW: root.scrollWidth,
    clientW: root.clientWidth,
    clipped,
    bg: getComputedStyle(document.querySelector('[data-testid="app-shell"]')).backgroundColor,
  };
})()`

test("Expo / matches Preact / across all ported screens, 1440/820/390, dark+light, and interactive flows", { skip: chromeSkip(findChrome(), process.env), timeout: 240_000 }, async () => {
  built()
  const browser = findChrome()
  assert.ok(browser)
  const { project, board, boardDir } = seedParityProject()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const chrome = await openChrome(browser, "expo-parity")
    const cdpErrors: string[] = []
    chrome.ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { method?: string; params?: { type?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: { text?: string; exception?: { description?: string } }; entry?: { level?: string; text?: string; url?: string; source?: string } } }
      if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") cdpErrors.push(message.params.args?.map((arg) => String(arg.value ?? arg.description ?? "")).join(" ") || "console error")
      if (message.method === "Runtime.exceptionThrown") cdpErrors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text || "exception")
      if (message.method === "Log.entryAdded" && message.params?.entry?.level === "error") cdpErrors.push(message.params.entry.text ?? "log error")
    })
    try {
    await chrome.send("Page.enable")
    await chrome.send("Runtime.enable")
    await chrome.send("Log.enable")
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: COLLECTOR })

    const base = `http://127.0.0.1:${web.port}`
    for (const route of ROUTES) {
      const res = await fetch(`${base}${route.expo.split("?")[0]}`)
      assert.equal(res.status, 200, `Direct GET ${route.expo} returns HTTP 200`)
    }

    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/activity` })
    assert.equal(await chrome.until('(() => { const text = document.body?.innerText || ""; return text.includes("Expired") && text.includes("This link has expired") && !text.includes("Loading…"); })()'), true, "Direct Expo /activity without a stored token reaches a terminal expired state")
    await assertNoErrors(chrome, "Expo tokenless /activity", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/board&t=${web.token}` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")'), true, "Preact root boots with token")
    await chrome.read('localStorage.setItem("openboard-scheme", "system")')
    await assertNoErrors(chrome, "Preact boot", cdpErrors)

    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__boardDelayMs = 1500;" })
    await chrome.send("Page.navigate", { url: `${base}/#t=${web.token}` })
    assert.equal(await chrome.until('(() => { const text = document.body?.innerText || ""; if (text.includes("This link has expired")) return false; return text.includes("Loading board…") || text.includes("Loading…") || Boolean(document.querySelector("[role=progressbar][aria-busy=true]")); })()'), true, "Expo root with delayed Board stays loading without a false expired error")
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("Implement bounded retry helper")'), true, "Expo root /#t=<token> renders live Board cards")
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__boardDelayMs = 0;" })
    const href = String(await chrome.read("location.href"))
    assert.equal(href.includes(web.token), false, "token is dropped from URL")
    await assertNoErrors(chrome, "Expo root /", cdpErrors)

    // Direct-load hydration regression checks for parameterized static routes
    await chrome.send("Page.navigate", { url: `${base}/activity?q=builder` })
    assert.equal(await chrome.until('(() => { const input = document.querySelector("input"); return Boolean(input && input.value === "builder" && document.body.innerText.includes("T-1") && !document.body.innerText.includes("S-2")); })()'), true, "Direct load /activity?q=builder hydrates cleanly and filters out non-builder rows")
    await assertNoErrors(chrome, "Expo /activity?q=builder", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/?view=roadmap` })
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("v0.13 Unified App")'), true, "Direct load /?view=roadmap hydrates cleanly")
    await assertNoErrors(chrome, "Expo /?view=roadmap", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/stats?since=30d` })
    assert.equal(await chrome.until('(() => { const b = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b && b.getAttribute("aria-pressed") === "true"); })()'), true, "Direct load /stats?since=30d hydrates cleanly with 30 days pressed")
    await assertNoErrors(chrome, "Expo /stats?since=30d", cdpErrors)

    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 520, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Page.navigate", { url: `${base}/settings?focus=daily-limit` })
    assert.equal(await chrome.until('(() => { const card = document.querySelector(\'[data-testid="settings-daily-limit"]\'); if (!card || !card.innerText.includes("20-session cap")) return false; if (getComputedStyle(card).borderTopWidth !== "2px") return false; const r = card.getBoundingClientRect(); return r.top >= 0 && r.top < 220 && r.bottom > 0; })()'), true, "Direct load /settings?focus=daily-limit scrolls to and highlights runner card after hydration")
    await assertNoErrors(chrome, "Expo /settings?focus=daily-limit", cdpErrors)
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })

    await chrome.send("Page.navigate", { url: "about:blank" })
    await chrome.until('location.href === "about:blank"')
    await chrome.send("Page.navigate", { url: `${base}/#/product/context&t=${web.token}` })
    assert.equal(await chrome.until('location.pathname === "/product/context" && (document.body.innerText.includes("OpenBoard is a local-first board") || (document.getElementById("pitch")?.value || "").includes("OpenBoard is a local-first board"))'), true, "hash-boot deep link #/product/context navigates to /product/context")
    await assertNoErrors(chrome, "Expo hash-boot deep link", cdpErrors)

    // Full 6-configuration matrix (1440/820/390 x dark/light) across all 10 routes + paired card detail open/close on Board
    for (const vp of VIEWPORTS) {
      await chrome.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile })
      for (const scheme of SCHEMES) {
        await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme.name }] })
        for (const route of ROUTES) {
          const expoNeed = [...route.shared, ...route.expoOnly]
          await chrome.send("Page.navigate", { url: `${base}${route.expo}` })
          const expoReady = await chrome.until(`(() => { if (!document.body || !document.querySelector('[data-testid="app-shell"]')) return false; if (getComputedStyle(document.querySelector('[data-testid="app-shell"]')).backgroundColor !== ${JSON.stringify(scheme.bg)}) return false; const all = document.body.innerText + " " + [...document.querySelectorAll("input,textarea")].map((e) => e.value).join(" "); return ${expoNeed.map((s) => `all.includes(${JSON.stringify(s)})`).join(" && ")}; })()`)
          assert.equal(expoReady, true, `Expo ${vp.name} ${scheme.name} ${route.name} renders live fixture content`)
          if (route.name === "stats") {
            const matched = await chrome.until(expoFinishedCardsExpr(2))
            assert.equal(matched, true, `Expo ${vp.name} ${scheme.name} stats shows Cards finished = 2`)
          }
          const check = JSON.parse(String(await chrome.read(`JSON.stringify(${EXPO_OVERFLOW})`))) as { scrollW: number; clientW: number; clipped: string[]; bg: string }
          assert.deepEqual(check.clipped, [], `Expo ${vp.name} ${scheme.name} ${route.name} overflow: ${check.clipped.join(", ") || `${check.scrollW} > ${check.clientW}`}`)
          assert.equal(check.bg, scheme.bg, `Expo ${vp.name} ${scheme.name} ${route.name} applies ${scheme.name} theme surface`)
          if (vp.mobile) {
            const phoneNav = JSON.parse(String(await chrome.read(`JSON.stringify((() => {
              const tabs = [...document.querySelectorAll('[role=tab]')].map((e) => (e.getAttribute('aria-label') || e.querySelector('.needs-label')?.textContent || e.textContent || '').trim());
              const more = [...document.querySelectorAll('button, [role=button]')].some((e) => (e.getAttribute('aria-label') || e.textContent || '').trim() === 'More');
              return { agents: tabs.includes('Agents'), needs: tabs.some((t) => t === 'Needs me' || /^Needs me \\d+$/.test(t)), board: tabs.includes('Board'), more, stage: tabs.some((t) => /^(Needs me|Draft|Ready|Running|Review|Done) \\(\\d+\\)$/.test(t)) };
            })())`))) as { agents: boolean; needs: boolean; board: boolean; more: boolean; stage: boolean }
            assert.equal(phoneNav.agents, false, `Expo ${vp.name} ${scheme.name} ${route.name} phone bottom nav omits Agents`)
            assert.equal(phoneNav.needs && phoneNav.board && phoneNav.more, true, `Expo ${vp.name} ${scheme.name} ${route.name} phone bottom nav present`)
            if (route.name === "board") assert.equal(phoneNav.stage, true, `Expo ${vp.name} ${scheme.name} board phone stage tabs present`)
          } else {
            const desktopNav = JSON.parse(String(await chrome.read(`JSON.stringify((() => {
              const tabs = [...document.querySelectorAll('[role=tab]')].map((e) => (e.getAttribute('aria-label') || e.querySelector('.needs-label')?.textContent || e.textContent || '').trim());
              const product = [...document.querySelectorAll('[role=link], a')].some((e) => (e.getAttribute('aria-label') || e.textContent || '').trim() === 'Product');
              const agents = Boolean(document.querySelector('[data-testid="agents-rail-toggle"]')); return { agents, board: tabs.includes('Board'), product, stage: tabs.some((t) => /^(Needs me|Draft|Ready|Running|Review|Done) \\(\\d+\\)$/.test(t)) };
            })())`))) as { agents: boolean; board: boolean; product: boolean; stage: boolean }
            assert.equal(desktopNav.agents && desktopNav.board && desktopNav.product, true, `Expo ${vp.name} ${scheme.name} ${route.name} top navigation present`)
            if (route.name === "board") {
              assert.equal(desktopNav.stage, false, `Expo ${vp.name} ${scheme.name} board omits phone stage tabs`)
              assert.equal(await chrome.until('document.body.innerText.includes("Dark mode contrast tokens") && document.body.innerText.includes("Implement bounded retry helper")'), true, `Expo ${vp.name} ${scheme.name} board shows desktop columns`)
            }
          }
          if (route.name === "board") {
            await clickCenter(chrome, 'document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\')')
            assert.equal(await chrome.until('document.querySelector(\'[data-testid="card-detail"]\') && document.querySelector(\'[data-testid="card-detail"]\').innerText.includes("Dark mode contrast tokens")'), true, `Expo ${vp.name} ${scheme.name} card detail opens`)
            await clickCenter(chrome, 'document.querySelector(\'[aria-label="Close"]\')')
            assert.equal(await chrome.until('!document.querySelector(\'[data-testid="card-detail"]\')'), true, `Expo ${vp.name} ${scheme.name} card detail closes`)
          }
          await assertNoErrors(chrome, `Expo ${vp.name} ${scheme.name} ${route.name}`, cdpErrors)

          await chrome.send("Page.navigate", { url: `${base}${route.preact}` })
          const preactReady = await chrome.until(`(() => { if (!document.body) return false; if (document.documentElement.dataset.theme !== ${JSON.stringify(scheme.name)}) return false; if (getComputedStyle(document.body).backgroundColor !== ${JSON.stringify(scheme.bg)}) return false; const all = document.body.innerText + " " + [...document.querySelectorAll("input,textarea")].map((e) => e.value).join(" "); return ${route.shared.map((s) => `all.includes(${JSON.stringify(s)})`).join(" && ")}; })()`)
          assert.equal(preactReady, true, `Preact ${vp.name} ${scheme.name} ${route.name} renders matching fixture content and ${scheme.name} theme`)
          if (route.name === "stats") {
            const matched = await chrome.until('document.querySelector(".kpis p strong")?.textContent?.trim() === "2"')
            assert.equal(matched, true, `Preact ${vp.name} ${scheme.name} stats shows finished cards = 2`)
          }
          const pCheck = JSON.parse(String(await chrome.read(`JSON.stringify({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth })`))) as { scrollW: number; clientW: number }
          assert.ok(pCheck.scrollW <= pCheck.clientW + 1, `Preact ${vp.name} ${scheme.name} ${route.name} overflow: ${pCheck.scrollW} > ${pCheck.clientW}`)
          if (vp.mobile) {
            assert.equal(await chrome.until('(() => { const nav = document.querySelector("[data-bottom]"); return Boolean(nav && getComputedStyle(nav).display === "flex"); })()'), true, `Preact ${vp.name} ${scheme.name} ${route.name} bottom navigation visible`)
            if (route.name === "board") {
              assert.equal(await chrome.until('(() => { const sw = document.querySelector("[data-col-switch]"); return Boolean(sw && getComputedStyle(sw).display === "flex"); })()'), true, `Preact ${vp.name} ${scheme.name} board phone column switch visible`)
            }
          } else {
            assert.equal(await chrome.until('(() => { const nav = document.querySelector("[data-bottom]"); const links = document.querySelector(".nav-links"); return Boolean(nav && getComputedStyle(nav).display === "none" && links && getComputedStyle(links).display !== "none"); })()'), true, `Preact ${vp.name} ${scheme.name} ${route.name} top navigation present`)
            if (route.name === "board") {
              assert.equal(await chrome.until('(() => { const sw = document.querySelector("[data-col-switch]"); return Boolean(sw && getComputedStyle(sw).display === "none") && document.body.innerText.includes("Dark mode contrast tokens") && document.body.innerText.includes("Implement bounded retry helper"); })()'), true, `Preact ${vp.name} ${scheme.name} board shows desktop columns`)
            }
          }
          if (route.name === "board") {
            await clickCenter(chrome, '[...document.querySelectorAll("a.bcard-title")].find((e) => e.innerText.includes("Dark mode contrast tokens"))')
            assert.equal(await chrome.until('Boolean(document.getElementById("card-title")) && document.getElementById("card-title").innerText.includes("Dark mode contrast tokens") && Boolean(document.querySelector(\'[aria-label^="Close"]\'))'), true, `Preact ${vp.name} ${scheme.name} card detail opens`)
            await clickCenter(chrome, 'document.querySelector(\'[aria-label^="Close"]\')')
            assert.equal(await chrome.until('!document.getElementById("card-title")'), true, `Preact ${vp.name} ${scheme.name} card detail closes`)
          }
          await assertNoErrors(chrome, `Preact ${vp.name} ${scheme.name} ${route.name}`, cdpErrors)
        }
      }
    }

    // 1440 dark: Paired Roadmap tab click, Activity session log, Agents -> Activity, and Stats range toggle (Expo & Preact)
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/board` })
    await chrome.until('Boolean(document.querySelector(\'[aria-label="Open S-2 Dark mode contrast tokens"]\'))')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=tab]")].find((e) => e.innerText.trim() === "Roadmap")')
    assert.equal(await chrome.until('document.body.innerText.includes("v0.13 Unified App")'), true, "Expo Roadmap tab click displays seeded release")
    await assertNoErrors(chrome, "Expo 1440 dark roadmap tab", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/board` })
    await chrome.until('Boolean(document.querySelector(\'a[href="#/board/roadmap"]\'))')
    await clickCenter(chrome, 'document.querySelector(\'a[href="#/board/roadmap"]\')')
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("v0.13 Unified App")'), true, "Preact Roadmap tab click displays seeded release")
    await assertNoErrors(chrome, "Preact 1440 dark roadmap tab", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, 'document.querySelector(\'input[aria-label="Filter by role, card or tag"]\')')
    await chrome.read(`(() => {
      const input = document.querySelector('input[aria-label="Filter by role, card or tag"]');
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      set.call(input, "builder");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return input.value;
    })()`)
    assert.equal(await chrome.until('location.search.includes("q=builder") && document.querySelector(\'input[aria-label="Filter by role, card or tag"]\')?.value === "builder"'), true, "Expo activity search debounce commits q= to URL")
    assert.equal(await chrome.until(`Boolean(${logButtonForCardExpr("T-1")}) && document.body.innerText.includes("T-1") && !document.body.innerText.includes("S-2")`), true, "Expo activity filter shows builder T-1 row")
    await clickCenter(chrome, logButtonForCardExpr("T-1"))
    assert.equal(await chrome.until('Boolean(document.querySelector(\'[data-testid="session-log"]\')) && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("parity-build-1 npm test -- retry-helper") && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("Step 1")'), true, "Expo SessionLogSheet renders s-build-1 transcript")
    assert.equal(await chrome.until('(() => { const q = new URLSearchParams(location.search); return q.get("q") === "builder" && q.get("session") === "s-build-1"; })()'), true, "Expo session drawer ack keeps committed search and exact session in URL")
    const activityOpenUrl = String(await chrome.read("location.pathname + location.search"))
    await clickCenter(chrome, 'document.querySelector(\'[data-testid="session-log"] [aria-label="Close"]\')')
    assert.equal(await chrome.until('!document.querySelector(\'[data-testid="session-log"]\') && (() => { const s = new URLSearchParams(location.search).get("session"); return !s; })()'), true, "Expo SessionLogSheet closes and clears session from URL")
    await chrome.send("Page.navigate", { url: `${base}${activityOpenUrl}` })
    assert.equal(await chrome.until('(() => { const q = new URLSearchParams(location.search); return q.get("q") === "builder" && q.get("session") === "s-build-1" && Boolean(document.querySelector(\'[data-testid="session-log"]\')) && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("parity-build-1 npm test -- retry-helper"); })()'), true, "Expo reload of open session URL restores search and transcript")
    await assertNoErrors(chrome, "Expo 1440 dark activity", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, '[...document.querySelectorAll("a")].find((e) => e.innerText.includes("View log ·") && (e.getAttribute("href") || "").includes("session=s-build-1"))')
    assert.equal(await chrome.until('document.body && document.body.innerText.includes("parity-build-1 npm test -- retry-helper") && Boolean(document.querySelector(\'[aria-label="Close"]\'))'), true, "Preact session log renders s-build-1 transcript")
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Close"]\')')
    await assertNoErrors(chrome, "Preact 1440 dark activity", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/agents` })
    await chrome.until('Boolean(document.querySelector(\'[aria-label="Open builder activity"]\'))')
    await clickCenter(chrome, 'document.querySelector(\'[aria-label="Open builder activity"]\')')
    assert.equal(await chrome.until('location.pathname === "/activity" && location.search.includes("q=builder") && document.querySelector("input")?.value === "builder"'), true, "Expo Agents role row navigates to filtered Activity")
    await assertNoErrors(chrome, "Expo 1440 dark agents->activity", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/agents` })
    await chrome.until('document.body && document.body.innerText.includes("builder")')
    await clickCenter(chrome, '[...document.querySelectorAll("a, button, [role=button]")].find((e) => e.innerText.includes("builder"))')
    assert.equal(await chrome.until('location.hash.includes("activity") && location.hash.includes("builder")'), true, "Preact Agents role row navigates to filtered Activity")
    await assertNoErrors(chrome, "Preact 1440 dark agents->activity", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/stats` })
    assert.equal(await chrome.until(`(() => { if (!(${expoFinishedCardsExpr(2)})) return false; const b7 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "7 days"); const b30 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b7?.getAttribute("aria-pressed") === "true" && b30?.getAttribute("aria-pressed") !== "true"); })()`), true, "Expo Stats starts on 7 days with Cards finished = 2")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days")')
    assert.equal(await chrome.until(`(() => { const b30 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b30?.getAttribute("aria-pressed") === "true" && location.search.includes("since=30d") && (${expoFinishedCardsExpr(3)})); })()`), true, "Expo Stats switches to 30 days, updates URL, and shows Cards finished = 3")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days")')
    assert.equal(await chrome.until(`(() => { const b30 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b30?.getAttribute("aria-pressed") === "true" && location.search.includes("since=30d") && (${expoFinishedCardsExpr(3)})); })()`), true, "Expo Stats re-selecting 30 days stays on 30 days without stacking history")
    await chrome.read("history.back()")
    assert.equal(await chrome.until(`(() => { const b7 = [...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "7 days"); return Boolean(b7?.getAttribute("aria-pressed") === "true" && !location.search.includes("since=30d") && (${expoFinishedCardsExpr(2)})); })()`), true, "Expo Stats Back restores 7 days with Cards finished = 2")
    await assertNoErrors(chrome, "Expo 1440 dark stats", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/stats` })
    assert.equal(await chrome.until('(() => { const b7 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "7 days"); const b30 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b7?.getAttribute("aria-pressed") === "true" && b30?.getAttribute("aria-pressed") !== "true" && document.querySelector(".kpis p strong")?.textContent?.trim() === "2"); })()'), true, "Preact Stats starts on 7 days with finished cards = 2")
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days")')
    assert.equal(await chrome.until('(() => { const b30 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b30?.getAttribute("aria-pressed") === "true" && location.hash.includes("since=30d") && document.querySelector(".kpis p strong")?.textContent?.trim() === "3"); })()'), true, "Preact Stats switches to 30 days, updates hash, and shows finished cards = 3")
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days")')
    assert.equal(await chrome.until('(() => { const b30 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "30 days"); return Boolean(b30?.getAttribute("aria-pressed") === "true" && location.hash.includes("since=30d") && document.querySelector(".kpis p strong")?.textContent?.trim() === "3"); })()'), true, "Preact Stats re-selecting 30 days stays on 30 days without stacking history")
    await chrome.read("history.back()")
    assert.equal(await chrome.until('(() => { const b7 = [...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "7 days"); return Boolean(b7?.getAttribute("aria-pressed") === "true" && !location.hash.includes("since=30d") && document.querySelector(".kpis p strong")?.textContent?.trim() === "2"); })()'), true, "Preact Stats Back restores 7 days with finished cards = 2")
    await assertNoErrors(chrome, "Preact 1440 dark stats", cdpErrors)

    // 820 light: Full Product tab switching (Signals -> Decisions -> Context) on both Expo and Preact
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 820, height: 1024, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] })

    await chrome.send("Page.navigate", { url: `${base}/product/signals` })
    await chrome.until('document.body && document.body.innerText.includes("Mobile users report slow initial load")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim().startsWith("Decisions"))')
    assert.equal(await chrome.until('location.pathname === "/product/decisions" && document.body.innerText.includes("Adopt Expo Router static export")'), true, "Expo 820 light switches Signals -> Decisions")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim().startsWith("Context"))')
    assert.equal(await chrome.until('location.pathname === "/product/context" && document.body.innerText.includes("OB1")'), true, "Expo 820 light switches Decisions -> Context")
    await assertNoErrors(chrome, "Expo 820 light product tabs", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/product/signals` })
    await chrome.until('document.body && document.body.innerText.includes("Mobile users report slow initial load")')
    await clickCenter(chrome, '[...document.querySelectorAll("a, button")].find((e) => e.innerText.trim().startsWith("Decisions"))')
    assert.equal(await chrome.until('document.body.innerText.includes("Adopt Expo Router static export")'), true, "Preact 820 light switches Signals -> Decisions")
    await clickCenter(chrome, '[...document.querySelectorAll("a, button")].find((e) => e.innerText.trim().startsWith("Context"))')
    assert.equal(await chrome.until('document.body.innerText.includes("OB1")'), true, "Preact 820 light switches Decisions -> Context")
    await assertNoErrors(chrome, "Preact 820 light product tabs", cdpErrors)

    // 390 dark/light: Settings theme toggle (both), Settings -> Agents, Activity log
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] })

    await chrome.send("Page.navigate", { url: `${base}/settings` })
    await chrome.until('document.body && document.body.innerText.includes("20-session cap")')
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Light")')
    assert.equal(await chrome.until('getComputedStyle(document.querySelector(\'[data-testid="app-shell"]\')).backgroundColor === "rgb(246, 247, 249)"'), true, "Expo 390 Light theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=button]")].find((e) => e.innerText.trim() === "Dark")')
    assert.equal(await chrome.until('getComputedStyle(document.querySelector(\'[data-testid="app-shell"]\')).backgroundColor === "rgb(13, 17, 23)"'), true, "Expo 390 Dark theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("[role=link]")].find((e) => e.innerText.trim() === "Agents")')
    assert.equal(await chrome.until('location.pathname === "/agents" && document.body.innerText.includes("planner")'), true, "Expo 390 Settings Agents link reaches /agents")
    await assertNoErrors(chrome, "Expo 390 settings/agents", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/activity` })
    await chrome.until('document.body && document.body.innerText.includes("View log ·")')
    await clickCenter(chrome, logButtonForCardExpr("T-1", "s-build-1"))
    assert.equal(await chrome.until('Boolean(document.querySelector(\'[data-testid="session-log"]\')) && document.querySelector(\'[data-testid="session-log"]\').innerText.includes("parity-build-1 npm test -- retry-helper")'), true, "Expo 390 session log renders s-build-1 transcript")
    await clickCenter(chrome, 'document.querySelector(\'[data-testid="session-log"] [aria-label="Close"]\')')
    await assertNoErrors(chrome, "Expo 390 activity log", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/settings` })
    await chrome.until('document.body && document.body.innerText.includes("Appearance")')
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Light")')
    assert.equal(await chrome.until('document.documentElement.dataset.theme === "light" && getComputedStyle(document.body).backgroundColor === "rgb(246, 247, 249)"'), true, "Preact 390 Light theme toggle updates surface")
    await clickCenter(chrome, '[...document.querySelectorAll("button")].find((e) => e.innerText.trim() === "Dark")')
    assert.equal(await chrome.until('document.documentElement.dataset.theme === "dark" && getComputedStyle(document.body).backgroundColor === "rgb(13, 17, 23)"'), true, "Preact 390 Dark theme toggle updates surface")
    await assertNoErrors(chrome, "Preact 390 settings", cdpErrors)

    // Needs me dual-frontend approval targeting specific seeded cards + SSE wire-event verification
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await chrome.send("Page.navigate", { url: `${base}/needs` })
    await chrome.until('document.body && document.body.innerText.includes("Dark mode contrast tokens") && document.body.innerText.includes("Offline queue backoff") && window.__liveEvents.length > 0')
    await chrome.read('window.__sameDoc = "expo-needs-doc"')
    const expoSnapBeforeApprove = Number(await chrome.read("window.__snapshotGets"))
    await clickCenter(chrome, approveButtonForCardExpr("Dark mode contrast tokens"))
    assert.equal(await chrome.until('document.body.innerText.includes("Pending")'), true, "Expo approve queues Pending inbox action for S-2")
    await waitForInboxFile(boardDir)
    assert.equal(await chrome.until(`window.__snapshotGets > ${expoSnapBeforeApprove} && window.__snapshotInflight === 0 && document.body.innerText.includes("Dark mode contrast tokens") && document.body.innerText.includes("Offline queue backoff")`), true, "Expo approval refresh settled with both cards still present")
    const expoBeforeLive = Number(await chrome.read("window.__liveEvents.length"))
    const expoSnapBeforeDrain = Number(await chrome.read("window.__snapshotGets"))
    await drainInbox(board, boardDir)
    assert.equal(await chrome.until(`document.body && !document.body.innerText.includes("Dark mode contrast tokens") && document.body.innerText.includes("Offline queue backoff") && window.__liveEvents.slice(${expoBeforeLive}).join("").match(/event:\\s*(changed|inbox|reset)/) && window.__snapshotGets > ${expoSnapBeforeDrain}`), true, "Expo Needs me drain triggers fresh /api/snapshot via SSE and clears S-2 while keeping S-3")
    assert.equal(await chrome.read("window.__sameDoc"), "expo-needs-doc", "Expo live refresh stayed in the same document without reload")
    await assertNoErrors(chrome, "Expo needs approve", cdpErrors)

    await chrome.send("Page.navigate", { url: `${base}/legacy/#/needs` })
    await chrome.until('document.body && document.body.innerText.includes("Offline queue backoff") && !document.body.innerText.includes("Dark mode contrast tokens") && window.__liveEvents.length > 0')
    await chrome.read('window.__sameDoc = "preact-needs-doc"')
    const preactSnapBeforeApprove = Number(await chrome.read("window.__snapshotGets"))
    await clickCenter(chrome, approveButtonForCardExpr("Offline queue backoff"))
    assert.equal(await chrome.until('document.body.innerText.includes("Pending") || document.body.innerText.includes("Approved")'), true, "Preact approve reaches Pending/Approved for S-3")
    await waitForInboxFile(boardDir)
    assert.equal(await chrome.until(`(() => {
      const btn = ${approveButtonForCardExpr("Offline queue backoff")};
      return Boolean(btn && btn.getAttribute("data-phase") === "left") && window.__snapshotGets > ${preactSnapBeforeApprove} && window.__snapshotInflight === 0 && document.body.innerText.includes("Offline queue backoff");
    })()`), true, "Preact action-triggered refresh settled with S-3 still present")
    const preactBeforeLive = Number(await chrome.read("window.__liveEvents.length"))
    const preactSnapBeforeDrain = Number(await chrome.read("window.__snapshotGets"))
    await drainInbox(board, boardDir)
    assert.equal(await chrome.until(`document.body && document.body.innerText.includes("Default timeout value?") && !document.body.innerText.includes("Offline queue backoff") && window.__liveEvents.slice(${preactBeforeLive}).join("").match(/event:\\s*(changed|inbox|reset)/) && window.__snapshotGets > ${preactSnapBeforeDrain}`), true, "Preact Needs me drain triggers fresh /api/snapshot via SSE and clears S-3")
    assert.equal(await chrome.read("window.__sameDoc"), "preact-needs-doc", "Preact live refresh stayed in the same document without reload")
    await assertNoErrors(chrome, "Preact needs approve", cdpErrors)
    } finally {
      await chrome.close()
    }
  } finally {
    await web.close()
  }
})
