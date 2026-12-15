import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { appendActivity } from "../src/activity.ts"
import { loadConfig } from "../src/config.ts"
import { journalSentence } from "../src/web/feed.ts"
import { agentRows, renderToday, renderWorking, todayNumbers, workingNow, type ActivityLine } from "../src/web/live.ts"
import { SHOT_HOME, SHOT_HOME_SIZES, SHOT_THEMES } from "../src/web/shot-plan.ts"
import { tmpProject } from "./helpers.ts"

const now = Date.parse("2026-12-14T12:00:00.000Z")

function line(partial: Partial<ActivityLine> & Pick<ActivityLine, "type" | "session" | "role">): ActivityLine {
  return { ts: "2026-12-14T11:59:00.000Z", ...partial }
}

test("working now renders a running row, idle reasons, and text only when enabled", () => {
  const running = [
    line({ type: "start", session: "s1", role: "builder", model: "xai/grok-4.7", ts: "2026-12-14T11:56:48.000Z" }),
    line({ type: "claim", session: "s1", role: "builder", card: "T-1", step: "implement", ts: "2026-12-14T11:57:00.000Z" }),
    line({ type: "tool", session: "s1", role: "builder", tool: "read", target: "index.js", ts: "2026-12-14T11:58:00.000Z" }),
    line({ type: "tool", session: "s1", role: "builder", tool: "edit", target: "index.js", ts: "2026-12-14T11:58:10.000Z" }),
    line({ type: "tool", session: "s1", role: "builder", tool: "edit", target: "index.test.js", ts: "2026-12-14T11:58:20.000Z" }),
    line({ type: "tool", session: "s1", role: "builder", tool: "bash", target: "npm test", ts: "2026-12-14T11:58:40.000Z" }),
    line({ type: "text", session: "s1", role: "builder", text: "Running the suite", ts: "2026-12-14T11:59:00.000Z" }),
    line({ type: "end", session: "s2", role: "reviewer", outcome: "done", ts: "2026-12-14T11:50:00.000Z" }),
  ]
  const titles = { "T-1": "Add a farewell function" }
  const off = renderWorking(workingNow(running, { now, showText: false, titles, waiting: [] }))
  assert.match(off, /builder/)
  assert.match(off, /data-record="T-1"/)
  assert.match(off, /Add a farewell function/)
  assert.doesNotMatch(off, /implement/)
  assert.match(off, /grok-4\.7/)
  assert.match(off, /3m/)
  assert.doesNotMatch(off, /4 steps/)
  assert.doesNotMatch(off, /class="tool/)
  assert.doesNotMatch(off, /read index\.js/)
  assert.doesNotMatch(off, /Running the suite/)
  assert.doesNotMatch(off, /reviewer/)
  const on = renderWorking(workingNow(running, { now, showText: true, titles, waiting: [] }))
  assert.match(on, /Running the suite/)
  const later = renderWorking(workingNow(running, { now: now + 60_000, showText: false, titles, waiting: [] }))
  assert.match(later, /4m/)
  const mixed = renderWorking(workingNow([], {
    now, showText: false, titles, waiting: [
      { role: "reviewer", reason: "waiting: no eligible records" },
      { role: "planner", reason: "waiting: retry at 12:02 UTC" },
    ],
  }))
  assert.match(mixed, /reviewer/)
  assert.match(mixed, /no eligible records/)
  assert.match(mixed, /planner/)
  assert.doesNotMatch(mixed, /Idle/)
  const same = renderWorking(workingNow([], {
    now, showText: false, titles, waiting: [
      { role: "builder", reason: "waiting: no eligible records" },
      { role: "reviewer", reason: "waiting: no eligible records" },
    ],
  }))
  assert.match(same, /Nothing running\./)
  assert.match(same, /no eligible records/)
  assert.match(same, /2 idle: builder, reviewer/)
  assert.equal(same.match(/<p class="work-idle">/g)?.length ?? 0, 0)
  const quiet = renderWorking(workingNow([], { now, showText: false, titles, waiting: [] }))
  assert.match(quiet, /Nothing running\./)
  assert.equal(quiet.match(/work-empty/g)?.length, 1)
  assert.doesNotMatch(quiet, /<button/)
})

test("today strip counts sessions, done cards, failures and tokens", () => {
  const day = "2026-12-14T10:00:00.000Z"
  const numbers = todayNumbers({
    now: new Date(now),
    sessions: 9,
    limit: 20,
    events: [
      { ts: day, type: "advanced", id: "T-1", phase: "done" },
      { ts: day, type: "advanced", id: "T-1", phase: "done" },
      { ts: day, type: "advanced", id: "T-2", phase: "done" },
      { ts: day, type: "advanced", id: "S-1", status: "done" },
      { ts: day, type: "runner_stopped", outcome: "failed" },
      { ts: day, type: "runner_stopped", outcome: "idle" },
      { ts: "2026-12-13T10:00:00.000Z", type: "runner_stopped", outcome: "failed", id: "old" },
    ],
    activity: [
      { ts: day, type: "end", tokens: { input: 400_000, output: 12_000 } },
      { ts: day, type: "end" },
    ],
  })
  assert.equal(numbers.sessions, 9)
  assert.equal(numbers.limit, 20)
  assert.equal(numbers.done, 3)
  assert.equal(numbers.failures, 1)
  assert.equal(numbers.tokens, 412_000)
  const html = renderToday(numbers)
  assert.match(html, /title="9">9<\/span>\/<span title="20">20<\/span>/)
  assert.match(html, /Sessions/)
  assert.match(html, /<progress class="today-bar" value="45" max="100"/)
  assert.match(html, /Done/)
  assert.match(html, /title="412000">412k</)
  const unknown = renderToday(todayNumbers({ now: new Date(now), sessions: 0, limit: 20, events: [], activity: [] }))
  assert.match(unknown, /title="0">0<\/span>\/<span title="20">20<\/span>/)
  assert.match(unknown, /Done/)
  assert.match(unknown, /Failed/)
  assert.doesNotMatch(unknown, /tokens/)
  assert.doesNotMatch(unknown, /cost/)
  assert.doesNotMatch(unknown, /n\/a/)
  const priced = todayNumbers({
    now: new Date(now), sessions: 1, limit: 20, events: [],
    activity: [{ ts: day, type: "end", tokens: { output: 10 }, cost: 0.02 }],
  })
  assert.equal(priced.cost, 0.02)
  const pricedHtml = renderToday(priced)
  assert.match(pricedHtml, /title="10">10<\/span> · \$0\.02/)
  assert.match(pricedHtml, /Spend/)
  const dayEvent = (type: string, extra: Record<string, unknown> = {}) => ({ ts: day, type, role: "planner", ...extra })
  const recovered = todayNumbers({
    now: new Date(now), sessions: 1, limit: 20, activity: [],
    events: [
      dayEvent("runner_stopped", { outcome: "failed", retrying: true }),
      dayEvent("runner_fallback"),
      dayEvent("runner_started", { retry: true }),
    ],
  })
  assert.equal(recovered.failures, 0)
  const exhausted = todayNumbers({
    now: new Date(now), sessions: 1, limit: 20, activity: [],
    events: [
      dayEvent("runner_stopped", { outcome: "failed", retrying: true }),
      dayEvent("runner_fallback"),
      dayEvent("runner_started", { retry: true }),
      dayEvent("runner_stopped", { outcome: "failed", retrying: true }),
    ],
  })
  assert.equal(exhausted.failures, 1)
  assert.match(pricedHtml, /\$0\.02/)
  const started = journalSentence({ ts: day, verb: "runner_started", actor: "Runner", record: "T-1" })
  const released = journalSentence({ ts: day, verb: "lease_released", actor: "builder", record: "T-1", detail: "server_restart" })
  assert.match(started, /started/)
  assert.doesNotMatch(started, /runner_started/)
  assert.match(released, /released/)
  assert.doesNotMatch(released, /lease_released/)
  const suspended = journalSentence({ ts: day, verb: "runner_suspended", actor: "Runner" })
  assert.equal(suspended, "Runner suspended: unknown")
  assert.doesNotMatch(suspended, /until/)
})

test("today strip is four cells and working now merges the same wait", () => {
  const html = renderToday({ sessions: 5, limit: 20, done: 3, failures: 0, tokens: 2_400_000, cost: 1.95, cells: 0 })
  assert.match(html, /class="today-strip"/)
  assert.match(html, /href="#screen=stats"/)
  assert.match(html, /title="5">5<\/span>\/<span title="20">20<\/span>/)
  assert.match(html, /Sessions/)
  assert.match(html, /class="today-bar"/)
  assert.doesNotMatch(html, /today-on/)
  assert.match(html, /Done/)
  assert.match(html, /is-zero/)
  assert.match(html, /title="2400000">2\.4M<\/span> · \$1\.95/)
  assert.match(html, /Spend/)
  assert.equal(html.match(/class="today-k/g)?.length, 4)
  const hot = renderToday({ sessions: 1, limit: 20, done: 0, failures: 2, tokens: null, cost: null, cells: 0 })
  assert.match(hot, /is-hot/)
  assert.match(hot, /—/)
  const work = renderWorking(workingNow([
    line({ type: "start", session: "s1", role: "builder", model: "xai/grok-4.7", ts: "2026-12-14T11:48:00.000Z" }),
    line({ type: "claim", session: "s1", role: "builder", card: "T-4", step: "parse", ts: "2026-12-14T11:48:10.000Z" }),
  ], {
    now, showText: false, titles: { "T-4": "Parse tags" },
    waiting: [
      { role: "builder", reason: "waiting: records need a person (T-1, T-2)" },
      { role: "planner", reason: "waiting: records need a person (T-1, T-2)" },
      { role: "analyst", reason: "waiting: no eligible records" },
      { role: "challenger", reason: "waiting: retry at 12:02 UTC" },
      { role: "critic", reason: "no eligible records" },
    ],
  }))
  assert.match(work, /class="work-live"/)
  assert.match(work, /data-record="T-4"/)
  assert.match(work, /Parse tags/)
  assert.match(work, /grok-4\.7/)
  assert.match(work, /12m/)
  assert.match(work, /planner · waiting for you · T-1, T-2 →/)
  assert.match(work, /href="#screen=needs"/)
  assert.match(work, /<details class="work-idle"/)
  assert.match(work, /3 idle: analyst, challenger, critic/)
  assert.match(work, /analyst — no eligible records/)
  assert.doesNotMatch(work, /<p class="work-idle">analyst/)
  const paused = renderWorking(workingNow([], {
    now, showText: false, titles: {},
    waiting: [
      { role: "builder", reason: "waiting: records need a person (T-1, T-2)" },
      { role: "planner", reason: "waiting: records need a person (T-1, T-2)" },
      { role: "analyst", reason: "no eligible records" },
    ],
  }))
  assert.match(paused, /Nothing running\./)
  assert.match(paused, /builder, planner · waiting for you · T-1, T-2 →/)
  assert.match(paused, /1 idle: analyst/)
})

test("agents drawer lists running roles first without claim time or the global session cap", () => {
  const rows = agentRows([
    { role: "planner", state: { kind: "waiting", detail: "waiting: no eligible records (claimMs 1500)" }, held: null, startsToday: 9, dailyLimit: 20, roleSessions: 1 },
    { role: "builder", model: "xai/grok-4.7", state: { kind: "running", detail: "running (session ses_very_long_identifier_that_wraps) (claimMs 90)" }, held: { id: "T-1", lease: { session: "ses_very_long_identifier_that_wraps" } }, startsToday: 9, dailyLimit: 20, roleSessions: 4 },
  ])
  assert.deepEqual(rows.map((row) => row.role), ["builder", "planner"])
  assert.equal(rows[0]!.session, "ses_very_long_identifier_that_wraps")
  assert.equal(rows[0]!.sessionsToday, 4)
  assert.doesNotMatch(rows[0]!.detail, /claimMs/)
  assert.doesNotMatch(rows[1]!.detail, /claimMs/)
  assert.equal(rows[0]!.sessionsLabel, "4 sessions today")
  assert.doesNotMatch(JSON.stringify(rows), /9\/20/)
  assert.doesNotMatch(JSON.stringify(rows), /Sessions today/)
})

test("home shots cover idle and running at 390 and 1280 in both themes", () => {
  assert.deepEqual([...SHOT_HOME], ["idle", "running"])
  assert.deepEqual(SHOT_HOME_SIZES.map((row) => row.join("x")), ["390x844", "1280x800"])
  assert.equal(SHOT_HOME.length * SHOT_HOME_SIZES.length * SHOT_THEMES.length, 8)
})

test("activity stream and /api/activity are bounded, authenticated and read-only", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const configPath = join(project.dir, ".board/config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8") + "\nobservability:\n  show: [sessions, tools, flow, config]\n")
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  const auth = { authorization: `Bearer ${web.token}`, host: `127.0.0.1:${web.port}` }
  const call = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path, method: "GET", headers: { host: `127.0.0.1:${web.port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    assert.equal(web.write, false)
    assert.equal((await call("/api/activity")).status, 401)
    const at = new Date("2026-12-14T12:00:00.000Z")
    for (let i = 0; i < 205; i++) appendActivity(join(project.dir, ".board"), { session: i < 2 ? "keep" : "s", role: "builder", type: "tool", tool: "read", target: `f${i}` }, new Date(at.getTime() + i * 1000))
    appendActivity(join(project.dir, ".board"), { session: "keep", role: "builder", type: "text", text: "hidden sentence" }, new Date(at.getTime() + 300_000))
    const all = await call("/api/activity", auth)
    assert.equal(all.status, 200)
    const capped = JSON.parse(all.body) as { lines: ActivityLine[]; text: boolean }
    assert.equal(capped.text, false)
    assert.equal(capped.lines.length, 200)
    assert.equal(capped.lines.at(-1)?.target, "f204")
    assert.ok(capped.lines.every((row) => row.type !== "text"))
    const body = await call("/api/activity?session=keep", auth)
    assert.equal(body.status, 200)
    const listed = JSON.parse(body.body) as { lines: ActivityLine[] }
    assert.ok(listed.lines.every((row) => row.session === "keep"))
    assert.ok(listed.lines.every((row) => row.type !== "text"))
    const since = await call(`/api/activity?since=${encodeURIComponent(new Date(at.getTime() + 300_000).toISOString())}&session=keep`, auth)
    const sinceLines = JSON.parse(since.body) as { lines: ActivityLine[] }
    assert.equal(sinceLines.lines.length, 0)
    const events = await new Promise<string>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: web.port, path: "/api/stream", method: "GET", headers: auth }, (res) => {
        let buf = ""
        const timer = setTimeout(() => reject(new Error(`no activity line\n${buf}`)), 15_000)
        res.setEncoding("utf8")
        res.on("data", (chunk) => {
          buf += chunk
          if (buf.includes("npm test")) {
            clearTimeout(timer)
            resolve(buf)
          }
        })
        res.on("error", (err) => { clearTimeout(timer); reject(err) })
      })
      req.on("error", reject)
      req.end()
      setTimeout(() => appendActivity(join(project.dir, ".board"), { session: "live", role: "builder", type: "tool", tool: "bash", target: "npm test" }, new Date()), 50)
    })
    assert.match(events, /event: activity/)
    assert.match(events, /npm test/)
    writeFileSync(configPath, readFileSync(configPath, "utf8").replaceAll("show: [sessions, tools, flow, config]", "show: [sessions, tools, flow, config, text]"))
    assert.equal(loadConfig(join(project.dir, ".board")).observability.show.includes("text"), true)
    const shown = await new Promise<string>((resolve, reject) => {
      const started = Date.now()
      const poll = () => {
        void call("/api/activity?session=keep", auth).then((res) => {
          if (res.body.includes("hidden sentence")) resolve(res.body)
          else if (Date.now() - started > 4000) reject(new Error(res.body))
          else setTimeout(poll, 100)
        }).catch(reject)
      }
      setTimeout(poll, 200)
    })
    assert.match(shown, /hidden sentence/)
  } finally {
    await web.close()
  }
})
