import assert from "node:assert/strict"
import http from "node:http"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { actionFrom } from "../src/web/server.ts"
import { pageAssets } from "../src/web/generated.ts"
import { renderApp, renderNeeds, renderRail, renderToast, SCREENS } from "../src/web/render.ts"
import { duration, nextThemeMode, SCHEME_KEY, schemeChoice, themeMode } from "../src/web/text.ts"
import { tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
const css = pageAssets["/app.css"]!.body
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const shell = pageAssets["/"]!.body

const need = { id: "T-4", title: "Decide the empty copy", kind: "task", ageSeconds: 240, summary: "Para one.\n\nPara two.", evidence: { check: "npm test" }, commands: ["openboard approve T-4", "openboard reject T-4 --note \"…\""], requeueable: true, seen: { phase: "awaiting_approval", step: "approve", pendingHash: "a".repeat(64) } }
const agents = { roles: [{ role: "builder", state: { kind: "running", detail: "T-1" }, model: "m" }, { role: "<img src=x>", state: { kind: "off", detail: "" }, model: "m" }] }
const stats = {
  window: { since: "2026-12-10T10:00:00.000Z", until: "2026-12-10T12:00:00.000Z" },
  tasksPerHour: 2.5,
  parallelism: { builder: { max: 2, average: 1.25 } },
  held: 1,
  requeued: 3,
  tasks: [{ id: "T-1", waitMs: 30_000, buildMs: 125_000, reviewWaitMs: 5_000, reviewMs: 60_000, totalMs: 7_500_000, humanMs: "n/a (no approval)" }],
  roles: { builder: { sessions: 4, occupied: 0.75, idle: 1, limit: 2, failures: { tests_failed: 1 } }, "<b>x</b>": { sessions: 0, occupied: "n/a (no runner_stopped)", idle: 0, limit: 1, failures: {} } },
}

test("the web file action accepts only owner-filable kinds", () => {
  assert.deepEqual(actionFrom({ action: "file", kind: "spec_row", title: "One" }), { action: "file", args: { kind: "spec_row", title: "One" } })
  assert.deepEqual(actionFrom({ action: "file", kind: "task", title: "One" }), { action: "file", args: { kind: "task", title: "One" } })
  for (const kind of ["risk", "release", "nope", "Task", "spec_row "]) assert.ok("error" in actionFrom({ action: "file", kind, title: "One" }), kind)
})

test("the scheme comes from the saved choice, then the system preference, and defaults to dark", () => {
  assert.equal(SCHEME_KEY, "openboard-scheme")
  assert.equal(themeMode(null), "system")
  assert.equal(themeMode("system"), "system")
  assert.equal(themeMode("light"), "light")
  assert.equal(themeMode("dark"), "dark")
  assert.equal(themeMode("sepia"), "system")
  assert.equal(schemeChoice("light", false), "light")
  assert.equal(schemeChoice("dark", true), "dark")
  assert.equal(schemeChoice(null, false), "dark")
  assert.equal(schemeChoice(null, true), "light")
  assert.equal(schemeChoice("system", false), "dark")
  assert.equal(schemeChoice("system", true), "light")
  assert.equal(schemeChoice("sepia", false), "dark")
  assert.equal(nextThemeMode(null), "light")
  assert.equal(nextThemeMode("system"), "light")
  assert.equal(nextThemeMode("system", true), "dark")
  assert.equal(nextThemeMode("light"), "dark")
  assert.equal(nextThemeMode("dark"), "system")
})

test("the scheme is set by a blocking head script before the stylesheet, and the header carries a toggle", () => {
  const head = shell.slice(0, shell.indexOf("</head>"))
  const script = head.indexOf(`<script src="/theme.js"></script>`)
  assert.ok(script > 0 && script < head.indexOf(`rel="stylesheet"`), "theme.js must load first, blocking")
  assert.match(pageAssets["/theme.js"]!.type, /^text\/javascript/)
  assert.match(pageAssets["/theme.js"]!.body, /openboard-scheme/)
  assert.match(pageAssets["/theme.js"]!.body, /dataset\.theme/)
  assert.match(shell, /<header[\s\S]*<button type="button" data-theme-toggle aria-label="[^"]+"[\s\S]*<\/header>/)
  assert.match(client, /localStorage/)
  const tokens = readFileSync(new URL("../src/web/css/tokens.css", import.meta.url), "utf8")
  assert.match(tokens, /html\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/)
  assert.match(tokens, /html\[data-theme="light"\]\s*\{[^}]*color-scheme:\s*light/)
  assert.match(pageAssets["/theme.js"]!.body, /prefers-color-scheme:\s*light/)
  assert.match(pageAssets["/theme.js"]!.body, /addEventListener\("change"/)
})

test("action feedback lives outside the re-rendered app and survives the status tick", () => {
  const toast = shell.indexOf(`<div id="toast" role="status" aria-live="polite"`)
  assert.ok(toast > 0)
  const app = shell.slice(shell.indexOf(`<div id="app">`), shell.indexOf("</main>"))
  assert.equal(app.includes(`id="toast"`), false)
  const queued = renderToast("approve", "T-4", "queued")
  const refused = renderToast("reject", "T-4", "<img src=x>")
  assert.match(queued, /Approve/)
  assert.match(queued, /T-4/)
  assert.match(renderToast("file", "", "queued"), /Filed: queued\./)
  assert.match(renderToast("runner_stop", "", "queued"), /Stop runner queued\./)
  assert.match(renderToast("start", "", "queued", "builder"), /Start builder queued\./)
  assert.doesNotMatch(renderToast("file", "", "queued"), /queued for/)
  assert.notEqual(queued, refused)
  assert.match(refused, /&lt;img src=x&gt;/)
  assert.match(refused, /<button type="button" data-toast-close/)
  assert.match(client, /renderToast/)
})

test("needs cards expand, keep paragraphs and one Copy row per command, and keep note drafts addressable", () => {
  const html = renderNeeds({ items: [need] }, true)
  assert.match(html, /class="card[^"]*is-open/)
  assert.match(html, /data-need-toggle[^>]*aria-expanded="true"|aria-expanded="true"[^>]*data-need-toggle/)
  assert.match(html, /class="card-body"/)
  assert.match(html, /class="question[^"]*"|class="question /)
  assert.match(html, /Para one\./)
  assert.match(html, /Para two\./)
  assert.match(html, /\n\n/)
  assert.match(html, /Show more/)
  assert.match(html, /<textarea[^>]*data-draft="note:T-4"/)
  for (const act of ["approve", "reject", "requeue"]) assert.match(html, new RegExp(`data-act="${act}"`))
  assert.match(html, /name="decide-action-T-4"/)
  const commands = html.indexOf(`<details class="reply-commands"`)
  assert.ok(commands > html.indexOf("<form data-decide"), "the action form comes first")
  const folded = html.slice(commands, html.indexOf("</details>", commands))
  assert.doesNotMatch(folded, /^<details[^>]*\sopen/)
  assert.match(folded, /<summary>Or from a terminal<\/summary>/)
  assert.equal(folded.match(/data-copy=/g)?.length, 2)
  assert.equal(html.match(/data-copy=/g)?.length, 2)
  const readOnly = renderNeeds({ items: [need] })
  assert.doesNotMatch(readOnly, /data-act|data-draft|reply-commands/)
  assert.equal(readOnly.match(/data-copy=/g)?.length, 2)
  assert.match(client, /data-need-toggle/)
  assert.match(client, /aria-expanded/)
})

test("needs type filter chips sit above cards and filter by Approval, Question, Blocked", () => {
  const approval = { ...need, id: "T-1" }
  const blocked = { id: "T-2", title: "Held", kind: "task", ageSeconds: 60, summary: "s", requeueable: true, commands: [] }
  const question = { id: "T-3", title: "Ask", kind: "task", ageSeconds: 30, summary: "s", commands: [] }
  const all = renderNeeds({ items: [approval, blocked, question] })
  assert.match(all, /role="group"[^>]*aria-label="Filters"|aria-label="Filters"/)
  assert.match(all, /data-needs-filter="all"[^>]*aria-pressed="true"/)
  assert.match(all, /data-needs-filter="approval"/)
  assert.match(all, /data-needs-filter="question"/)
  assert.match(all, /data-needs-filter="blocked"/)
  assert.match(all, /Approval/)
  assert.match(all, /Question/)
  assert.match(all, /Blocked/)
  assert.match(all, /T-1/)
  assert.match(all, /T-2/)
  assert.match(all, /T-3/)
  const onlyApproval = renderNeeds({ items: [approval, blocked, question] }, false, null, 0, {}, new Set(), "approval")
  assert.match(onlyApproval, /data-needs-filter="approval"[^>]*aria-pressed="true"/)
  assert.match(onlyApproval, /T-1/)
  assert.doesNotMatch(onlyApproval, /T-2|T-3/)
  assert.match(client, /data-needs-filter/)
  assert.match(client, /needsFilter/)
})

test("the rail shows runner state everywhere and controls only in write mode", () => {
  const view = renderRail(agents, false)
  assert.match(view, /<details class="rail"/)
  assert.match(view, /builder/)
  assert.match(view, /&lt;img src=x&gt;/)
  assert.doesNotMatch(view, /<img|data-act|<form|rail-file/)
  const live = renderRail(agents, true)
  for (const act of ["runner_stop", "start", "runner_resume"]) assert.match(live, new RegExp(`data-act="${act}"`))
  assert.match(live, /data-role="builder"/)
  assert.doesNotMatch(live, /rail-file|data-file/)
  assert.doesNotMatch(renderApp({ views: { needs: { items: [need] }, agents } }, "needs", 0, true), /data-file|rail-file/)
})

test("stats is a screen with throughput, parallelism, occupancy and task durations", () => {
  assert.ok(SCREENS.includes("stats" as never))
  assert.equal(SCREENS.indexOf("stats" as never), SCREENS.length - 1)
  const html = renderApp({ views: { stats } }, "stats")
  assert.match(html, /<h1>Stats<\/h1>/)
  assert.match(html, /2\.5/)
  assert.match(html, /<progress[^>]*value="0\.75"/)
  assert.match(html, /1\.25/)
  assert.match(html, /2 h 5 min/)
  assert.match(html, /n\/a \(no runner_stopped\)/)
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/)
  assert.doesNotMatch(html, /<b>x/)
  assert.match(renderApp({ views: { stats: { ...stats, tasks: [], roles: "n/a (empty window)", parallelism: "n/a (empty window)", tasksPerHour: "n/a (empty window)" } } }, "stats"), /n\/a \(empty window\)/)
  assert.equal(duration(45_000), "45 s")
  assert.equal(duration(125_000), "2 min")
  assert.equal(duration(7_500_000), "2 h 5 min")
  assert.equal(duration("n/a (x)"), "n/a (x)")
})

test("the nav keeps four screens plus More on the phone bar; Stats is desktop-main and mobile-More", () => {
  const html = renderApp({ views: { needs: { items: [need] } } }, "stats")
  const nav = html.slice(html.indexOf("<nav"), html.indexOf("</nav>") + 6)
  assert.deepEqual([...nav.matchAll(/data-screen="([^"]+)"/g)].map((m) => m[1]), ["needs", "board", "agents", "activity", "stats", "stats", "failures", "roadmap", "release"])
  assert.match(nav, /class="nav-desk"[^>]*data-screen="stats" aria-current="page"/)
  assert.match(nav, /class="nav-phone"[^>]*data-screen="stats" aria-current="page"/)
  assert.equal(nav.slice(0, nav.indexOf("<details")).match(/<button/g)?.length, 5)
  assert.match(pageAssets["/app.css"]!.body, /nav > \.nav-desk\s*\{\s*display:\s*none/)
})

test("the server serves the stats view", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const get = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      http.get({ hostname: "127.0.0.1", port: web.port, path, headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` } }, (res) => {
        let body = ""
        res.setEncoding("utf8")
        res.on("data", (chunk) => { body += chunk })
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
      }).on("error", reject)
    })
    const snap = JSON.parse((await get("/api/snapshot")).body) as { views: Record<string, Record<string, unknown>> }
    assert.ok("tasksPerHour" in snap.views.stats!)
    const one = await get("/api/view/stats")
    assert.equal(one.status, 200)
    assert.ok("roles" in JSON.parse(one.body))
  } finally { await web.close() }
})
