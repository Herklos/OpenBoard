import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"
import { views } from "../src/views.ts"
import { tmpBoard } from "./helpers.ts"
import { todayFacts } from "../src/web/live.ts"
import { homePill } from "../src/web/app/model.ts"
import { needPillKind } from "../src/web/app/needs.ts"
import { formatElapsed, isActive, leaseView, metricText, pageDate, pushLiveEvent, spendText, timelineLine } from "../src/web/app/present.ts"
import { journalSentence } from "../src/web/feed.ts"

const now = new Date("2026-12-15T15:00:00.000Z")

test("a system activity row keeps its verb and target, and a blank row stays blank", () => {
  assert.equal(timelineLine({ sentence: "System", actor: "System", verb: "config_saved", record: "board" }), "Config saved")
  assert.equal(timelineLine({ sentence: "System", actor: "System" }), "")
  assert.equal(timelineLine({ sentence: "filed T-1", verb: "filed", record: "T-1" }), "filed T-1")
  const bare = journalSentence({ ts: "2026-01-01T00:00:00.000Z", verb: "config_saved", actor: "System", record: "board" })
  assert.match(bare, /config_saved/)
  assert.match(bare, /board/)
  assert.notEqual(bare, "System")
  assert.equal(journalSentence({ ts: "2026-01-01T00:00:00.000Z", verb: "ping", actor: "System" }), "ping")
})

test("today facts keep n/a and partial off zero", () => {
  const empty = todayFacts({ now, sessions: 0, limit: 20, events: [], activity: [] })
  assert.equal(empty.tokens, "n/a")
  assert.equal(empty.spend, "n/a")
  assert.equal(empty.failures, 0)
  assert.equal(metricText(empty.tokens), "n/a")
  assert.notEqual(metricText(empty.tokens), "0")

  const partial = todayFacts({
    now, sessions: 2, limit: 20, events: [],
    activity: [
      { ts: now.toISOString(), type: "end", tokens: { input: 10 }, cost: 1 },
      { ts: now.toISOString(), type: "end" },
    ],
  })
  assert.equal(partial.tokens, "partial")
  assert.equal(partial.spend, "partial")
  assert.match(partial.tokensReason, /every session/)

  const known = todayFacts({
    now, sessions: 1, limit: 20,
    events: [{ ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "step limit" }],
    activity: [{ ts: now.toISOString(), type: "end", tokens: { input: 10, output: 2 }, cost: 0.2 }],
  })
  assert.equal(known.tokens, 12)
  assert.equal(known.spend, 0.2)
  assert.equal(known.failures, 1)
  assert.equal(known.failureNote, "step limit")

  const quota = todayFacts({
    now, sessions: 1, limit: 20,
    events: [{ ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "You exceeded your current quota", causeKind: "quota" }],
    activity: [],
  })
  assert.equal(quota.failures, 0)
  assert.equal(quota.failureNote, "")
  const mixed = todayFacts({
    now, sessions: 2, limit: 20,
    events: [
      { ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "You exceeded your current quota", causeKind: "quota" },
      { ts: now.toISOString(), type: "runner_stopped", outcome: "failed", cause: "step limit" },
    ],
    activity: [],
  })
  assert.equal(mixed.failures, 1)
  assert.equal(mixed.failureNote, "step limit")
  assert.equal(spendText(known).value, "$0.20")
  assert.match(spendText(known).sub, /12/)
  assert.equal(spendText(partial).value, "partial")
})

test("lease bar warns under a quarter left and elapsed stays clock text", () => {
  const start = now.getTime() - 80_000
  const end = now.getTime() + 20_000
  const low = leaseView(new Date(start).toISOString(), new Date(end).toISOString(), now.getTime())
  assert.equal(low.warn, true)
  assert.match(low.left, /left/)
  const high = leaseView(new Date(now.getTime() - 10_000).toISOString(), new Date(now.getTime() + 90_000).toISOString(), now.getTime())
  assert.equal(high.warn, false)
  assert.equal(leaseView(undefined, undefined, now.getTime()).left, "no lease")
  assert.equal(formatElapsed(64_000), "1 min")
  assert.match(pageDate(now), /15 December/)
})

test("live events append without polling and idle roles stay separate", () => {
  const agents = [{ role: "builder", state: "running", session: "s", why: "Working: step 1 of at most 30.", recentEvents: [] as { seq: number; t: string; verb: string; session?: string }[] }]
  const once = pushLiveEvent(agents, { seq: 4, t: now.toISOString(), verb: "Ran", target: "npm test", session: "s" })
  const twice = pushLiveEvent(once, { seq: 4, t: now.toISOString(), verb: "Ran", session: "s" })
  assert.equal(twice[0]!.recentEvents.length, 1)
  assert.equal(twice[0]!.recentEvents[0]!.target, "npm test")
  const full = [1, 2, 3, 4, 5].reduce((rows, seq) => pushLiveEvent(rows, { seq, t: now.toISOString(), verb: "Read", session: "s" }), agents)
  assert.deepEqual(full[0]!.recentEvents.map((row) => row.seq), [2, 3, 4, 5])
  assert.equal(isActive({ state: "running", why: "Working: step 1 of at most 30." }), true)
  assert.equal(isActive({ state: "idle", why: "Waiting for you: T-1 needs a decision." }), true)
  assert.equal(isActive({ state: "idle", why: "Idle: no claimable work." }), false)
})

test("home need pills follow the item, including a blocked item and a question", () => {
  const blocked = { id: "T-5", decision: "blocked: no remote font", requeueable: true, seen: { phase: "held" }, gate: false }
  const question = { id: "T-4", kind: "task", decision: "which weight?", requeueable: true, seen: { phase: "awaiting_approval" }, gate: false }
  const decision = { id: "D-1", kind: "decision", gate: true, seen: { phase: "awaiting_approval" } }
  const approval = { id: "S-1", kind: "spec_row", gate: true, seen: { phase: "awaiting_approval" } }
  assert.equal(homePill(blocked), "blocked")
  assert.equal(needPillKind(blocked), "blocked")
  assert.equal(homePill(question), "waiting")
  assert.equal(needPillKind(question), "question")
  assert.equal(homePill(decision), "decision")
  assert.equal(needPillKind(decision), "decision")
  assert.equal(homePill(approval), "approval")
  assert.equal(needPillKind(approval), "approval")
  assert.notEqual(homePill({ id: "X" }), "approval")
  assert.notEqual(needPillKind({ id: "X" }), "approval")
})

test("home keeps health, next up and the latest handoff from the snapshot", async () => {
  const storage = new Map<string, string>()
  Object.assign(globalThis, {
    location: { hash: "#t=token", pathname: "/next", search: "" },
    history: { replaceState() {} },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } },
    window: { addEventListener() {}, clearTimeout() {}, setTimeout() { return 0 } },
  })
  const health = { tag: "At risk", checks: [{ id: "blocked", label: "Blocked", state: "warn", sentence: "Blocked or held: T-1." }] }
  const nextUp = { items: [{ id: "T-2", title: "Next", role: "builder", reason: "next in claim order" }] }
  const handoff = { id: "T-1", title: "Parse", role: "builder", at: now.toISOString(), text: "left a note" }
  globalThis.fetch = (async (input: string | URL) => {
    const path = String(input)
    const body = path.startsWith("/api/snapshot") ? {
      seq: 1, journal: "live", runner: { state: "on", why: "on" },
      views: { domains: { items: [] }, home: {}, needs: { items: [], latestHandoff: handoff }, agents: { roles: [] }, health, nextUp, todayFacts: { sessions: 1, limit: 20, done: 0, failures: 0, failureNote: "", spend: "n/a", spendReason: "not reported", tokens: "n/a", tokensReason: "not reported" } },
    } : path.startsWith("/api/agents") ? { agents: [] } : path.startsWith("/api/inbox") ? { items: [] } : { domains: [] }
    return new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
  const data = await import("../src/web/app/data.ts")
  data.boot()
  await data.refresh()
  assert.equal(data.home.value.health?.tag, "At risk")
  assert.equal(data.home.value.nextUp?.items?.[0]?.reason, "next in claim order")
  assert.equal(data.home.value.latestHandoff?.text, "left a note")
  assert.equal(data.home.value.todayFacts?.tokens, "n/a")
})

test("a today count over 999 renders compact with the exact value in title", async () => {
  const doc = installDom()
  const outfile = join(mkdtempSync(join(tmpdir(), "ob-home-")), "home.mjs")
  await build({
    stdin: {
      contents: `export { render, h } from "preact"
export { HomeScreen } from "./src/web/app/home.tsx"
export { home, liveAgents, needs, activityEvents } from "./src/web/app/data.ts"`,
      resolveDir: new URL("..", import.meta.url).pathname,
      sourcefile: "home-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile,
    jsx: "automatic",
    jsxImportSource: "preact",
  })
  const ui = await import(outfile)
  ui.home.value = {
    todayFacts: {
      sessions: 1500, limit: 2000, done: 1200, failures: 1000,
      failureNote: "", spend: "n/a", spendReason: "not reported", tokens: "n/a", tokensReason: "not reported",
    },
  }
  ui.liveAgents.value = []
  ui.needs.value = { items: [] }
  ui.activityEvents.value = []
  const root = doc.createElement("div")
  doc.body.appendChild(root)
  ui.render(ui.h(ui.HomeScreen, null), root)
  try {
    const metric = (name: string) => root.querySelector(`[data-metric="${name}"]`)
    const titled = (name: string) => [...metric(name).querySelectorAll("[title]")].map((node) => ({
      title: node.getAttribute("title"),
      text: node.textContent,
    }))
    const sessions = metric("sessions").querySelector("b")
    assert.equal(sessions.textContent, "1.5k / 2k")
    assert.equal(sessions.childNodes.length, 1)
    assert.equal(sessions.childNodes[0].nodeType, 3)
    assert.deepEqual(titled("done"), [{ title: "1200", text: "1.2k" }])
    assert.deepEqual(titled("failed"), [{ title: "1000", text: "1k" }])
    ui.home.value = {
      todayFacts: {
        sessions: 2, limit: 20, done: 0, failures: 0,
        failureNote: "", spend: "n/a", spendReason: "not reported", tokens: "n/a", tokensReason: "not reported",
      },
    }
    ui.render(ui.h(ui.HomeScreen, null), root)
    const plain = metric("sessions").querySelector("b")
    assert.equal(plain.textContent, "2 / 20")
    assert.equal(plain.childNodes.length, 1)
    assert.equal(plain.childNodes[0].nodeType, 3)
  } finally {
    ui.render(null, root)
  }
})

test("activity hides Mostly when no agent worked and does not show raw system events", async () => {
  const doc = installDom()
  const g = globalThis as unknown as { location: { hash: string; pathname: string; search: string }; fetch: (path: string) => Promise<{ ok: boolean; text: () => Promise<string> }> }
  g.location = { hash: "#/activity", pathname: "/", search: "" }
  const now = new Date("2026-12-10T12:00:00.000Z")
  const ts = "2026-12-10T11:00:00.000Z"
  const base = tmpBoard(() => now)
  const body = views({
    records: [],
    history: () => undefined,
    events: [
      { ts, type: "filed", data: { id: "T-1", title: "Note", by: { role: "owner" }, via: "web" } },
      { ts, type: "agents_changed", data: { files: ["builder.md"] } },
      { ts, type: "config_reloaded", data: { changed: ["roles"] } },
      { ts, type: "settings_saved", data: {} },
      { ts, type: "runner_started", data: {} },
    ],
    runner: base.board.runner,
    config: base.board.config,
  }, {
    now,
    view: "activity",
    activity: [
      { ts, session: "s1", role: "owner", type: "end" },
      { ts, session: "s2", role: "owner", type: "end" },
    ],
  }).activity
  g.fetch = async () => ({ ok: true, text: async () => JSON.stringify(body) })
  const outfile = join(mkdtempSync(join(tmpdir(), "ob-activity-")), "activity.mjs")
  await build({
    stdin: {
      contents: `export { render, h } from "preact"
export { ActivityScreen } from "./src/web/app/activity.tsx"
export { connected } from "./src/web/app/data.ts"`,
      resolveDir: new URL("..", import.meta.url).pathname,
      sourcefile: "activity-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile,
    jsx: "automatic",
    jsxImportSource: "preact",
  })
  const ui = await import(outfile)
  ui.connected.value = true
  const root = doc.createElement("div")
  doc.body.appendChild(root)
  ui.render(ui.h(ui.ActivityScreen, null), root)
  try {
    let text = ""
    for (let i = 0; i < 20 && !text.includes("Activity"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      text = root.textContent
    }
    assert.equal(/Mostly/.test(text), false, text)
    assert.equal(text.includes("agents_changed"), false, text)
    assert.equal(text.includes("config_reloaded"), false, text)
    assert.equal(text.includes("settings_saved"), false, text)
    assert.equal(text.includes("runner_started"), false, text)
    assert.match(text, /OpenBoard refreshed the agents/)
    assert.match(text, /OpenBoard reloaded the config/)
    assert.match(text, /OpenBoard saved settings/)
    assert.match(text, /OpenBoard updated the runner/)
  } finally {
    ui.render(null, root)
  }
})

test("a merged runner or edit row with no tools has no events control", async () => {
  const doc = installDom()
  const g = globalThis as unknown as { location: { hash: string; pathname: string; search: string }; fetch: (path: string) => Promise<{ ok: boolean; text: () => Promise<string> }> }
  g.location = { hash: "#/activity", pathname: "/", search: "" }
  const row = {
    ts: "2026-12-10T11:00:00.000Z",
    day: "2026-12-10",
    clock: "11:00",
    card: "T-1",
    actor: "builder",
    who: { kind: "agent", name: "builder" },
  }
  g.fetch = async () => ({
    ok: true,
    text: async () => JSON.stringify({
      range: "24h",
      filter: "all",
      problems: 0,
      summary: { sessions: 0, cardsDone: 0, mostActiveRole: null, perHour: [], cardsAdvanced: 0, waitingOnYou: 0, costUsd: 0 },
      days: [{ day: "2026-12-10", items: 2, costUsd: 0 }],
      rows: [
        { ...row, kind: "runner", summary: "quiet", eventCount: 3, events: 3 },
        { ...row, ts: "2026-12-10T10:00:00.000Z", clock: "10:00", kind: "edit", summary: "updated", verb: "updated", eventCount: 2, events: 2, updates: 2 },
      ],
    }),
  })
  const outfile = join(mkdtempSync(join(tmpdir(), "ob-activity-")), "activity.mjs")
  await build({
    stdin: {
      contents: `export { render, h } from "preact"
export { ActivityScreen } from "./src/web/app/activity.tsx"
export { connected } from "./src/web/app/data.ts"`,
      resolveDir: new URL("..", import.meta.url).pathname,
      sourcefile: "activity-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile,
    jsx: "automatic",
    jsxImportSource: "preact",
  })
  const ui = await import(outfile)
  ui.connected.value = true
  const root = doc.createElement("div")
  doc.body.appendChild(root)
  ui.render(ui.h(ui.ActivityScreen, null), root)
  try {
    let text = ""
    for (let i = 0; i < 20 && !text.includes("quiet"); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      text = root.textContent
    }
    assert.match(text, /quiet/)
    assert.equal(text.includes("3 events"), false, text)
    assert.equal(text.includes("2 events"), false, text)
    assert.equal(root.querySelectorAll("button").some((node) => /events/.test(node.textContent)), false)
  } finally {
    ui.render(null, root)
  }
})

type Mini = {
  nodeType: number
  nodeName: string
  parentNode: Mini | null
  childNodes: Mini[]
  attributes: Map<string, string>
  listeners: Map<string, ((event: Record<string, unknown>) => void)[]>
  style: { cssText: string }
  textContent: string
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  hasAttribute: (name: string) => boolean
  removeAttribute: (name: string) => void
  appendChild: (child: Mini) => Mini
  insertBefore: (child: Mini, ref: Mini | null) => Mini
  removeChild: (child: Mini) => Mini
  addEventListener: (name: string, fn: (event: Record<string, unknown>) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  querySelector: (sel: string) => Mini | null
  querySelectorAll: (sel: string) => Mini[]
}

function installDom() {
  function link(parent: Mini): void {
    let prev: Mini | null = null
    for (const child of parent.childNodes) {
      child.parentNode = parent
      ;(child as Mini & { previousSibling: Mini | null; nextSibling: Mini | null }).previousSibling = prev
      ;(child as Mini & { nextSibling: Mini | null }).nextSibling = null
      if (prev) (prev as Mini & { nextSibling: Mini | null }).nextSibling = child
      prev = child
    }
  }
  const match = (node: Mini, sel: string) => {
    const one = sel.trim()
    const attr = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(one)
    if (!attr) return node.nodeName === one.toUpperCase()
    return attr[2] === undefined ? node.hasAttribute(attr[1]!) : node.getAttribute(attr[1]!) === attr[2]
  }
  function make(doc: { createTextNode: (data: string) => Mini }, name: string, type = 1): Mini {
    const node = {
      nodeType: type, nodeName: type === 3 ? "#text" : name.toUpperCase(), parentNode: null as Mini | null, childNodes: [] as Mini[],
      attributes: new Map<string, string>(), listeners: new Map<string, ((event: Record<string, unknown>) => void)[]>(),
      style: { cssText: "" }, data: "",
    } as Mini & { data?: string }
    const textOf = (current: Mini & { data?: string }): string => current.nodeType === 3 ? current.data ?? "" : current.childNodes.map((child) => textOf(child as Mini & { data?: string })).join("")
    Object.defineProperty(node, "textContent", {
      get() { return textOf(node) },
      set(value: string) { node.childNodes = []; if (value) node.appendChild(doc.createTextNode(value)) },
    })
    node.setAttribute = (attr, value) => { node.attributes.set(attr, String(value)) }
    node.getAttribute = (attr) => node.attributes.get(attr) ?? null
    node.hasAttribute = (attr) => node.attributes.has(attr)
    node.removeAttribute = (attr) => { node.attributes.delete(attr) }
    node.appendChild = (child) => { if (child.parentNode) child.parentNode.removeChild(child); node.childNodes.push(child); link(node); return child }
    node.insertBefore = (child, ref) => {
      if (child.parentNode) child.parentNode.removeChild(child)
      const index = ref ? node.childNodes.indexOf(ref) : -1
      if (index < 0) node.childNodes.push(child)
      else node.childNodes.splice(index, 0, child)
      link(node)
      return child
    }
    node.removeChild = (child) => { node.childNodes = node.childNodes.filter((item) => item !== child); child.parentNode = null; link(node); return child }
    node.addEventListener = () => {}
    node.removeEventListener = () => {}
    node.querySelectorAll = (sel) => {
      const found: Mini[] = []
      const walk = (current: Mini) => {
        if (current !== node && current.nodeType === 1 && match(current, sel)) found.push(current)
        for (const child of current.childNodes) walk(child)
      }
      walk(node)
      return found
    }
    node.querySelector = (sel) => node.querySelectorAll(sel)[0] ?? null
    return node
  }
  const doc = {} as Mini & { body: Mini; createElement: (name: string) => Mini; createElementNS: (ns: string, name: string) => Mini; createTextNode: (data: string) => Mini }
  Object.assign(doc, make(doc, "document", 9))
  doc.createElement = (name) => make(doc, name)
  doc.createElementNS = (_ns, name) => make(doc, name)
  doc.createTextNode = (data) => { const node = make(doc, "#text", 3) as Mini & { data?: string }; node.data = data; return node }
  doc.body = doc.createElement("body")
  const g = globalThis as unknown as { document: typeof doc; HTMLElement: typeof Object; Node: typeof Object; window: typeof doc; requestAnimationFrame: (fn: () => void) => number; cancelAnimationFrame: (id: number) => void }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Node = class Node {}
  g.window = doc
  g.requestAnimationFrame = (fn) => setTimeout(fn, 0) as unknown as number
  g.cancelAnimationFrame = (id) => clearTimeout(id)
  return doc
}
