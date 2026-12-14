import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import { renderActivity } from "../src/web/activity-screen.ts"
import { resolveBoardKind, renderApp, renderBoard, renderNav, renderNeeds } from "../src/web/render.ts"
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
  const general = renderNav("home", 0, 0, { domainScreens: [{ id: "home", title: "Home" }], domain: "general" })
  const visible = general.replace(/<details[\s\S]*<\/details>/, "")
  const desk = visible.replace(/<button[^>]*class="nav-phone"[^>]*>[\s\S]*?<\/button>/g, "")
  assert.deepEqual([...desk.matchAll(/data-screen="([^"]+)"/g)].map((match) => match[1]), ["home", "needs", "activity", "stats"])
  const phone = [...visible.matchAll(/<button\b([^>]*)>/g)].filter((match) => !match[1]!.includes("nav-desk")).map((match) => match[1]!.match(/data-screen="([^"]+)"/)?.[1])
  assert.deepEqual(phone, ["home", "needs", "activity"])
  assert.match(visible, /class="nav-phone"[^>]*data-screen="home"[^>]*>[\s\S]*?<span class="nav-ic"><svg class="icon"[^>]*><use href="#i-home"><\/use><\/svg><\/span><span class="nav-label">/)
  assert.equal(phone.length + 1 <= 5, true)
  const sheet = general.match(/<details[\s\S]*<\/details>/)?.[0] ?? ""
  assert.doesNotMatch(sheet, /data-screen="home"/)
  const homeCss = readFileSync(new URL("../src/web/css/home.css", import.meta.url), "utf8")
  assert.match(homeCss, /@media \(max-width: 600px\) \{[\s\S]*\.chat-stream \{[^}]*display:\s*block[^}]*overflow:\s*visible/)
  const homeUi = readFileSync(new URL("../src/web/ui/home.ts", import.meta.url), "utf8")
  assert.match(homeUi, /h\("span", null, kindLabel\(String\(item\.kind\)\)\)/)
  assert.match(homeUi, /h\("span", null, domainLabel\(String\(item\.domain \?\? ""\)\)\)/)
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
  assert.match(css, /--stick:\s*\d+px/)
  assert.match(css, /\.screen\s*>\s*section\s*>\s*h2\s*\{[^}]*top:\s*var\(--stick\)/)
  assert.match(css, /\.col\s*>\s*summary\s*\{[\s\S]*?top:\s*var\(--stick\)/)
  assert.doesNotMatch(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*300px/)
  assert.doesNotMatch(css, /#rail\b/)
  assert.match(css, /@media\s*\(min-width:\s*1100px\)\s*\{[\s\S]*\.col\s*>\s*summary\s*\{[^}]*top:\s*0/)
})

test("narrow desktop header keeps actions on the first row and keeps nav on one row", () => {
  assert.match(css, /@media\s*\(min-width:\s*721px\)\s*and\s*\(max-width:\s*1099px\)\s*\{[\s\S]*#nav-host\s*\{[^}]*order:\s*1[^}]*flex:\s*1\s+1\s+100%/)
  assert.match(css, /@media\s*\(min-width:\s*721px\)\s*and\s*\(max-width:\s*1099px\)\s*\{[\s\S]*#nav-host\s+nav\s*\{[^}]*flex-wrap:\s*nowrap/)
  assert.doesNotMatch(css, /@media\s*\(min-width:\s*721px\)\s*and\s*\(max-width:\s*1099px\)\s*\{[\s\S]*#nav-host\s*\{[^}]*overflow-x:\s*auto/)
})

test("domain switcher and chips keep labels on one line; list meta stays in the row body", () => {
  assert.match(css, /\.domain-switch-label/)
  assert.match(css, /\.domain-switch\s*>\s*summary\s*\{[^}]*border-radius:\s*var\(--r-pill\)/)
  assert.match(css, /\.domain-chip\s*\{[^}]*white-space:\s*nowrap/)
  assert.doesNotMatch(css, /\.domain-chip\s*\{[^}]*max-width:\s*7rem/)
  assert.match(css, /\.record-list\s+\.record-body/)
  assert.match(css, /\.timeline-body\s+\.record-body/)
  assert.match(css, /\.record-list\s+\.meta\s*\{[^}]*margin:\s*0/)
  assert.match(css, /\.identity\s*\{[^}]*flex-wrap:\s*nowrap/)
})

test("auth screen clears hoisted nav and context chrome", () => {
  assert.match(client, /function renderAuthScreen\([\s\S]*?hoistChrome\(\)/)
  assert.match(client, /function hoistChrome\([\s\S]*?navHost\?\.replaceChildren\(\.\.\.\(nav \? \[nav\] : \[\]\)\)/)
  assert.match(client, /function hoistChrome\([\s\S]*?contextHost\.replaceChildren\(\.\.\.\(filters \? \[filters\] : \[\]\)\)[\s\S]*?contextHost\.hidden = !filters/)
})
