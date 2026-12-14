import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { globalHome, homeHref } from "../src/web/domains.ts"
import { renderActivity } from "../src/web/activity-screen.ts"
import { resolveBoardKind, renderApp, renderBoard, renderNav, renderNeeds, renderShellStatus, renderStatusPill } from "../src/web/render.ts"
import { renderStats } from "../src/web/stats-html.ts"

const css = pageAssets["/app.css"]!.body
const shell = pageAssets["/"]!.body
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const build = readFileSync(new URL("../scripts/build.mjs", import.meta.url), "utf8")

test("shell chrome hosts sticky header nav and a context bar slot", () => {
  assert.match(build, /class="chrome"/)
  assert.match(shell, /class="chrome"/)
  assert.match(shell, /id="nav-host"/)
  assert.match(shell, /id="context"/)
  assert.match(css, /\.chrome\s*\{[^}]*position:\s*sticky/)
  assert.match(css, /\.context\s*\{[^}]*overflow-x:\s*auto/)
  assert.match(client, /nav-host/)
  assert.match(client, /contextHost|#context/)
})

test("renderApp moves filters into context and hides the screen title", () => {
  const board = renderApp({
    views: {
      board: {
        kind: "task",
        counts: { task: 1, spec_row: 0 },
        columns: [{ id: "queued", cards: [{ id: "T-1", title: "One" }] }],
      },
    },
  }, "board")
  assert.match(board, /<div class="context"><div class="filters"/)
  assert.match(board, /<h1 class="sr">Board<\/h1>/)
  assert.doesNotMatch(board, /screen-head/)
  const boardOnly = board.slice(board.indexOf('<div class="board"'))
  assert.doesNotMatch(boardOnly, /class="filters"|data-density-toggle/)
  for (const asset of [board, css, pageAssets["/app.js"]!.body]) assert.doesNotMatch(asset, /data-density|ob-d|\bCompact\b/)

  const activity = renderApp({
    views: { activity: { events: [{ ts: "2026-12-10T00:00:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: "x" }] } },
  }, "activity")
  assert.match(activity, /<div class="context"><div class="filters"/)
  assert.doesNotMatch(activity, /data-activity-system/)
  assert.match(activity, /<h1 class="sr">Activity<\/h1>/)

  const needs = renderApp({
    views: { needs: { items: [{ id: "T-1", title: "Wait", reply: "openboard status", summary: "s" }] } },
  }, "needs")
  assert.match(needs, /data-needs-filter="all"/)
  assert.match(needs, /<h1 class="sr">Needs me/)

  const home = renderApp({}, "home", 0, false, null, {}, new Set(), "all", "7d", "all", 0, {
    domainScreen: { id: "home", title: "Home", layout: "home", builtin: "home" },
  })
  assert.doesNotMatch(home, /class="context"|class="filters"/)
  const homeCss = readFileSync(new URL("../src/web/css/home.css", import.meta.url), "utf8")
  assert.match(homeCss, /@media \(max-width: 600px\) \{[\s\S]*\.chat-stream \{[^}]*display:\s*block[^}]*overflow:\s*visible/)
  const homeUi = readFileSync(new URL("../src/web/ui/home.ts", import.meta.url), "utf8")
  assert.match(homeUi, /map\(renderHomeNeed\)/)
  assert.doesNotMatch(homeUi, /button\(String\(item\.title\)/)
})

test("standalone screen renders still expose filters for unit tests", () => {
  assert.match(renderBoard({ kind: "task", counts: { task: 1 }, columns: [{ id: "queued", cards: [{ id: "T-1", title: "One" }] }] }), /class="filters"/)
  assert.match(renderNeeds({ items: [{ id: "T-1", title: "Wait", reply: "openboard status" }] }), /data-needs-filter/)
  assert.match(renderActivity({ events: [] }), /placeholder="Filter by role or card"/)
  assert.match(renderApp({ views: { stats: { html: renderStats({ tasksPerHour: 1, parallelism: {}, roles: {}, tasks: [], held: 0, requeued: 0 }) } } }, "stats"), /data-since/)
})

test("board kind falls back to All when the implicit filter is empty", () => {
  assert.equal(resolveBoardKind("task", { task: 0, spec_row: 1 }, false), "all")
  assert.equal(resolveBoardKind("task", { task: 0, spec_row: 1 }, true), "task")
  assert.equal(resolveBoardKind("task", { task: 2, spec_row: 1 }, false), "task")
  assert.equal(resolveBoardKind("task", { task: 0 }, false), "task")
  assert.equal(resolveBoardKind("all", { task: 0, spec_row: 1 }, false), "all")
  assert.match(client, /resolveBoardKind/)
  assert.match(client, /kindExplicit/)
})

test("old stacked screen-head styles are gone", () => {
  assert.doesNotMatch(css, /\.screen-head\s*\{/)
  assert.doesNotMatch(css, /\.screen-head h1/)
})

test("in-page sticky elements clear the sticky chrome", () => {
  assert.match(css, /--stick:\s*var\(--top-h\)/)
  assert.match(css, /\.screen\s*>\s*section\s*>\s*h2\s*\{[^}]*top:\s*var\(--stick\)/)
  assert.match(css, /\.col\s*>\s*summary\s*\{[\s\S]*?top:\s*var\(--stick\)/)
  assert.doesNotMatch(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*300px/)
  assert.match(css, /@media\s*\(min-width:\s*1100px\)\s*\{[\s\S]*\.col\s*>\s*summary\s*\{[^}]*top:\s*0/)
})

test("the shell separates domain tabs from the five primary rail actions", () => {
  const nav = renderNav("list", { domainScreens: [{ id: "list", title: "List" }], domain: "product" })
  assert.match(nav, /data-domain-screen="product:list" aria-current="page">List/)
  assert.doesNotMatch(nav, /data-screen="needs"/)
  assert.doesNotMatch(nav, />Activity<|>Stats<|>Agents</)
  assert.match(nav, /class="utility-links"[\s\S]*data-screen="activity"[^>]*aria-label="Activity"[^>]*title="Activity"[\s\S]*data-screen="stats"[^>]*aria-label="Stats"[^>]*title="Stats"/)
  const activity = renderNav("activity", { domainScreens: [{ id: "list", title: "List" }] })
  assert.match(activity, /data-screen="activity"[^>]*aria-current="page"/)
  assert.doesNotMatch(activity, /data-screen="stats"[^>]*aria-current/)
  assert.doesNotMatch(shell, /id="rail"|--rail-w|margin-left:\s*var\(--rail/)
  assert.doesNotMatch(css, /#rail\b|--rail-w|margin-left:\s*var\(--rail/)
  assert.match(shell, /class="brand-home"[^>]*aria-label="Home"[^>]*title="Home"/)
  assert.match(shell, /id="compose-slot"[\s\S]*id="status"[\s\S]*id="utility"[\s\S]*class="utility-links"[\s\S]*data-agents-open[^>]*aria-label="Agents"[^>]*title="Agents"[\s\S]*data-theme-toggle[\s\S]*id="search-open"/)
  assert.match(shell, /<header class="top">[\s\S]*data-theme-toggle/)
  assert.doesNotMatch(shell, /class="name">OpenBoard/)
  assert.match(css, /\.top\s*\{[^}]*flex-wrap:\s*nowrap/)
  assert.match(css, /#nav-host nav\s*\{\s*flex-wrap:\s*nowrap;?\s*\}/)
  assert.match(css, /#nav-host nav\s*>\s*\*\s*\{[^}]*flex:\s*none/)
  assert.match(css, /#project\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.utility\s+:is\(button,\s*a\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/)
  assert.match(css, /@media\s*\(width\s*<\s*600px\)/)
  assert.match(css, /@media\s*\(width\s*<\s*480px\)\s*\{[^}]*--bottom-h:\s*56px/)
  assert.match(css, /@media\s*\(width\s*<\s*480px\)\s*\{(?:(?!@media)[\s\S])*?\.utility\s*\{[^}]*position:\s*fixed/)
  assert.match(client, /utility-links/)
  assert.match(client, /agentsOpener\.setAttribute\("aria-current", "page"\)/)
})

test("the right-hand group starts with New, then Needs me, the status pill, and utility", () => {
  const right = /id="nav-host"[\s\S]*?id="compose-slot"><\/span><span id="needs-slot"[\s\S]*?id="status"[\s\S]*?id="utility"[\s\S]*?class="utility-links"[\s\S]*?data-agents-open[\s\S]*?data-theme-toggle[\s\S]*?id="search-open"/
  const unreleased = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8").split(/^## /m)[1]!
  assert.match(unreleased, /^- The top bar .*New.*Needs me.*status pill.*Activity, Stats and Agents/m)
  assert.match(build, right)
  assert.match(shell, right)
  const header = shell.slice(shell.indexOf('<header class="top">'), shell.indexOf("</header>"))
  const utility = header.slice(header.indexOf('id="utility"'), header.indexOf('data-theme-toggle'))
  assert.doesNotMatch(utility, /id="compose-slot"|id="needs-slot"|id="status"/)
  assert.match(css, /@media\s*\(width\s*<\s*480px\)\s*\{(?:(?!@media)[\s\S])*?\.utility\s*\{[^}]*position:\s*fixed/)
  assert.doesNotMatch(css, /#compose-slot\s*\{[^}]*position:\s*fixed/)
})

test("the Home link uses the global domain and its configured Home screen", () => {
  const local = { name: "product", title: "Product", badge: 0 }
  const global = { name: "general", title: "General", scope: "global" as const, badge: 0,
    screens: [{ id: "overview", title: "Home", layout: "home" as const, builtin: "home" }] }
  assert.equal(globalHome([local]), undefined)
  assert.equal(homeHref(globalHome([local, global])!), "#domain=general&dscreen=overview")
})

test("configured tabs contain only the domain's screens", () => {
  const nav = renderNav("needs", { domainScreens: [{ id: "roadmap", title: "Roadmap" }] })
  assert.doesNotMatch(nav, /class="more"|data-screen="release"|data-screen="needs"/)
  assert.match(nav, /data-screen="roadmap"/)
})

test("the status host is one pill and its menu lists connection, rejected items and drift", () => {
  const refused = [
    { id: "T-1", reason: "stale", target: "T-1" },
    { id: "T-2", reason: "locked", target: "T-2" },
  ]
  const drift = { installed: "0.8.5", current: "0.8.6" }
  const cases = [
    renderShellStatus({ state: "live", when: "1 s ago" }),
    renderShellStatus({ state: "live", when: "1 s ago", refused, write: true }),
    renderShellStatus({ state: "live", when: "1 s ago", drift }),
  ]
  for (const html of cases) assert.equal(html.match(/class="status-pill/g)?.length, 1)
  const rejected = cases[1]!
  assert.match(rejected, /is-missing/)
  assert.match(rejected, /aria-label="2 rejected"/)
  assert.match(rejected, /Live · updated 1 s ago/)
  assert.match(rejected, /<strong>T-1<\/strong><span>stale<\/span>[\s\S]*data-status-requeue="T-1"/)
  assert.match(rejected, /<strong>T-2<\/strong><span>locked<\/span>[\s\S]*data-status-requeue="T-2"/)
  assert.match(rejected, /openboard inbox --clear-rejected/)
  const drifted = cases[2]!
  assert.match(drifted, /is-stopped/)
  assert.match(drifted, /aria-label="Plugin drift"/)
  assert.match(drifted, /Live · updated 1 s ago/)
  assert.match(drifted, /Installed 0\.8\.5, CLI 0\.8\.6\./)
  assert.match(drifted, /openboard doctor --fix/)
  const offline = renderShellStatus({ state: "reconnecting", refused, write: true, drift })
  assert.equal(offline.match(/class="status-pill/g)?.length, 1)
  assert.match(offline, /is-reconnecting/)
  assert.match(offline, /aria-label="Offline"/)
  assert.match(offline, /data-status-requeue="T-2"/)
  assert.match(offline, /openboard inbox --clear-rejected/)
  assert.match(offline, /openboard doctor --fix/)
})

test("rejected status lists escaped ids and reasons with a requeue action when writable", () => {
  const opts = { severity: "rejected", label: "1 rejected", rejected: [{ id: "T-1", reason: "<stale>", target: "T-1" }] }
  assert.match(renderStatusPill({ ...opts, write: true }), /T-1[\s\S]*&lt;stale&gt;[\s\S]*data-status-requeue="T-1"/)
  assert.doesNotMatch(renderStatusPill(opts), /data-status-requeue/)
})

test("domain switcher and chips keep labels on one line; list meta stays on the status line", () => {
  assert.match(css, /\.domain-switch-label/)
  assert.match(css, /\.domain-switch\s*>\s*summary\s*\{[^}]*border-radius:\s*var\(--r-pill\)/)
  assert.match(css, /\.domain-chip\s*\{[^}]*white-space:\s*nowrap/)
  assert.doesNotMatch(css, /\.domain-chip\s*\{[^}]*max-width:\s*7rem/)
  assert.match(css, /\.record-status \.meta/)
  assert.match(css, /\.timeline-body\s+\.record-body/)
  assert.match(css, /\.identity\s*\{[^}]*flex-wrap:\s*nowrap/)
})

test("auth screen clears hoisted nav and context chrome", () => {
  assert.match(client, /function renderAuthScreen\([\s\S]*?hoistChrome\(\)/)
  assert.match(client, /function hoistNav\([\s\S]*?navHost\?\.replaceChildren\(\.\.\.\(nav \? \[nav\] : \[\]\)\)/)
  assert.match(client, /function hoistChrome\([\s\S]*?contextHost\.replaceChildren\(\.\.\.\(filters \? \[filters\] : \[\]\)\)[\s\S]*?contextHost\.hidden = !filters/)
})

test("phone navigation keeps Home in the bottom bar and Needs me in the header", () => {
  const nav = renderNav("needs")
  assert.match(nav, /class="utility-links"[^>]*>.*data-screen="home".*data-screen="activity".*data-screen="stats"/)
  assert.match(shell, /id="needs-slot"[^>]*><button/)
  assert.match(css, /width\s*<\s*480px[\s\S]*\.utility\s*\{[^}]*repeat\(4,/)
})
