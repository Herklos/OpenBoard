import assert from "node:assert/strict"
import { test } from "node:test"
import { resolveRoute, type RouteCurrent, type RouteRow } from "../src/web/app/route.ts"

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

const board: RouteCurrent = { key: "domain:engineering:board", domain: "engineering" }

test("an overlay hash keeps the current board when the default screen is Home", () => {
  for (const hash of ["record=S-1", "#card=S-1"]) {
    const route = resolveRoute(hash, rows, board)
    assert.equal(route.key, "domain:engineering:board")
    assert.equal(route.domain, "engineering")
    assert.equal(route.name, "Board")
  }
})

test("a card on a domain screen stays that screen", () => {
  const route = resolveRoute("domain=engineering&dscreen=board&card=S-1", rows, { key: "home", domain: "" })
  assert.equal(route.key, "domain:engineering:board")
  assert.equal(route.name, "Board")
  assert.equal(route.domain, "engineering")
  assert.equal(route.newKind, "task")
})

test("a card on a global screen stays that screen", () => {
  const route = resolveRoute("screen=activity&card=X", rows, board)
  assert.equal(route.key, "activity")
  assert.equal(route.name, "Activity")
})

test("a cold overlay-only hash with no current route is the default route", () => {
  const boardFirst: RouteRow[] = [
    { name: "general", scope: "global", screens: [{ id: "home", title: "Home", builtin: "home" }] },
    {
      name: "engineering",
      defaultNew: "task",
      screens: [{ id: "board", title: "Board", builtin: "board", kind: "task" }],
    },
  ]
  for (const hash of ["#card=S-1", "record=S-1"]) {
    const route = resolveRoute(hash, boardFirst, null)
    assert.equal(route.key, "domain:engineering:board")
    assert.equal(route.domain, "engineering")
    assert.equal(route.name, "Board")
    assert.equal(route.newKind, "task")
  }
})

test("an empty hash is the default route", () => {
  const route = resolveRoute("", rows, board)
  assert.equal(route.key, "home")
  assert.equal(route.name, "Home")
  assert.equal(route.domain, "engineering")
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
})

const realRows: RouteRow[] = [
  { name: "general", scope: "global", screens: [{ id: "home", title: "Home", builtin: "home" }, { id: "context", title: "Context", builtin: "context" }] },
  { name: "product", screens: [{ id: "home", title: "Home", builtin: "home" }, { id: "ideas", title: "Ideas" }] },
  { name: "engineering", defaultNew: "task", screens: [{ id: "board", title: "Board", builtin: "board", kind: "task" }, { id: "tasks", title: "Tasks" }] },
  { name: "projects", screens: [{ id: "roadmap", title: "Roadmap" }] },
]

test("an unknown domain resolves to the first real domain's first non-home screen", () => {
  const route = resolveRoute("domain=missing", realRows, null)
  assert.equal(route.key, "domain:engineering:board")
  assert.equal(route.domain, "engineering")
  assert.equal(route.name, "Board")
  assert.notEqual(route.key, "home")
})

test("an unknown screen inside a real domain resolves to that domain's first screen", () => {
  const route = resolveRoute("domain=projects&dscreen=nope", realRows, { key: "home", domain: "general" })
  assert.equal(route.key, "domain:projects:roadmap")
  assert.equal(route.domain, "projects")
  assert.equal(route.name, "Roadmap")
  assert.notEqual(route.key, "home")
})

test("an empty hash opens the first real domain, not Home", () => {
  const route = resolveRoute("", realRows, null)
  assert.equal(route.key, "domain:engineering:board")
  assert.equal(route.domain, "engineering")
  assert.equal(route.name, "Board")
})

test("screen=home still resolves Home", () => {
  const route = resolveRoute("#screen=home", realRows, null)
  assert.equal(route.key, "home")
  assert.equal(route.name, "Home")
})

test("a direct Context hash stays on Context", () => {
  const route = resolveRoute("domain=general&dscreen=context", realRows, null)
  assert.equal(route.key, "domain:general:context")
  assert.equal(route.domain, "general")
  assert.equal(route.name, "Context")
})
