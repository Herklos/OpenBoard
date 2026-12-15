import assert from "node:assert/strict"
import { test } from "node:test"
import { cycleSearchGroup, contextHash, searchHits, searchTabs, snippetParts } from "../src/web/app/model.ts"

const cards = [{ id: "T-12", title: "Bound retries", state: "Done" }]
const agents = [{ id: "builder", title: "builder", meta: "Idle · last session 2 h ago" }]
const events = [{ id: "e1", title: "T-1 · Ran npm run build", group: "events" as const, record: "T-1", role: "builder", at: "2026-12-15T17:20:00.000Z" }]
const notes = [{ id: "n1", title: "How the build works", author: "planner", date: "2026-12-05", text: "see <b>zeta</b> before tests" }]
const handoffs = [{ id: "T-1", role: "planner", at: "2026-12-15T17:24:00.000Z", text: "queued after the zeta build" }]

test("search lists notes and handoffs and hides an empty group", () => {
  const found = searchHits("zeta", cards, agents, events, notes, handoffs)
  const note = found.hits.find((hit) => hit.group === "notes")
  const handoff = found.hits.find((hit) => hit.kind === "handoff")
  assert.equal(note?.title, "How the build works")
  assert.equal(note?.meta, "Note · planner · 2026-12-05")
  assert.equal(handoff?.title, "Handoff on T-1")
  assert.equal(handoff?.meta, "Handoff · planner · 17:24")
  assert.equal(handoff?.group, "events")
  assert.equal(found.hits.some((hit) => hit.group === "cards"), false)
  const tabs = searchTabs(found.hits).map((tab) => tab.label)
  assert.equal(tabs.includes("All"), true)
  assert.equal(tabs.some((label) => label.startsWith("Notes ")), true)
  assert.equal(tabs.some((label) => label.startsWith("Events and handoffs ")), true)
  assert.equal(tabs.some((label) => label.startsWith("Cards ")), false)
  assert.equal(cycleSearchGroup("all", searchTabs(found.hits), false), "events")
  assert.equal(cycleSearchGroup("notes", searchTabs(found.hits), false), "all")
  assert.equal(cycleSearchGroup("all", searchTabs(found.hits), true), "notes")
  const miss = searchHits("nope", cards, agents, events, notes, handoffs)
  assert.equal(miss.create, "Create task “nope”")
})

test("a handoff stays one events row whether it is an event or a handoff hit", () => {
  const line = [{ id: "e9", title: "T-9 · left a handoff", group: "events" as const, record: "T-9", role: "builder" }]
  const note = [{ id: "T-9", role: "builder", at: "2026-12-15T17:24:00.000Z", text: "parser still open" }]
  const fromEvent = searchHits("handoff", [], [], line, [], [])
  assert.equal(fromEvent.hits.length, 1)
  assert.equal(fromEvent.hits[0]?.group, "events")
  assert.equal(fromEvent.hits[0]?.record, "T-9")
  const fromHandoff = searchHits("parser", [], [], [], [], note)
  assert.equal(fromHandoff.hits.length, 1)
  assert.equal(fromHandoff.hits[0]?.record, "T-9")
  assert.equal(fromHandoff.hits[0]?.kind, "handoff")
  const both = searchHits("handoff", [], [], line, [], note)
  assert.equal(both.hits.length, 1)
  assert.equal(both.hits[0]?.record, "T-9")
  assert.equal(both.hits[0]?.kind, "handoff")
  const other = searchHits("handoff", [], [], [{ id: "e2", title: "T-2 · left a handoff", group: "events", record: "T-2" }], [], note)
  assert.deepEqual(other.hits.map((hit) => hit.record).sort(), ["T-2", "T-9"])
})

test("search mark text keeps raw characters for the renderer to escape", () => {
  const parts = snippetParts("see <b>zeta</b> before tests", "<b>zeta</b>")
  assert.equal(parts.find((part) => part.mark)?.text, "<b>zeta</b>")
})

test("Go to Context uses the Context tab, or the General domain", () => {
  const general = { name: "general", scope: "global", screens: [{ id: "home", title: "Home" }] }
  assert.equal(contextHash([general]), "#domain=general&dscreen=home")
  assert.equal(contextHash([{ ...general, screens: [...general.screens, { id: "context", title: "Context" }] }]), "#domain=general&dscreen=context")
})
