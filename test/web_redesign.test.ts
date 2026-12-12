import assert from "node:assert/strict"
import http from "node:http"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { actionFrom } from "../src/web/server.ts"
import { pageAssets } from "../src/web/generated.ts"
import { activityEventKey, activityMatchesFilter, countNewActivity, isProblemActivity, mergeRefusedIntoActivity, needTypeOf, renderActivity, renderAgents, renderApp, renderBanner, renderNeeds, renderRail, renderStatusPill, renderToast, SCREENS } from "../src/web/render.ts"
import { densityCompact, duration, emptyNeeds, loadOlderLabel, newEventsLabel, nextThemeMode, railJumpLabel, recentActivityTitle, SCHEME_KEY, schemeChoice, statusOffline, statusStopped, themeMode, tokenFromPastedUrl, writerAliveLabel, writerStoppedLabel, writerTitle } from "../src/web/text.ts"
import { tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")
const css = pageAssets["/app.css"]!.body
const shellCss = readFileSync(new URL("../src/web/css/shell.css", import.meta.url), "utf8")
const screensCss = readFileSync(new URL("../src/web/css/screens.css", import.meta.url), "utf8")
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const shell = pageAssets["/"]!.body

const need = { id: "T-4", title: "Decide the empty copy", kind: "task", ageSeconds: 240, summary: "Para one.\n\nPara two.", evidence: { check: "npm test" }, commands: ["openboard approve T-4", "openboard reject T-4 --note \"…\""], gate: true, requeueable: false, seen: { phase: "awaiting_approval", step: "approve", pendingHash: "a".repeat(64) } }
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
  assert.deepEqual(actionFrom({ action: "file", kind: "spec_row", title: "From\nthe web" }), { error: "invalid" })
  assert.deepEqual(actionFrom({ action: "file", kind: "task", title: "tab\there" }), { error: "invalid" })
  assert.deepEqual(actionFrom({ action: "file", kind: "spec_row", title: "Ok", body: "a\nb" }), { action: "file", args: { kind: "spec_row", title: "Ok", body: "a\nb" } })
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
  for (const act of ["approve", "reject"]) assert.match(html, new RegExp(`data-act="${act}"`))
  assert.doesNotMatch(html, /data-act="requeue"/)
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
  const approval = { ...need, id: "T-1", gate: true, requeueable: false }
  const blocked = { id: "T-2", title: "Held", kind: "task", ageSeconds: 60, summary: "s", requeueable: true, commands: [] }
  const question = { ...need, id: "T-3", title: "Ask", gate: false, requeueable: true }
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
  assert.match(all, /Approval <span class="n">1<\/span>/)
  assert.match(all, /Question <span class="n">1<\/span>/)
  assert.match(all, /Blocked <span class="n">1<\/span>/)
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

test("offline status pill uses danger styling", () => {
  assert.match(shellCss, /\.banner\.is-reconnecting\s*\{[^}]*background:\s*var\(--danger-soft\)/)
  assert.match(shellCss, /\.banner\.is-reconnecting\s*\{[^}]*color:\s*var\(--danger\)/)
  assert.doesNotMatch(shellCss, /\.banner\.is-reconnecting\s*\{[^}]*--warn/)
})

test("active nav uses surface-2 ink weight 600; inactive uses ink-2", () => {
  assert.match(shellCss, /nav button,\s*nav summary\s*\{[^}]*color:\s*var\(--ink-2\)/)
  const active = shellCss.match(/nav button\[aria-current="page"\],\s*nav summary\[aria-current="page"\]\s*\{([^}]+)\}/)?.[1] ?? ""
  assert.match(active, /background:\s*var\(--surface-2\)/)
  assert.match(active, /color:\s*var\(--ink\)/)
  assert.match(active, /font-weight:\s*600/)
  assert.doesNotMatch(active, /inset 0 -2px 0 var\(--accent\)/)
})

test("below 1100px the runner rail is an Agents screen section only", () => {
  assert.match(shellCss, /#rail\s*\{[^}]*display:\s*none/)
  assert.match(shellCss, /body\[data-screen="agents"\]\s+#rail\s*\{[^}]*display:\s*block/)
  assert.match(shellCss, /@media\s*\(min-width:\s*1100px\)\s*\{[\s\S]*#rail\s*\{[^}]*display:\s*block/)
  assert.match(client, /dataset\.screen\s*=\s*screen|document\.body\.dataset\.screen/)
})

test("at 1100px board columns scroll independently with sticky headers", () => {
  assert.match(screensCss, /@media\s*\(min-width:\s*1100px\)\s*\{[\s\S]*\.col\s*\{[^}]*overflow-y:\s*auto/)
  assert.match(screensCss, /@media\s*\(min-width:\s*1100px\)\s*\{[\s\S]*\.col\s*\{[^}]*max-height:/)
  assert.match(screensCss, /\.col\s*>\s*summary\s*\{[\s\S]*position:\s*sticky/)
})

test("Stop Resume and role start live only in the rail; Agents cards show a shortcut", () => {
  const agentsWrite = renderAgents(agents, 0, true)
  assert.doesNotMatch(agentsWrite, /data-act="(?:runner_stop|start|runner_resume)"/)
  assert.match(agentsWrite, /data-rail-jump/)
  assert.match(agentsWrite, new RegExp(railJumpLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.doesNotMatch(renderApp({ views: { agents } }, "agents", 0, true), /data-act="(?:runner_stop|start|runner_resume)"/)
  const rail = renderRail(agents, true)
  for (const act of ["runner_stop", "start", "runner_resume"]) assert.match(rail, new RegExp(`data-act="${act}"`))
  assert.match(client, /data-rail-jump/)
})

test("unused banner mark CSS is gone and density copy lives in text", () => {
  assert.doesNotMatch(shellCss, /\.banner\s+\.mark|\.mark\.live/)
  assert.match(densityCompact, /\S/)
  assert.match(readFileSync(new URL("../src/web/render.ts", import.meta.url), "utf8"), /densityCompact/)
})

test("stats is a screen with throughput, parallelism, occupancy and task durations", () => {
  assert.ok(SCREENS.includes("stats" as never))
  assert.equal(SCREENS.indexOf("stats" as never), SCREENS.length - 1)
  const html = renderApp({ views: { stats } }, "stats")
  assert.match(html, /<h1 class="sr">Stats<\/h1>/)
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
  assert.match(pageAssets["/app.css"]!.body, /nav\s*>\s*\.nav-desk\s*\{\s*display:\s*none/)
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

test("the runner rail includes writer state and recent activity blocks", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z")
  const rail = renderRail(agents, false, {
    writer: { alive: true, since: "2026-12-11T11:58:00.000Z" },
    recent: [
      { ts: "2026-12-11T11:59:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: "ok" },
      { ts: "2026-12-11T11:50:00.000Z", actor: "owner", verb: "approved", record: "T-2", detail: "ship" },
    ],
    now,
  })
  assert.match(rail, /rail-writer/)
  assert.match(rail, new RegExp(writerTitle))
  assert.match(rail, new RegExp(writerAliveLabel))
  assert.match(rail, /rail-activity/)
  assert.match(rail, new RegExp(recentActivityTitle))
  assert.match(rail, /T-1/)
  assert.match(rail, /filed/)
  const stopped = renderRail(agents, false, { writer: { alive: false }, now })
  assert.match(stopped, new RegExp(writerStoppedLabel))
  assert.match(client, /rail-writer|renderRail\([^)]*writer/)
})

test("activity shows N new events pill and Load older after the 200-row cap", () => {
  assert.equal(newEventsLabel(1), "1 new event")
  assert.equal(newEventsLabel(3), "3 new events")
  assert.match(loadOlderLabel, /Load older/)
  const events = Array.from({ length: 3 }, (_, i) => ({
    ts: `2026-12-11T12:0${i}:00.000Z`,
    actor: "builder",
    verb: "filed",
    record: `T-${i}`,
    detail: `d${i}`,
  }))
  const withNew = renderActivity({ events }, Date.parse("2026-12-11T12:05:00.000Z"), "all", { newCount: 3 })
  assert.match(withNew, /data-activity-new/)
  assert.match(withNew, /3 new events/)
  assert.equal(countNewActivity(events, new Set([activityEventKey(events[2]!)])), 2)
  const many = Array.from({ length: 201 }, (_, i) => ({
    ts: `2026-01-01T00:${String(i % 60).padStart(2, "0")}:00.000Z`,
    actor: "a",
    verb: "filed",
    record: `T-${i}`,
    detail: `x${i}`,
  }))
  const capped = renderActivity({ events: many, truncated: true }, Date.parse("2026-01-02T00:00:00.000Z"))
  assert.equal([...capped.matchAll(/data-event=/g)].length, 200)
  assert.match(capped, /data-activity-older/)
  assert.match(capped, new RegExp(loadOlderLabel))
  assert.match(client, /data-activity-new/)
  assert.match(client, /data-activity-older/)
  assert.match(client, /activityN|\/api\/view\/activity\?n=/)
})

test("countNewActivity ignores baseline keys across overlapping refresh windows", () => {
  const wave1 = [
    { ts: "2026-12-11T12:00:00.000Z", verb: "filed", record: "T-1" },
    { ts: "2026-12-11T12:01:00.000Z", verb: "claimed", record: "T-1" },
  ]
  const baseline = new Set(wave1.map(activityEventKey))
  assert.equal(countNewActivity(wave1, baseline), 0)
  const wave2 = [
    ...wave1,
    { ts: "2026-12-11T12:02:00.000Z", verb: "submitted", record: "T-1" },
    { ts: "2026-12-11T12:03:00.000Z", verb: "approved", record: "T-1" },
  ]
  assert.equal(countNewActivity(wave2, baseline), 2)
  const wave3 = wave2.slice(1)
  assert.equal(countNewActivity(wave3, baseline), 2)
  assert.equal(countNewActivity(wave2, null), 0)
})

test("new-events pill count survives a second paint while scrolled away", () => {
  const wave1 = [
    { ts: "2026-12-11T12:00:00.000Z", verb: "filed", record: "T-1" },
    { ts: "2026-12-11T12:01:00.000Z", verb: "claimed", record: "T-1" },
  ]
  const baseline = new Set(wave1.map(activityEventKey))
  const accumulated = new Set<string>()
  const wave2 = [
    ...wave1,
    { ts: "2026-12-11T12:02:00.000Z", verb: "submitted", record: "T-1" },
  ]
  assert.equal(countNewActivity(wave2, baseline, accumulated), 1)
  assert.equal(countNewActivity(wave2, baseline, accumulated), 1)
  const wave3 = [
    ...wave2,
    { ts: "2026-12-11T12:03:00.000Z", verb: "approved", record: "T-1" },
  ]
  assert.equal(countNewActivity(wave3, baseline, accumulated), 2)
  assert.match(client, /countNewActivity\(events, activityBaseline, activityNewKeys/)
  assert.doesNotMatch(client, /countNewActivity\(events, activityBaseline, new Set\(\)/)
  assert.doesNotMatch(client, /countNewActivity\(events, activityBaseline, seenEvents/)
})

test("new-events pill count does not drop when earlier-new events leave the window", () => {
  const seed = { ts: "2026-12-11T12:00:00.000Z", verb: "filed", record: "T-0" }
  const baseline = new Set([activityEventKey(seed)])
  const accumulated = new Set<string>()
  const early = [
    { ts: "2026-12-11T12:01:00.000Z", verb: "filed", record: "T-1", actor: "You (cli)" },
    { ts: "2026-12-11T12:01:30.000Z", verb: "claimed", record: "T-9", actor: "builder" },
    { ts: "2026-12-11T12:02:00.000Z", verb: "released", record: "T-9", actor: "builder" },
    { ts: "2026-12-11T12:02:30.000Z", verb: "claimed", record: "T-10", actor: "reviewer" },
  ]
  const wave1 = [seed, ...early]
  assert.equal(countNewActivity(wave1, baseline, accumulated, false, "all"), 4)
  const late = { ts: "2026-12-11T12:03:30.000Z", verb: "filed", record: "T-2", actor: "You (cli)" }
  const wave2 = [seed, early[3]!, late]
  assert.equal(countNewActivity(wave2, baseline, new Set(), false, "all"), 2)
  assert.equal(countNewActivity(wave2, baseline, accumulated, false, "all"), 5)
  assert.match(client, /activityNewKeys/)
  assert.match(client, /activityNewCount = countNewActivity/)
})

test("activity filters hide system events unless showSystem is on", () => {
  const you = { ts: "2026-12-11T12:00:00.000Z", actor: "You (web)", verb: "approved", record: "T-1", detail: "ok" }
  const agent = { ts: "2026-12-11T12:01:00.000Z", actor: "builder", verb: "filed", record: "T-2", detail: "ok" }
  const system = { ts: "2026-12-11T12:02:00.000Z", actor: "System", verb: "inbox_applied", record: null, detail: "ok" }
  const runner = { ts: "2026-12-11T12:03:00.000Z", actor: "Runner", verb: "runner_stopped", record: "T-2", detail: "idle" }
  const problem = { ts: "2026-12-11T12:04:00.000Z", actor: "builder", verb: "held", record: "T-3", detail: "blocked" }
  const refused = { ts: "2026-12-11T12:05:00.000Z", actor: "System", verb: "inbox_refused", record: null, detail: "control character" }
  assert.equal(activityMatchesFilter(you, "you", false), true)
  assert.equal(activityMatchesFilter(agent, "agents", false), true)
  assert.equal(activityMatchesFilter(system, "all", false), false)
  assert.equal(activityMatchesFilter(system, "all", true), true)
  assert.equal(activityMatchesFilter(runner, "all", false), false)
  assert.equal(activityMatchesFilter(problem, "problems", false), true)
  assert.equal(activityMatchesFilter(refused, "problems", false), true)
  assert.equal(activityMatchesFilter(refused, "all", false), true)
  const hidden = renderActivity({ events: [you, agent, system, runner, problem, refused] }, Date.parse("2026-12-11T12:06:00.000Z"), "all")
  assert.doesNotMatch(hidden, /inbox_applied|runner_stopped/)
  assert.match(hidden, /You \(web\)|builder/)
  assert.match(hidden, /data-activity-system/)
  assert.match(hidden, /Show system events/)
  assert.match(hidden, /inbox_refused/)
  const shown = renderActivity({ events: [you, agent, system, runner, problem, refused] }, Date.parse("2026-12-11T12:06:00.000Z"), "all", { showSystem: true })
  assert.match(shown, /inbox_applied/)
  assert.match(shown, /runner_stopped/)
  const problems = renderActivity({ events: [you, agent, system, runner, problem, refused] }, Date.parse("2026-12-11T12:06:00.000Z"), "problems")
  assert.match(problems, /Problems[^<]*<span class="badge">2<\/span>/)
  assert.equal([...problems.matchAll(/data-event=/g)].length, 2)
  assert.match(problems, /held/)
  assert.match(problems, /inbox_refused/)
})

test("rail recent activity hides inbox_applied unless showSystem is on", () => {
  const recent = [
    { ts: "2026-12-11T12:02:00.000Z", actor: "System", verb: "inbox_applied", record: "T-1" },
    { ts: "2026-12-11T12:01:00.000Z", actor: "builder", verb: "claimed", record: "T-1" },
  ]
  const hidden = renderRail({ roles: [] }, false, { recent, now: Date.parse("2026-12-11T12:05:00.000Z") })
  assert.doesNotMatch(hidden, /inbox_applied/)
  assert.match(hidden, /claimed/)
  const shown = renderRail({ roles: [] }, false, { recent, now: Date.parse("2026-12-11T12:05:00.000Z"), showSystem: true })
  assert.match(shown, /inbox_applied/)
})

test("mergeRefusedIntoActivity adds overlay refusals as Problems rows", () => {
  const events = [{ ts: "2026-12-11T12:00:00.000Z", actor: "You (cli)", verb: "filed", record: "T-1", detail: "ok" }]
  const refused = [
    { requestId: "aaaaaaaaaaaaaaaa", error: { message: "control character" }, ageMs: 1000 },
    { requestId: "bbbbbbbbbbbbbbbb", error: { message: "control character" }, ageMs: 500 },
  ]
  const merged = mergeRefusedIntoActivity(events, refused, Date.parse("2026-12-11T12:05:00.000Z"))
  assert.equal(merged.length, 3)
  const problems = renderActivity({ events: merged }, Date.parse("2026-12-11T12:05:00.000Z"), "problems")
  assert.match(problems, /Problems[^<]*<span class="badge">2<\/span>/)
  assert.equal([...problems.matchAll(/data-event=/g)].length, 2)
  const again = mergeRefusedIntoActivity(merged, refused, Date.parse("2026-12-11T12:05:00.000Z"))
  assert.equal(again.length, 3)
})

test("countNewActivity skips hidden system events when showSystem is off", () => {
  const filed = { ts: "2026-12-11T12:00:00.000Z", verb: "filed", record: "T-1" }
  const applied = { ts: "2026-12-11T12:00:01.000Z", verb: "inbox_applied", record: null }
  const filed2 = { ts: "2026-12-11T12:01:00.000Z", verb: "filed", record: "T-2" }
  const applied2 = { ts: "2026-12-11T12:01:01.000Z", verb: "inbox_applied", record: null }
  const baseline = new Set([activityEventKey(filed), activityEventKey(applied)])
  const wave = [filed, applied, filed2, applied2]
  assert.equal(countNewActivity(wave, baseline, new Set(), false), 1)
  assert.equal(countNewActivity(wave, baseline, new Set(), true), 2)
  assert.equal(countNewActivity(wave, baseline, new Set(), false), 1)
  assert.match(client, /activityNewCount = countNewActivity\(events, activityBaseline, activityNewKeys/)
  assert.doesNotMatch(client, /const n = countNewActivity\(/)
})

test("countNewActivity drops system keys from the accumulated set when showSystem turns off", () => {
  const seed = { ts: "2026-12-11T12:00:00.000Z", verb: "filed", record: "T-0", actor: "You (cli)" }
  const baseline = new Set([activityEventKey(seed)])
  const accumulated = new Set<string>()
  const filed = { ts: "2026-12-11T12:01:00.000Z", verb: "filed", record: "T-1", actor: "You (cli)" }
  const applied = { ts: "2026-12-11T12:01:01.000Z", verb: "inbox_applied", record: null, actor: "System" }
  const wave = [seed, filed, applied]
  assert.equal(countNewActivity(wave, baseline, accumulated, true, "all"), 2)
  assert.equal(countNewActivity(wave, baseline, accumulated, false, "all"), 1)
  assert.match(client, /data-activity-system[\s\S]*?activityNewKeys\.clear\(\)/s)
})

test("merged refused rows keep stable keys across refreshes so the pill only counts real journal events", () => {
  const seed = { ts: "2026-12-12T10:00:00.000Z", actor: "You (cli)", verb: "filed", record: "S-0", detail: "seed" }
  const refused = [
    { requestId: "aaaaaaaaaaaaaaaa", error: { message: "control character" }, ageMs: 3000 },
    { requestId: "bbbbbbbbbbbbbbbb", error: { message: "bad title" }, ageMs: 2000 },
    { requestId: "cccccccccccccccc", error: { message: "control character" }, ageMs: 1000 },
  ]
  const now1 = Date.parse("2026-12-12T10:05:00.000Z")
  const wave1 = mergeRefusedIntoActivity([seed], refused, now1)
  assert.equal(wave1.length, 4)
  const baseline = new Set(wave1.map(activityEventKey))
  const accumulated = new Set<string>()
  assert.equal(countNewActivity(wave1, baseline, accumulated, false, "all"), 0)

  // Paint clock advances while overlay ageMs is still from the prior fetch (live mismatch).
  const now2 = now1 + 8000
  const filed = { ts: "2026-12-12T10:05:10.000Z", actor: "You (cli)", verb: "filed", record: "S-1", detail: "pill" }
  const applied = { ts: "2026-12-12T10:05:10.100Z", actor: "System", verb: "inbox_applied", record: "S-1", detail: "" }
  const wave2 = mergeRefusedIntoActivity([seed, filed, applied], refused, now2)
  const refusedKeys1 = wave1.filter((e) => e.verb === "inbox_refused").map(activityEventKey).sort()
  const refusedKeys2 = wave2.filter((e) => e.verb === "inbox_refused").map(activityEventKey).sort()
  assert.deepEqual(refusedKeys2, refusedKeys1)
  assert.equal(countNewActivity(wave2, baseline, accumulated, false, "all"), 1)

  const refusedFresh = refused.map((row) => ({ ...row, ageMs: (row.ageMs ?? 0) + 12000 }))
  const wave3 = mergeRefusedIntoActivity([seed, filed, applied], refusedFresh, now2 + 500)
  assert.deepEqual(
    wave3.filter((e) => e.verb === "inbox_refused").map(activityEventKey).sort(),
    refusedKeys1,
  )
  assert.equal(countNewActivity(wave3, baseline, accumulated, false, "all"), 1)

  const filed2 = { ts: "2026-12-12T10:05:20.000Z", actor: "You (cli)", verb: "filed", record: "S-2", detail: "pill2" }
  const applied2 = { ts: "2026-12-12T10:05:20.100Z", actor: "System", verb: "inbox_applied", record: "S-2", detail: "" }
  const wave4 = mergeRefusedIntoActivity([seed, filed, applied, filed2, applied2], refusedFresh, now2 + 1500)
  assert.equal(countNewActivity(wave4, baseline, accumulated, false, "all"), 2)
})

test("countNewActivity matches rendered Activity rows for filed+inbox_applied+runner waves", () => {
  const seed = { ts: "2026-12-12T10:00:00.000Z", actor: "You (cli)", verb: "filed", record: "S-0", detail: "seed" }
  const baseline = new Set([activityEventKey(seed)])
  const runners = ["planner", "builder", "reviewer"].flatMap((role, i) => {
    const t = 1 + i * 2
    return [
      { ts: `2026-12-12T10:02:0${t}.000Z`, actor: "Runner", verb: "runner_started", record: null, detail: role },
      { ts: `2026-12-12T10:02:0${t + 1}.000Z`, actor: "Runner", verb: "runner_stopped", record: null, detail: "ended" },
    ]
  })
  const wave1 = [
    seed,
    { ts: "2026-12-12T10:01:00.000Z", actor: "You (cli)", verb: "filed", record: "S-1", detail: "pill C1" },
    { ts: "2026-12-12T10:01:00.100Z", actor: "System", verb: "inbox_applied", record: "S-1", detail: "" },
  ]
  const wave2 = [
    ...wave1,
    { ts: "2026-12-12T10:02:00.000Z", actor: "You (cli)", verb: "filed", record: "S-2", detail: "pill C2" },
    { ts: "2026-12-12T10:02:00.100Z", actor: "System", verb: "inbox_applied", record: "S-2", detail: "" },
    ...runners,
  ]
  const withHeld = [
    ...wave2,
    { ts: "2026-12-12T10:02:20.000Z", actor: "builder", verb: "held", record: "S-2", detail: "quota" },
  ]
  const now = Date.parse("2026-12-12T10:03:00.000Z")
  const newRendered = (events: Record<string, unknown>[], filter: string, showSystem: boolean) => {
    const html = renderActivity({ events }, now, filter, { showSystem })
    return [...html.matchAll(/data-event="([^"]+)"/g)].map((m) => m[1]).filter((key) => key && !baseline.has(key)).length
  }
  assert.equal(countNewActivity(wave1, baseline, new Set(), false, "all"), 1)
  assert.equal(countNewActivity(wave1, baseline, new Set(), false, "all"), newRendered(wave1, "all", false))
  assert.equal(countNewActivity(wave2, baseline, new Set(), false, "all"), 2)
  assert.equal(countNewActivity(wave2, baseline, new Set(), false, "all"), newRendered(wave2, "all", false))
  assert.equal(countNewActivity(withHeld, baseline, new Set(), false, "you"), 2)
  assert.equal(countNewActivity(withHeld, baseline, new Set(), false, "you"), newRendered(withHeld, "you", false))
  assert.equal(countNewActivity(withHeld, baseline, new Set(), false, "agents"), 1)
  assert.equal(countNewActivity(withHeld, baseline, new Set(), false, "agents"), newRendered(withHeld, "agents", false))
  assert.equal(countNewActivity(withHeld, baseline, new Set(), false, "problems"), 1)
  assert.equal(countNewActivity(withHeld, baseline, new Set(), false, "problems"), newRendered(withHeld, "problems", false))
  assert.match(client, /countNewActivity\(events, activityBaseline, activityNewKeys, activityShowSystem, activityFilter\)/)
})

test("loadOlder historical rows do not inflate the new-events pill", () => {
  const recent = [
    { ts: "2026-12-11T12:00:00.000Z", verb: "filed", record: "T-50" },
    { ts: "2026-12-11T12:01:00.000Z", verb: "claimed", record: "T-50" },
  ]
  const older = Array.from({ length: 3 }, (_, i) => ({
    ts: `2026-12-11T11:0${i}:00.000Z`,
    verb: "filed",
    record: `T-${i}`,
  }))
  const baseline = new Set(recent.map(activityEventKey))
  const expanded = [...older, ...recent]
  assert.equal(countNewActivity(expanded, baseline), 3)
  const folded = new Set([...baseline, ...older.map(activityEventKey)])
  assert.equal(countNewActivity(expanded, folded), 0)
  const withFresh = [...expanded, { ts: "2026-12-11T12:02:00.000Z", verb: "submitted", record: "T-50" }]
  assert.equal(countNewActivity(withFresh, folded), 1)
  assert.match(client, /activityBaseline\.add\(key\)/)
  assert.match(client, /seenEvents\.add\(key\)/)
  assert.match(client, /loadOlderActivity/)
})

test("postAction and cancelInbox call sites catch network rejections", () => {
  assert.match(client, /void postAction\(payload\)\s*\n\s*\.catch\(\(\) => setStatus\("reconnecting"\)\)/)
  assert.match(client, /void cancelInbox\(id\)\.catch\(\(\) => setStatus\("reconnecting"\)\)/)
})

test("missing-token bootstrap uses killAuth like the expired path", () => {
  assert.match(client, /if \(!token\) \{\s*killAuth\("missing"\)/s)
  assert.doesNotMatch(client, /if \(!token\) \{\s*setStatus\("token missing"\)\s*\n\s*renderAuthScreen\("missing"\)/s)
})

test("re-auth screen and token banner share copyBlock and bindCopy for openboard web", () => {
  assert.match(renderBanner("token invalid"), /data-copy="openboard web"/)
  assert.match(renderBanner("token missing"), /data-copy="openboard web"/)
  assert.match(client, /copyBlock\("openboard web"\)/)
  assert.doesNotMatch(client, /auth-screen[\s\S]*?<span class="copy"><code class="cmd">openboard web<\/code><\/span>/)
  assert.match(client, /function bindCopy\(/)
  assert.match(client, /function paintStatus\(/)
  assert.match(client, /paintStatus\([\s\S]*?\)[\s\S]*?bindCopy\(statusEl\)/)
  assert.match(client, /renderAuthScreen[\s\S]*?bindCopy\(appEl\)/)
  assert.match(client, /function bind\([^)]*\)[\s\S]*?bindCopy\(root\)/)
})

test("paint paths share one authDead guard", () => {
  assert.match(client, /function paint\([^)]*\)\s*:\s*void\s*\{\s*if \(authDead\) return/s)
  assert.match(client, /function paintLast\(\)\s*:\s*void\s*\{\s*if \(lastModel\) paint\(/s)
})

test("Questions show requeue only; approve/reject require gate", () => {
  const question = {
    id: "T-q",
    title: "Ask",
    kind: "task",
    ageSeconds: 10,
    summary: "What next?",
    gate: false,
    requeueable: true,
    seen: { phase: "awaiting_approval", step: "builder.ask", pendingHash: "b".repeat(64) },
    commands: [`/requeue T-q "…"`, "openboard requeue T-q"],
  }
  const html = renderNeeds({ items: [question] }, true)
  assert.match(html, /data-act="requeue"/)
  assert.doesNotMatch(html, /data-act="approve"|data-act="reject"/)
  const gate = renderNeeds({ items: [need] }, true)
  assert.match(gate, /data-act="approve"/)
  assert.match(gate, /data-act="reject"/)
  assert.doesNotMatch(gate, /data-act="requeue"/)
})

test("offline pill label is Offline and empty needs copy depends on runnerOn", () => {
  assert.equal(statusOffline, "Offline")
  assert.match(renderStatusPill({ severity: "reconnecting", label: statusOffline }), /Offline/)
  assert.match(emptyNeeds(true), /runner is working/)
  assert.match(emptyNeeds(false), /runner is off/)
  assert.match(renderNeeds({ items: [] }, false, null, 0, {}, new Set(), "all", true), /runner is working/)
  assert.match(renderNeeds({ items: [] }, false, null, 0, {}, new Set(), "all", false), /runner is off/)
  assert.match(client, /\.catch\(\(\) => setStatus\("reconnecting"\)\)/)
  assert.match(client, /addEventListener\("offline"/)
  assert.match(client, /addEventListener\("online"/)
  assert.match(client, /navigator\.onLine/)
  assert.match(client, /if \(text === "reconnecting"\) \{\s*paintStatus\(renderBanner\("reconnecting"/s)
  assert.match(client, /authDead && text !== "token missing" && text !== "token invalid"/)
})

test("header pill, rail and empty needs share runnerOn", () => {
  assert.equal(statusStopped, "Runner stopped")
  assert.match(renderBanner("journal stopped"), /Runner stopped/)
  assert.match(emptyNeeds(true), /runner is working/)
  assert.match(emptyNeeds(false), /runner is off/)
  assert.match(renderNeeds({ items: [] }, false, null, 0, {}, new Set(), "all", true), /runner is working/)
  assert.match(renderNeeds({ items: [] }, false, null, 0, {}, new Set(), "all", false), /runner is off/)
  assert.match(renderRail({ roles: [] }, true, { runnerOn: true }), /data-act="runner_stop"/)
  assert.match(renderRail({ roles: [] }, true, { runnerOn: false }), /data-act="runner_resume"/)
  assert.match(client, /if \(text === "journal stopped" \|\| stopped\) \{/)
  assert.doesNotMatch(client, /&& !runnerOn/)
  assert.match(client, /const runnerOn = !stopped && \(model\.runner \?\? lastRunner\)\?\.state === "on"/)
})

test("tokenFromPastedUrl extracts t= and token= from URLs and fragments", () => {
  assert.equal(tokenFromPastedUrl("https://127.0.0.1:7420/#t=abc%2F123"), "abc/123")
  assert.equal(tokenFromPastedUrl("http://127.0.0.1:7420/?t=from-query#ignored"), "from-query")
  assert.equal(tokenFromPastedUrl("https://example/#token=legacy"), "legacy")
  assert.equal(tokenFromPastedUrl("#t=bare-fragment"), "bare-fragment")
  assert.equal(tokenFromPastedUrl("t=only-param"), "only-param")
  assert.equal(tokenFromPastedUrl("127.0.0.1:7420/#t=schemeless"), "schemeless")
  assert.equal(tokenFromPastedUrl("  "), "")
  assert.equal(tokenFromPastedUrl("https://example/no-token"), "")
  assert.match(client, /form data-auth-paste[\s\S]*?<input name="url" type="text"/)
  assert.doesNotMatch(client, /form data-auth-paste[\s\S]*?<input name="url" type="url"/)
})

test("killAuth closes composer and detail before the re-auth screen", () => {
  assert.match(client, /function killAuth\([\s\S]*?closeComposer\(\)[\s\S]*?clearDetailUi\(\)[\s\S]*?renderAuthScreen\(/)
})

test("Problems matches event verbs, not detail text", () => {
  const filed = { ts: "2026-12-11T12:00:00.000Z", actor: "You (web)", verb: "filed", record: "T-1", detail: "blocked on review / fail path" }
  const submitted = { ts: "2026-12-11T12:01:00.000Z", actor: "builder", verb: "submitted", record: "T-2", detail: "error: none; held notes" }
  const held = { ts: "2026-12-11T12:02:00.000Z", actor: "builder", verb: "held", record: "T-3", detail: "waiting" }
  const rejected = { ts: "2026-12-11T12:03:00.000Z", actor: "You (cli)", verb: "rejected", record: "T-4", detail: "no" }
  assert.equal(isProblemActivity(filed), false)
  assert.equal(isProblemActivity(submitted), false)
  assert.equal(isProblemActivity(held), true)
  assert.equal(isProblemActivity(rejected), true)
  assert.equal(activityMatchesFilter(filed, "problems", false), false)
  assert.equal(activityMatchesFilter(submitted, "problems", false), false)
  assert.equal(activityMatchesFilter(held, "problems", false), true)
  const html = renderActivity({ events: [filed, submitted, held, rejected] }, Date.parse("2026-12-11T12:05:00.000Z"), "problems")
  assert.match(html, /Problems[^<]*<span class="badge">2<\/span>/)
  assert.equal([...html.matchAll(/data-event=/g)].length, 2)
  assert.match(html, /held/)
  assert.match(html, /rejected/)
  assert.doesNotMatch(html, /data-event="[^"]*filed/)
})

test("Problems uses an explicit verb set and excludes worktree_unblocked", () => {
  const included = ["blocked", "held", "rejected", "refused", "inbox_refused", "failed", "error", "runner_refused"]
  for (const verb of included) {
    assert.equal(isProblemActivity({ verb }), true, verb)
    assert.equal(activityMatchesFilter({ verb, actor: "builder" }, "problems", false), true, verb)
  }
  assert.equal(activityMatchesFilter({ verb: "runner_refused", actor: "Runner" }, "problems", false), true)
  assert.equal(activityMatchesFilter({ verb: "runner_refused", actor: "Runner" }, "all", false), false)
  assert.equal(isProblemActivity({ verb: "worktree_unblocked" }), false)
  assert.equal(activityMatchesFilter({ verb: "worktree_unblocked", actor: "System", record: "T-1" }, "problems", false), false)
  assert.equal(isProblemActivity({ verb: "worktree_waiting" }), false)
  assert.equal(isProblemActivity({ verb: "advanced" }), false)
  const events = [
    { ts: "2026-12-11T12:00:00.000Z", actor: "System", verb: "worktree_unblocked", record: "T-1", detail: "" },
    ...included.map((verb, i) => ({
      ts: `2026-12-11T12:0${i + 1}:00.000Z`,
      actor: verb === "runner_refused" ? "Runner" : "builder",
      verb,
      record: `T-${i + 2}`,
      detail: "",
    })),
  ]
  const html = renderActivity({ events }, Date.parse("2026-12-11T12:20:00.000Z"), "problems")
  assert.match(html, new RegExp(`Problems[^<]*<span class="badge">${included.length}</span>`))
  assert.equal([...html.matchAll(/data-event=/g)].length, included.length)
  assert.match(html, /runner_refused/)
  assert.doesNotMatch(html, /worktree_unblocked/)
})

test("needTypeOf uses gate for approval vs question", () => {
  assert.equal(needTypeOf({ gate: true, seen: { phase: "awaiting_approval" }, requeueable: false }), "approval")
  assert.equal(needTypeOf({ gate: false, seen: { phase: "awaiting_approval" }, requeueable: true }), "question")
  assert.equal(needTypeOf({ requeueable: true, blocked: "waiting on T-1" }), "blocked")
})

test("stats parallelism bars mark builder with accent class and leave others neutral", () => {
  const html = renderApp({
    views: {
      stats: {
        ...stats,
        parallelism: {
          builder: { max: 2, average: 1.25 },
          reviewer: { max: 1, average: 0.5 },
        },
      },
    },
  }, "stats")
  assert.match(html, /class="hbar is-builder"/)
  assert.match(html, /class="hbar"[^>]*>\s*<span>reviewer<\/span>/)
  assert.match(screensCss, /\.hbar\.is-builder[\s\S]*--accent|\.hbar:not\(\.is-builder\)[\s\S]*progress/)
})

test("status severity menu lists rejected reasons and offers doctor --fix for drift", () => {
  const rejected = renderStatusPill({
    severity: "rejected",
    label: "2 rejected",
    detail: "latest",
    command: "openboard inbox --clear-rejected",
    reasons: ["too late", "bad note"],
  })
  assert.match(rejected, /status-menu/)
  assert.match(rejected, /too late/)
  assert.match(rejected, /bad note/)
  assert.match(rejected, /data-copy="openboard inbox --clear-rejected"|openboard inbox --clear-rejected/)
  assert.match(rejected, /is-missing|is-rejected/)
  const drift = renderStatusPill({
    severity: "drift",
    label: "Plugin drift",
    detail: "Installed 0.0.1, CLI 0.3.3.",
    command: "openboard doctor --fix",
  })
  assert.match(drift, /data-copy="openboard doctor --fix"|openboard doctor --fix/)
  assert.match(client, /reasons:\s*|refusedItems\.map/)
})
