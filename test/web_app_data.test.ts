import assert from "node:assert/strict"
import { test } from "node:test"
import { searchHits } from "../src/web/app/model.ts"

const storage = new Map<string, string>()
const listeners = new Map<string, () => void>()

Object.assign(globalThis, {
  location: { hash: "#t=token", pathname: "/", search: "" },
  history: { replaceState() {} },
  sessionStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
  },
  window: {
    addEventListener: (name: string, fn: () => void) => { listeners.set(name, fn) },
    clearTimeout() {},
    setTimeout() { return 0 },
  },
})

let snap = {
  seq: 1,
  journal: "live",
  runner: { state: "on", why: "" },
  views: {
    domains: { items: [] as unknown[] },
    home: { today: "3 done", work: "building" },
    needs: { items: [{ id: "a" }, { id: "b" }] },
    board: { columns: [{ cards: [{ id: "T-9", title: "Ledger" }] }] },
    activity: { events: [{ record: "T-9", title: "left a handoff" }] },
    agents: { roles: [{ role: "builder", state: { kind: "running" }, held: { id: "T-9" } }, { role: "reviewer", state: { kind: "waiting" } }] },
  },
}
const pulse = { domains: [{ name: "engineering", waiting: 1 }] }
let inbox: { items: { state?: string; targetId?: string }[] } = { items: [] }

globalThis.fetch = (async (input: string | URL) => {
  const path = String(input)
  const body = path.startsWith("/api/snapshot") ? snap
    : path.startsWith("/api/record/") ? { id: "T-9", title: "Ledger drawer title" }
    : path.startsWith("/api/inbox") ? inbox
    : path.startsWith("/api/pulse") ? pulse
    : path.startsWith("/api/home") ? snap.views.home
    : path.startsWith("/api/agents") ? snap.views.agents
    : null
  if (!body) return new Response(null, { status: 404 })
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}) as typeof fetch

const data = await import("../src/web/app/data.ts")

test("home, needs and agents signals follow the views", async () => {
  data.boot()
  await data.refresh()
  assert.deepEqual(data.home.value, { today: "3 done", work: "building", pulse })
  assert.deepEqual(data.needs.value, snap.views.needs)
  assert.deepEqual(data.agents.value, snap.views.agents)
  assert.equal(data.needsCount.value, 2)
  assert.equal(data.agentRunning.value, true)
  assert.equal(data.writeMode.value, false)
  assert.equal(data.agentHits.value.find((row) => row.id === "builder")?.record, "T-9")
  const fromActivity = searchHits("handoff", [], [], data.eventHits.value, [], data.home.value.latestHandoff ? [data.home.value.latestHandoff] : [])
  assert.equal(fromActivity.hits.filter((hit) => hit.group === "events").length, 1)
  assert.equal(fromActivity.hits.find((hit) => hit.group === "events")?.record, "T-9")

  snap = {
    ...snap,
    seq: 2,
    views: {
      domains: { items: [] },
      home: { today: "0", work: "" },
      needs: { items: [] },
      agents: { roles: [{ state: { kind: "waiting" } }] },
    },
  }
  listeners.get("hashchange")?.()
  await data.refresh()
  assert.equal(data.needsCount.value, 0)
  assert.equal(data.agentRunning.value, false)
  assert.equal(data.home.value.today, "0")
  assert.deepEqual(data.agents.value.roles, [{ state: { kind: "waiting" } }])
})

test("postAction skips the snapshot refresh when asked to hold it", async () => {
  const calls: string[] = []
  const previous = globalThis.fetch
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    calls.push(`${init?.method ?? "GET"} ${path}`)
    if (path === "/api/action") return new Response(JSON.stringify({ queued: "q1" }), { status: 202, headers: { "content-type": "application/json" } })
    return previous(input, init)
  }) as typeof fetch
  try {
    const held = await data.postAction({ action: "approve", id: "T-1" }, { refresh: false })
    assert.equal(held.status, 202)
    assert.equal(calls.some((row) => row.includes("/api/snapshot")), false)
    await data.postAction({ action: "approve", id: "T-1" })
    assert.equal(calls.some((row) => row.startsWith("GET /api/snapshot")), true)
  } finally {
    globalThis.fetch = previous
  }
})

test("loadRecord reads GET /api/record/:id", async () => {
  const record = await data.loadRecord("T-9")
  assert.equal(record?.title, "Ledger drawer title")
})

test("needs count skips a row that has a queued inbox action", async () => {
  snap = {
    ...snap,
    seq: 3,
    views: {
      domains: { items: [] },
      home: { today: "1", work: "" },
      needs: { items: [{ id: "a" }, { id: "b" }] },
      agents: { roles: [] },
    },
  }
  inbox = { items: [{ state: "queued", targetId: "a" }, { state: "refused", targetId: "b" }] }
  await data.refresh()
  assert.equal(data.needsCount.value, 1)
})

test("a domain screen keeps the statuses the records view filters on", async () => {
  snap = {
    ...snap,
    seq: 4,
    views: {
      domains: { items: [{ name: "engineering", title: "Engineering", screens: [{ id: "reviews", title: "Reviews", statuses: ["open"] }] }] },
      home: { today: "1", work: "" },
      needs: { items: [] },
      agents: { roles: [] },
    },
  }
  await data.refresh()
  assert.deepEqual(data.domains.value[0]?.screens.find((screen) => screen.id === "reviews")?.statuses, ["open"])
})
