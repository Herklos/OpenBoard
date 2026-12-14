import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { views } from "../src/views.ts"
import { tmpBoard } from "./helpers.ts"
import { BoardRpc } from "../src/rpc.ts"
import { sessionParts, SESSION_PART_BYTES, SESSION_PART_LIMIT } from "../src/session_view.ts"
import { mergeFeed, sessionView } from "../src/web/feed.ts"
import { renderSessionDrawer } from "../src/web/render.ts"
import { renderActivity } from "../src/web/activity-screen.ts"
import { activityMatchesFilter, feedMatches, keyAction, renderNav, screenAlias } from "../src/web/render.ts"

const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")

test("mergeFeed is one row per session, finished or running", () => {
  const events = [
    { ts: "2026-12-11T12:00:00.000Z", actor: "System", verb: "server_started", detail: "ready" },
    { ts: "2026-12-11T12:01:00.000Z", actor: "You (web)", verb: "decided", record: "S-1", detail: "approved" },
    { ts: "2026-12-11T12:05:00.000Z", actor: "Runner", verb: "runner_stopped", record: "T-1", session: "ses_done", outcome: "failed", detail: "xAI login expired" },
  ]
  const lines = [
    { ts: "2026-12-11T12:02:00.000Z", session: "ses_done", role: "builder", type: "start" as const, model: "xai/grok-4.7" },
    { ts: "2026-12-11T12:02:01.000Z", session: "ses_done", role: "builder", type: "claim" as const, card: "T-1", step: "implement" },
    { ts: "2026-12-11T12:02:02.000Z", session: "ses_done", role: "builder", type: "tool" as const, tool: "bash", target: "npm test", ms: 1200 },
    { ts: "2026-12-11T12:02:03.000Z", session: "ses_done", role: "builder", type: "text" as const, text: "secret reply" },
    { ts: "2026-12-11T12:04:00.000Z", session: "ses_done", role: "builder", type: "end" as const, outcome: "failed", steps: 4, duration_ms: 120000, tokens: { output: 38000 }, card: "T-1" },
    { ts: "2026-12-11T12:06:00.000Z", session: "ses_run", role: "reviewer", type: "start" as const },
    { ts: "2026-12-11T12:06:01.000Z", session: "ses_run", role: "reviewer", type: "tool" as const, tool: "read", target: "src/a.ts", ms: 40 },
    { ts: "2026-12-11T12:06:02.000Z", session: "ses_run", role: "reviewer", type: "text" as const, text: "looking" },
  ]
  const quiet = mergeFeed(events, lines, { showText: false })
  const done = quiet.filter((row) => row.session === "ses_done")
  assert.equal(done.length, 1)
  assert.match(done[0]!.sentence, /failed/)
  assert.match(done[0]!.sentence, /2m/)
  assert.match(done[0]!.sentence, /4 steps/)
  assert.match(done[0]!.sentence, /38k tokens/)
  assert.match(done[0]!.sentence, /xAI login expired/)
  assert.match(done[0]!.sentence, /opencode session export ses_done/)
  assert.doesNotMatch(done[0]!.sentence, /secret reply/)
  assert.equal(quiet.some((row) => row.verb === "server_started"), false)
  const running = quiet.filter((row) => row.session === "ses_run")
  assert.equal(running.length, 1)
  assert.match(running[0]!.sentence, /running/)
  assert.match(running[0]!.sentence, /1 step/)
  assert.doesNotMatch(running[0]!.sentence, /1 steps/)
  assert.doesNotMatch(running[0]!.sentence, /read|looking/)
  const spoken = mergeFeed(events, lines, { showText: true })
  const spokenRun = spoken.filter((row) => row.session === "ses_run")
  assert.equal(spokenRun.length, 1)
  assert.doesNotMatch(spokenRun[0]!.sentence, /looking|read/)
  const client = renderActivity({ events, lines }, Date.parse("2026-12-11T12:10:00.000Z"))
  assert.equal(client.match(/data-session="ses_run"/g)?.length, 1)
  assert.doesNotMatch(client.match(/class="sum"[^>]*>[^<]*/g)?.join("\n") ?? "", /read src/)
  for (const row of quiet) assert.doesNotMatch(row.sentence, /runner_stopped|server_started/)
})

test("the session drawer shows one line per tool call, the finished one when it exists", () => {
  const lines = [
    { ts: "2026-12-11T12:06:00.000Z", session: "ses_run", role: "reviewer", type: "start" as const },
    { ts: "2026-12-11T12:06:01.000Z", session: "ses_run", role: "reviewer", type: "claim" as const, card: "S-3", step: "review" },
    { ts: "2026-12-11T12:06:02.000Z", session: "ses_run", role: "reviewer", type: "tool" as const, tool: "shell", target: "npm test" },
    { ts: "2026-12-11T12:06:03.000Z", session: "ses_run", role: "reviewer", type: "tool" as const, tool: "shell", target: "npm test", ms: 82, ok: true },
    { ts: "2026-12-11T12:06:04.000Z", session: "ses_run", role: "reviewer", type: "tool" as const, tool: "read", target: "src/a.ts" },
    { ts: "2026-12-11T12:06:05.000Z", session: "ses_run", role: "reviewer", type: "tool" as const, tool: "grep", target: "mergeFeed", ms: 10 },
  ]
  const feed = mergeFeed([], lines)
  assert.equal(feed.filter((row) => row.session === "ses_run").length, 1)
  assert.match(feed[0]!.sentence, /running/)
  assert.match(feed[0]!.sentence, /S-3/)
  assert.doesNotMatch(feed[0]!.sentence, /npm test|grep|read/)
  const events = sessionView(lines, { showText: false, now: Date.parse("2026-12-11T12:06:05.000Z") }).events
  const shells = events.filter((row) => row.sentence.includes("shell") && row.sentence.includes("npm test"))
  assert.equal(shells.length, 1)
  assert.match(shells[0]!.sentence, /82ms/)
  assert.equal(events.filter((row) => row.sentence.includes("read")).length, 1)
  assert.equal(events.filter((row) => row.sentence.includes("grep")).length, 1)
})

test("an ended session keeps the same sentence on the server feed and the client fallback", () => {
  const events = [
    { ts: "2026-12-11T12:05:00.000Z", actor: "Runner", verb: "runner_stopped", record: "T-1", session: "ses_done", outcome: "failed", detail: "xAI login expired" },
  ]
  const lines = [
    { ts: "2026-12-11T12:04:00.000Z", session: "ses_done", role: "builder", type: "end" as const, outcome: "failed", steps: 4, duration_ms: 120000, tokens: { output: 38000 }, card: "T-1" },
  ]
  const now = Date.parse("2026-12-11T12:10:00.000Z")
  const sentence = (html: string) => html.match(/class="sum"[^>]*>([^<]+)/)?.[1] ?? ""
  const server = sentence(renderActivity({ events, lines, feed: mergeFeed(events, lines) }, now))
  const client = sentence(renderActivity({ events, lines }, now))
  assert.match(server, /failed in 2m0s/)
  assert.equal(client, server)
})

test("a role or card chip filters the feed, and Problems includes stops and refusals", () => {
  const failed = { ts: "2026-12-11T12:00:00.000Z", actor: "builder", verb: "runner_stopped", record: "T-1", outcome: "failed", detail: "nope" }
  const idle = { ts: "2026-12-11T12:01:00.000Z", actor: "planner", verb: "runner_stopped", record: "T-2", outcome: "idle", detail: "quiet" }
  const limit = { ts: "2026-12-11T12:02:00.000Z", actor: "reviewer", verb: "runner_stopped", record: "T-3", outcome: "limit", detail: "steps" }
  const refused = { ts: "2026-12-11T12:03:00.000Z", actor: "Runner", verb: "runner_refused", record: "T-4", detail: "sandbox" }
  const filed = { ts: "2026-12-11T12:04:00.000Z", actor: "builder", verb: "filed", record: "T-9", detail: "ok" }
  for (const row of [failed, idle, limit, refused]) assert.equal(activityMatchesFilter(row, "problems", false), true, String(row.outcome ?? row.verb))
  assert.equal(activityMatchesFilter(filed, "problems", false), false)
  assert.equal(feedMatches(filed, "all", { kind: "role", value: "builder" }), true)
  assert.equal(feedMatches(filed, "all", { kind: "role", value: "planner" }), false)
  assert.equal(feedMatches(filed, "all", { kind: "card", value: "T-9" }), true)
  assert.equal(feedMatches(idle, "problems", { kind: "card", value: "T-2" }), true)
  assert.equal(feedMatches(idle, "problems", { kind: "card", value: "T-9" }), false)
  const html = renderActivity({ events: [failed, filed] }, Date.parse("2026-12-11T12:10:00.000Z"), "all", { chip: { kind: "role", value: "builder" } })
  assert.match(html, /placeholder="Filter by role or card"/)
  assert.match(html, /data-feed-clear/)
  assert.match(html, /data-feed-role="builder"/)
  assert.match(html, /data-feed-card="T-9"/)
  assert.doesNotMatch(html, /data-activity-filter|data-activity-system|Show system events/)
  assert.doesNotMatch(html, /class="card"/)
})

test("Failures links and key 6 open Activity with Problems", () => {
  assert.deepEqual(screenAlias("failures"), { screen: "activity", filter: "problems" })
  assert.deepEqual(keyAction("6", { typing: false, modalOpen: false }), { screen: "failures" })
  const nav = renderNav("activity")
  assert.doesNotMatch(nav, /data-screen="failures"/)
  assert.match(client, /screenAlias\(/)
})

test("the session drawer lists activity events and hides model text unless text is on", () => {
  const lines = [
    { ts: "2026-12-11T12:00:00.000Z", session: "ses_1", role: "builder", type: "start" as const, model: "xai/grok-4.7" },
    { ts: "2026-12-11T12:00:01.000Z", session: "ses_1", role: "builder", type: "claim" as const, card: "T-1", step: "implement" },
    { ts: "2026-12-11T12:00:02.000Z", session: "ses_1", role: "builder", type: "tool" as const, tool: "edit", target: "index.js", ms: 90, ok: true },
    { ts: "2026-12-11T12:00:03.000Z", session: "ses_1", role: "builder", type: "text" as const, text: "I'll add farewell" },
    { ts: "2026-12-11T12:01:00.000Z", session: "ses_1", role: "builder", type: "end" as const, outcome: "done", steps: 2, duration_ms: 60000, tokens: { output: 1000 }, cost: 0.09, card: "T-1" },
  ]
  const hidden = renderSessionDrawer(sessionView(lines, { showText: false, now: Date.parse("2026-12-11T12:01:00.000Z") }))
  assert.match(hidden, /builder/)
  assert.match(hidden, /T-1/)
  assert.match(hidden, /grok-4\.7/)
  assert.match(hidden, /done/)
  assert.match(hidden, /index\.js/)
  assert.match(hidden, /90ms|0\.1s/)
  assert.match(hidden, /opencode session export ses_1/)
  assert.doesNotMatch(hidden, /I'll add farewell/)
  assert.match(hidden, /drawer-head/)
  assert.match(hidden, /2 steps/)
  const one = sessionView([{ ts: "2026-12-11T12:00:00.000Z", session: "ses_1", role: "builder", type: "start" as const }, { ts: "2026-12-11T12:00:01.000Z", session: "ses_1", role: "builder", type: "end" as const, outcome: "advanced", steps: 1, duration_ms: 0, cost: 0.004 }], { now: Date.parse("2026-12-11T12:00:01.000Z") })
  assert.match(one.meta, /1 step/)
  assert.doesNotMatch(one.meta, /1 steps/)
  assert.match(one.meta, /<\$0\.01/)
  const shown = renderSessionDrawer(sessionView(lines, { showText: true, now: Date.parse("2026-12-11T12:01:00.000Z"), parts: [{ type: "text", text: "I'll add farewell" }, { type: "tool", name: "edit", text: "index.js" }] }))
  assert.match(shown, /I(?:'|&#39;)ll add farewell/)
  assert.doesNotMatch(shown, /opencode session export/)
})

test("BoardRpc session is read-only and parts stay within the bounds", () => {
  const method = BoardRpc.methods.session
  assert.equal(method.input.required?.includes("id") ?? method.input.properties?.id?.type === "string", true)
  const many = Array.from({ length: SESSION_PART_LIMIT + 5 }, (_, i) => ({ type: "tool", tool: "bash", text: "x".repeat(SESSION_PART_BYTES + 50) + String(i) }))
  const bounded = sessionParts([{ parts: [...many, { type: "text", text: "hidden words" }, { type: "reasoning", text: "no" }] }], { showText: false })
  assert.equal(bounded.length, SESSION_PART_LIMIT)
  assert.equal(bounded.every((part) => part.type === "tool"), true)
  assert.ok(Buffer.byteLength(bounded[0]!.text) <= SESSION_PART_BYTES)
  const withText = sessionParts([{ parts: [{ type: "text", text: "hello" }, { type: "tool", tool: "read", text: "a.ts" }] }], { showText: true })
  assert.deepEqual(withText.map((part) => part.type), ["text", "tool"])
})

test("Activity shows submissions and sends back only rejected advances or holds", () => {
  const { board } = tmpBoard()
  const ts = "2026-12-11T12:00:00.000Z"
  const reason = `index.js.\r\n${"word ".repeat(30)}🙂`
  const { activity } = views({
    records: [], history: () => undefined, runner: board.runner, config: board.config,
    events: [
      { ts, type: "advanced", data: { id: "S-1", last: { role: "planner", summary: "Drafted the spec" } } },
      { ts, type: "advanced", data: { id: "T-1", last: { role: "builder", summary: "Added shout" } } },
      { ts, type: "advanced", data: { id: "T-2", reason, last: { summary: "old submit" } } },
      { ts, type: "held", data: { id: "T-3", reason: "rejected: missing a check" } },
      { ts, type: "held", data: { id: "T-4", reason: "loop_exhausted: check failed" } },
      { ts, type: "held", data: { id: "T-5", reason: "blocked: wait" } },
    ],
  }, { now: new Date(ts), view: "activity" }) as { activity: { events: Record<string, unknown>[] } }
  const sentences = Object.fromEntries(mergeFeed(activity.events, []).map((row) => [row.card, row.sentence]))
  assert.equal(sentences["S-1"], "submitted: Drafted the spec")
  assert.equal(sentences["T-1"], "submitted: Added shout")
  assert.match(sentences["T-2"]!, /sent back.*index\.js\. word/)
  assert.doesNotMatch(sentences["T-2"]!, /\uFFFD|\uD83D(?![\uDC00-\uDFFF])|\r|\n/)
  assert.match(sentences["T-3"]!, /sent back.*missing a check/)
  assert.match(sentences["T-4"]!, /sent back.*check failed/)
  assert.match(sentences["T-5"]!, /held: blocked: wait/)
})

test("Activity projects the claim session onto later journal events", () => {
  const { board } = tmpBoard()
  const ts = "2026-12-11T12:00:00.000Z"
  const { activity } = views({
    records: [], history: () => undefined, runner: board.runner, config: board.config,
    events: [
      { ts, type: "claimed", data: { id: "T-1", lease: { role: "reviewer", session: "review-run" }, step: "reviewer.verify" } },
      { ts, type: "claimed", data: { id: "T-2" } },
      { ts, type: "held", data: { id: "T-1", reason: "waiting" } },
    ],
  }, { now: new Date(ts), view: "activity" }) as { activity: { events: Record<string, unknown>[] } }
  const html = renderActivity(activity, Date.parse(ts))
  assert.match(html, /data-feed-role="reviewer"/)
  assert.match(html, /data-feed-card="T-1"/)
  assert.match(html, /data-event="session\|review-run"[\s\S]*class="out">held</)
  assert.match(html, /data-verb="claimed"[\s\S]*claimed \(reviewer\.verify\)/)
  assert.equal(html.match(/class="act-group"/g)?.length, 2)
  assert.match(html, /data-feed-card="T-2"/)
  assert.match(html, /class="out">running</)
})

test("the session drawer shows tool times in the local timezone", (t) => {
  const tz = process.env.TZ
  process.env.TZ = "Europe/Paris"
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })
  const html = renderSessionDrawer(sessionView([
    { ts: "2026-12-11T05:03:59.000Z", session: "s", role: "builder", type: "tool", tool: "shell", target: "npm test" },
  ]))
  assert.match(html, /<time>06:03:59<\/time> shell npm test/)
})

test("activity is one row per card run, with runner events folded and a text filter", (t) => {
  const tz = process.env.TZ
  process.env.TZ = "UTC"
  t.after(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })
  const now = Date.parse("2026-12-14T12:00:00.000Z")
  const html = renderActivity({
    events: [
      { ts: "2026-12-14T11:06:00.000Z", actor: "builder", verb: "held", record: "T-2", title: "Parse tags in views.ts", detail: "Cannot be submitted: same conflict as T-1." },
      { ts: "2026-12-14T10:00:00.000Z", actor: "Runner", verb: "runner_suspended", detail: "paused" },
      { ts: "2026-12-14T09:00:00.000Z", actor: "Runner", verb: "runner_resumed", detail: "back" },
      { ts: "2026-12-13T08:41:00.000Z", actor: "builder", verb: "filed", record: "T-9", title: "Older card", detail: "ok" },
      { ts: "2026-12-07T15:00:00.000Z", actor: "builder", verb: "filed", record: "T-8", title: "Monday card", detail: "ok" },
    ],
    lines: [
      { ts: "2026-12-14T11:50:00.000Z", session: "ses", role: "builder", type: "start" as const, model: "grok-4.7" },
      { ts: "2026-12-14T11:50:01.000Z", session: "ses", role: "builder", type: "claim" as const, card: "T-4", step: "implement" },
      { ts: "2026-12-14T11:51:00.000Z", session: "ses", role: "builder", type: "tool" as const, tool: "bash", target: "npm test", ms: 1500 },
      { ts: "2026-12-14T11:55:00.000Z", session: "ses", role: "builder", type: "end" as const, outcome: "done", card: "T-4", steps: 1, duration_ms: 300000, tokens: { output: 1200 }, model: "grok-4.7" },
    ],
  }, now)
  assert.match(html, /class="act-group"/)
  assert.match(html, /class="ttl"[^>]*>Parse tags in views\.ts</)
  assert.match(html, /class="out">held</)
  assert.match(html, /class="t">54m</)
  assert.match(html, /class="sum"[^>]*>Cannot be submitted: same conflict as T-1\.</)
  assert.doesNotMatch(html, />[^<]*T-2 held:/)
  assert.match(html, /#i-pause/)
  assert.match(html, /class="ic is-held"/)
  assert.match(html, /2 runner events/)
  assert.match(html, /data-verb="runner_suspended"/)
  assert.match(html, /data-verb="runner_resumed"/)
  assert.match(html, /data-session="ses"/)
  assert.match(html, /class="act-steps"[\s\S]*grok-4\.7/)
  assert.match(html, /class="act-steps"[\s\S]*1\.2k/)
  assert.match(html, /class="act-steps"[\s\S]*local/)
  assert.match(html, /2026-12-14T11:55:00\.000Z/)
  assert.doesNotMatch(html, /<time[^>]*title=/)
  const today = html.indexOf("Today")
  const yesterday = html.indexOf("Yesterday")
  const monday = html.indexOf("Mon 7 Dec")
  assert.ok(today >= 0 && today < yesterday && yesterday < monday)
  assert.match(html, /class="t">08:41</)
  const css = readFileSync(new URL("../src/web/css/screens.css", import.meta.url), "utf8")
  assert.match(css, /\.act-group\{display:grid;grid-template-columns:20px 1fr 48px;/)
  assert.match(css, /\.screen > section > h2 \{[^}]*position:\s*sticky/)
  assert.match(css, /white-space:\s*nowrap/)
  const problems = renderActivity({
    events: [
      { ts: "2026-12-14T11:00:00.000Z", actor: "builder", verb: "runner_stopped", record: "T-1", outcome: "failed", detail: "nope" },
      { ts: "2026-12-14T11:04:00.000Z", actor: "builder", verb: "filed", record: "T-9", detail: "ok" },
    ],
  }, now, "problems")
  assert.match(problems, /data-feed-clear[^>]*>problems/)
  assert.match(problems, /T-1/)
  assert.doesNotMatch(problems, /data-feed-card="T-9"/)
  assert.match(client, /data-activity-query/)
  assert.match(client, /=== "problems"/)
  assert.match(client, /\.act-group\[data-event\]/)
})

test("the default activity feed omits system events", () => {
  const html = renderActivity({
    events: [
      { ts: "2026-12-11T12:00:00.000Z", actor: "System", verb: "inbox_applied", detail: "applied" },
      { ts: "2026-12-11T12:01:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: "spec" },
    ],
  }, Date.parse("2026-12-11T12:02:00.000Z"), "all", { showSystem: true })
  assert.doesNotMatch(html, /inbox_applied/)
  assert.doesNotMatch(html, /data-activity-system/)
  assert.match(html, /T-1/)
})

test("Activity folds journal steps into the matching run and keeps later claims separate", () => {
  const events = [
    { verb: "claimed", session: "s1" }, { verb: "running" }, { verb: "advanced", action: "submitted", session: "s1", detail: "first result" },
    { verb: "claimed" }, { verb: "running" }, { verb: "held", detail: "second result" },
  ].map((event, i) => ({ ts: `2026-12-14T11:00:0${i}.000Z`, actor: "builder", record: "T-1", title: "Build it", ...event }))
  const lines = [
    { ts: events[0]!.ts, session: "s1", type: "claim" as const, role: "builder", card: "T-1" },
    { ts: events[3]!.ts, session: "s1", type: "end" as const, role: "builder", card: "T-1", outcome: "done" },
  ]
  const html = renderActivity({ events, lines }, Date.parse("2026-12-14T12:00:00Z"))
  assert.equal(html.match(/class="act-group"/g)?.length, 2)
  assert.match(html, /class="out">held<.*second result/)
  assert.match(html, /class="out">done<.*first result/)
  assert.match(html, /data-verb="claimed".*data-verb="running".*data-verb="advanced"/)
  assert.match(html, /<span class="ttl">Build it<\/span>/)
})
