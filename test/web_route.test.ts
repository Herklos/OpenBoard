import assert from "node:assert/strict"
import { test } from "node:test"
import { canonicalHash, resolveRoute, takeHashToken, type RouteCurrent, type RouteRow } from "../src/web/app/route.ts"

const rows: RouteRow[] = [
  { name: "general", scope: "global", screens: [{ id: "home", title: "Home", builtin: "home" }] },
  {
    name: "engineering",
    defaultNew: "task",
    screens: [
      { id: "home", title: "Home", builtin: "home" },
      { id: "board", title: "Board", builtin: "board", kind: "task" },
    ],
  },
]

const board: RouteCurrent = { key: "board", domain: "engineering" }

test("an overlay hash keeps the current board when the default screen is Home", () => {
  for (const hash of ["record=S-1", "#card=S-1"]) {
    const route = resolveRoute(hash, rows, board)
    assert.equal(route.key, "board")
    assert.equal(route.domain, "engineering")
    assert.equal(route.name, "Board")
    assert.equal(route.newKind, "task")
  }
})

test("a card on a domain screen stays that screen", () => {
  const route = resolveRoute("domain=engineering&dscreen=board&card=S-1", rows, { key: "home", domain: "" })
  assert.equal(route.key, "board")
  assert.equal(route.name, "Board")
  assert.equal(route.domain, "engineering")
  assert.equal(route.newKind, "task")
})

test("a card on a global screen stays that screen", () => {
  const route = resolveRoute("screen=activity&card=X", rows, board)
  assert.equal(route.key, "activity")
  assert.equal(route.name, "Activity")
  assert.equal(route.newKind, "")
})

test("a cold overlay-only hash with no current route is Board, never Home", () => {
  for (const hash of ["#card=S-1", "record=S-1"]) {
    const route = resolveRoute(hash, rows, null)
    assert.equal(route.key, "board")
    assert.equal(route.name, "Board")
    assert.notEqual(route.key, "home")
    assert.equal(route.newKind, "task")
  }
})

test("an empty hash is Home", () => {
  const route = resolveRoute("", rows, board)
  assert.equal(route.key, "home")
  assert.equal(route.name, "Home")
  assert.equal(route.domain, "engineering")
  assert.equal(route.newKind, "")
})

test("the same hash and rows resolve the same route twice", () => {
  const hash = "domain=engineering&dscreen=board&card=S-1"
  const once = resolveRoute(hash, rows, board)
  const twice = resolveRoute(hash, rows, { key: once.key, domain: once.domain })
  assert.deepEqual(twice, once)
  assert.deepEqual(resolveRoute("record=S-1", rows, board), resolveRoute("record=S-1", rows, { key: once.key, domain: once.domain }))
})

test("screen=home inside a domain keeps that domain", () => {
  const route = resolveRoute("screen=home&domain=engineering", rows, { key: "activity", domain: "general" })
  assert.equal(route.key, "home")
  assert.equal(route.domain, "engineering")
  assert.equal(route.newKind, "")
})

const realRows: RouteRow[] = [
  { name: "general", scope: "global", screens: [{ id: "home", title: "Home", builtin: "home" }, { id: "context", title: "Context", builtin: "context" }] },
  { name: "product", screens: [{ id: "home", title: "Home", builtin: "home" }, { id: "ideas", title: "Ideas" }] },
  { name: "engineering", defaultNew: "task", screens: [{ id: "board", title: "Board", builtin: "board", kind: "task" }, { id: "tasks", title: "Tasks" }] },
  { name: "projects", screens: [{ id: "roadmap", title: "Roadmap" }] },
]

test("an unknown domain resolves to Board, never Home", () => {
  const route = resolveRoute("domain=missing", realRows, null)
  assert.equal(route.key, "board")
  assert.equal(route.name, "Board")
  assert.equal(route.newKind, "task")
  assert.notEqual(route.key, "home")
})

test("an unknown screen resolves to Board, never Home", () => {
  const route = resolveRoute("domain=projects&dscreen=nope", realRows, { key: "home", domain: "general" })
  assert.equal(route.key, "board")
  assert.equal(route.name, "Board")
  assert.notEqual(route.key, "home")
})

test("an empty hash opens Home", () => {
  const route = resolveRoute("", realRows, null)
  assert.equal(route.key, "home")
  assert.equal(route.name, "Home")
  assert.equal(route.domain, "engineering")
})

test("screen=home still resolves Home", () => {
  const route = resolveRoute("#screen=home", realRows, null)
  assert.equal(route.key, "home")
  assert.equal(route.name, "Home")
})

test("a direct Context hash opens Product Context", () => {
  const route = resolveRoute("domain=general&dscreen=context", realRows, null)
  assert.equal(route.key, "product:context")
  assert.equal(route.name, "Product")
  assert.equal(route.newKind, "idea")
  assert.equal(route.domain, "general")
})

test("every new hash route resolves to its surface", () => {
  const cases: [string, string, string, string][] = [
    ["#/product/signals", "product:signals", "Product", "idea"],
    ["#/product/decisions", "product:decisions", "Product", "decision"],
    ["#/product/context", "product:context", "Product", "idea"],
    ["#/board", "board", "Board", "task"],
    ["#/board/roadmap", "board:roadmap", "Board", "epic"],
    ["#/needs", "needs", "Needs me", ""],
    ["#/stats", "stats", "Stats", ""],
    ["#/activity", "activity", "Activity", ""],
    ["#/agents", "agents", "Agents", ""],
    ["#/settings", "settings", "Settings", ""],
    ["#/", "home", "Home", ""],
  ]
  for (const [hash, key, name, newKind] of cases) {
    const route = resolveRoute(hash, realRows, board)
    assert.equal(route.key, key, hash)
    assert.equal(route.name, name, hash)
    assert.equal(route.newKind, newKind, hash)
  }
})

test("old hashes map onto the new routes", () => {
  const cases: [string, string][] = [
    ["#domain=general&dscreen=context", "product:context"],
    ["domain=product&dscreen=context", "product:context"],
    ["#domain=engineering&dscreen=board", "board"],
    ["domain=engineering&dscreen=tasks", "board"],
    ["#domain=engineering&dscreen=specs", "board"],
    ["domain=engineering&dscreen=reviews", "board"],
    ["#screen=needs", "needs"],
    ["screen=stats", "stats"],
    ["#screen=activity", "activity"],
    ["screen=agents", "agents"],
    ["#screen=states", "states"],
  ]
  for (const [hash, key] of cases) {
    assert.equal(resolveRoute(hash, realRows, null).key, key, hash)
  }
})

test("a card on a new path keeps that path", () => {
  const route = resolveRoute("#/product/decisions&card=D-1", realRows, { key: "home", domain: "" })
  assert.equal(route.key, "product:decisions")
  assert.equal(route.newKind, "decision")
})

test("a path-first hash keeps the path and yields the token", () => {
  for (const hash of ["#/product/context&t=TOKEN", "#/product/context?t=TOKEN"]) {
    const taken = takeHashToken(hash)
    assert.equal(taken.token, "TOKEN", hash)
    assert.equal(taken.hash, "#/product/context", hash)
    assert.equal(resolveRoute(taken.hash, realRows, null).key, "product:context", hash)
  }
  assert.deepEqual(takeHashToken("#/product/context&token=TOKEN&card=D-1"), { token: "TOKEN", hash: "#/product/context&card=D-1" })
  assert.deepEqual(takeHashToken("#t=TOKEN&screen=home"), { token: "TOKEN", hash: "#screen=home" })
  assert.deepEqual(takeHashToken("#t=TOKEN"), { token: "TOKEN", hash: "" })
  assert.deepEqual(takeHashToken("#/product/context"), { token: "", hash: "#/product/context" })
})

test("an unknown path resolves to Board, never Home", () => {
  const route = resolveRoute("#/nope", realRows, null)
  assert.equal(route.key, "board")
  assert.notEqual(route.key, "home")
})

test("canonical hashes keep overlay and view params", () => {
  assert.equal(canonicalHash("domain=engineering&dscreen=tasks&card=T-1", "board"), "#/board&card=T-1")
  assert.equal(canonicalHash("#domain=general&dscreen=context", "product:context"), "#/product/context")
  assert.equal(canonicalHash("#screen=stats&since=30d", "stats"), "#/stats&since=30d")
  assert.equal(canonicalHash("#screen=activity&range=7d&filter=all", "activity"), "#/activity&range=7d&filter=all")
  assert.equal(canonicalHash("", "home"), "#/")
  assert.equal(canonicalHash("#screen=states", "states"), "#screen=states")
  assert.equal(canonicalHash("#/board&card=S-1", "board"), "#/board&card=S-1")
})
