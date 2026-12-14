import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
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
  assert.match(running[0]!.sentence, /1 steps/)
  assert.doesNotMatch(running[0]!.sentence, /read|looking/)
  const spoken = mergeFeed(events, lines, { showText: true })
  const spokenRun = spoken.filter((row) => row.session === "ses_run")
  assert.equal(spokenRun.length, 1)
  assert.doesNotMatch(spokenRun[0]!.sentence, /looking|read/)
  const client = renderActivity({ events, lines }, Date.parse("2026-12-11T12:10:00.000Z"))
  assert.equal(client.match(/data-session="ses_run"/g)?.length, 1)
  assert.doesNotMatch(client, /read src/)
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
  const sentence = (html: string) => html.match(/class="feed-sentence"[^>]*>([^<]+)/)?.[1] ?? ""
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
  assert.match(html, /data-feed-clear/)
  assert.match(html, /data-feed-role="builder"/)
  assert.match(html, /data-feed-card="T-9"/)
  assert.doesNotMatch(html, /data-activity-system|Show system events/)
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

test("activity rows use one card id, no unknown claim mark, and keep sent-back text whole", () => {
  const smile = "\uD83D\uDE42"
  const reason = `index.js.\r\n${"word ".repeat(30)}${smile}1.`
  const html = renderActivity({
    events: [
      { ts: "2026-12-11T12:00:00.000Z", verb: "claimed", record: "S-5" },
      { ts: "2026-12-11T12:01:00.000Z", actor: "builder", verb: "claimed", record: "S-6" },
      { ts: "2026-12-11T12:02:00.000Z", verb: "advanced", record: "S-5" },
      { ts: "2026-12-11T12:03:00.000Z", verb: "advanced", record: "S-8", detail: reason },
    ],
  }, Date.parse("2026-12-11T12:04:00.000Z"))
  const row = (needle: string) => html.split('class="feed-line').find((part) => part.includes(needle)) ?? ""
  const claim = row("claimed S-5")
  assert.match(claim, /claimed S-5/)
  assert.doesNotMatch(claim, /\?/)
  assert.match(row("S-6"), /builder claimed S-6/)
  const advanced = html.split('class="feed-line').find((part) => part.includes('data-feed-card="S-5"') && !part.includes("claimed")) ?? ""
  const visible = advanced.replace(/data-[\w-]+="[^"]*"/g, "")
  assert.match(visible, />advanced</)
  assert.equal((visible.match(/S-5/g) ?? []).length, 1)
  const sent = row("index.js")
  assert.match(sent, /index\.js\. word/)
  assert.doesNotMatch(sent, /\uFFFD|\uD83D(?![\uDC00-\uDFFF])/)
  assert.doesNotMatch(sent, /\r|\n/)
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
