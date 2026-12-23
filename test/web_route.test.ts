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

const realRows: RouteRow[] = [
  { name: "general", scope: "global", screens: [{ id: "home", title: "Home", builtin: "home" }, { id: "context", title: "Context", builtin: "context" }] },
  { name: "product", screens: [{ id: "home", title: "Home", builtin: "home" }, { id: "ideas", title: "Ideas" }] },
  { name: "engineering", defaultNew: "task", screens: [{ id: "board", title: "Board", builtin: "board", kind: "task" }, { id: "tasks", title: "Tasks" }] },
  { name: "projects", screens: [{ id: "roadmap", title: "Roadmap" }] },
]

test("overlays keep the current surface or fall back to Board, never Home", () => {
  for (const hash of ["record=S-1", "#card=S-1"]) {
    const route = resolveRoute(hash, rows, board)
    assert.equal(route.key, "board")
    assert.equal(route.domain, "engineering")
    assert.equal(route.name, "Board")
    assert.equal(route.newKind, "task")
  }
  for (const hash of ["#card=S-1", "record=S-1"]) {
    const route = resolveRoute(hash, rows, null)
    assert.equal(route.key, "board")
    assert.equal(route.name, "Board")
    assert.notEqual(route.key, "home")
    assert.equal(route.newKind, "task")
  }
  const domainCard = resolveRoute("domain=engineering&dscreen=board&card=S-1", rows, { key: "home", domain: "" })
  assert.equal(domainCard.key, "board")
  assert.equal(domainCard.name, "Board")
  assert.equal(domainCard.domain, "engineering")
  assert.equal(domainCard.newKind, "task")
  const globalCard = resolveRoute("screen=activity&card=X", rows, board)
  assert.equal(globalCard.key, "activity")
  assert.equal(globalCard.name, "Activity")
  assert.equal(globalCard.newKind, "")
  const pathCard = resolveRoute("#/product/decisions&card=D-1", realRows, { key: "home", domain: "" })
  assert.equal(pathCard.key, "product:decisions")
  assert.equal(pathCard.newKind, "decision")
})

test("an empty hash and screen=home open Home", () => {
  const empty = resolveRoute("", rows, board)
  assert.equal(empty.key, "home")
  assert.equal(empty.name, "Home")
  assert.equal(empty.domain, "engineering")
  assert.equal(empty.newKind, "")
  const cold = resolveRoute("", realRows, null)
  assert.equal(cold.key, "home")
  assert.equal(cold.name, "Home")
  assert.equal(cold.domain, "engineering")
  const screen = resolveRoute("#screen=home", realRows, null)
  assert.equal(screen.key, "home")
  assert.equal(screen.name, "Home")
  const domainHome = resolveRoute("screen=home&domain=engineering", rows, { key: "activity", domain: "general" })
  assert.equal(domainHome.key, "home")
  assert.equal(domainHome.domain, "engineering")
  assert.equal(domainHome.newKind, "")
})

test("unknown domain, screen, and path resolve to Board, never Home", () => {
  const domain = resolveRoute("domain=missing", realRows, null)
  assert.equal(domain.key, "board")
  assert.equal(domain.name, "Board")
  assert.equal(domain.newKind, "task")
  assert.notEqual(domain.key, "home")
  const screen = resolveRoute("domain=projects&dscreen=nope", realRows, { key: "home", domain: "general" })
  assert.equal(screen.key, "board")
  assert.equal(screen.name, "Board")
  assert.notEqual(screen.key, "home")
  const path = resolveRoute("#/nope", realRows, null)
  assert.equal(path.key, "board")
  assert.notEqual(path.key, "home")
})

test("path routes and legacy hashes resolve to their surfaces", () => {
  const paths: [string, string, string, string][] = [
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
  for (const [hash, key, name, newKind] of paths) {
    const route = resolveRoute(hash, realRows, board)
    assert.equal(route.key, key, hash)
    assert.equal(route.name, name, hash)
    assert.equal(route.newKind, newKind, hash)
  }
  const legacy: [string, string][] = [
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
  for (const [hash, key] of legacy) {
    assert.equal(resolveRoute(hash, realRows, null).key, key, hash)
  }
  const context = resolveRoute("domain=general&dscreen=context", realRows, null)
  assert.equal(context.key, "product:context")
  assert.equal(context.name, "Product")
  assert.equal(context.newKind, "idea")
  assert.equal(context.domain, "general")
})

test("takeHashToken strips the token and leaves a routable hash", () => {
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

test("canonical hashes keep overlay and view params", () => {
  assert.equal(canonicalHash("domain=engineering&dscreen=tasks&card=T-1", "board"), "#/board&card=T-1")
  assert.equal(canonicalHash("#domain=general&dscreen=context", "product:context"), "#/product/context")
  assert.equal(canonicalHash("#screen=stats&since=30d", "stats"), "#/stats&since=30d")
  assert.equal(canonicalHash("#screen=activity&range=7d&filter=all", "activity"), "#/activity&range=7d&filter=all")
  assert.equal(canonicalHash("", "home"), "#/")
  assert.equal(canonicalHash("#screen=states", "states"), "#screen=states")
  assert.equal(canonicalHash("#/board&card=S-1", "board"), "#/board&card=S-1")
})
