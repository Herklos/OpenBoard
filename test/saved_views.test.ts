import assert from "node:assert/strict"
import http from "node:http"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { actionFrom } from "../src/actions.ts"
import { applyItem, parseItem, type InboxItem } from "../src/inbox.ts"
import { Board } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"
import { activeViewName, viewSummary } from "../src/view-query.ts"
import { readSavedViews } from "../src/saved-views.ts"
import { tmpProject } from "./helpers.ts"

function ownerItem(action: string, args: Record<string, unknown>, id = "c".repeat(16)): InboxItem {
  return { version: 1, id, created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action, args }
}

function opened() {
  const project = tmpProject()
  const boardDir = join(project.dir, ".board")
  const board = Board.open(project.log, loadConfig(boardDir))
  return { project, boardDir, board }
}

test("the view label follows scope and search on Board and Roadmap, not the tab parameter", () => {
  const rows = [
    { name: "Ops", query: "scope=ops&q=deploy" },
    { name: "Bugs", query: "scope=bugs&tab=board" },
    { name: "Road bugs", query: "scope=bugs&tab=roadmap" },
  ]
  assert.equal(activeViewName("scope=ops&q=deploy", "board", rows), "Ops")
  assert.equal(activeViewName("scope=ops&q=deploy", "roadmap", rows), "Ops")
  assert.equal(activeViewName("scope=bugs", "board", rows), "Bugs")
  assert.equal(activeViewName("scope=bugs", "roadmap", rows), "Road bugs")
  assert.equal(activeViewName("scope=bugs&tab=roadmap", "roadmap", rows), "Road bugs")
  assert.equal(activeViewName("", "roadmap", rows), "All work")
  assert.equal(activeViewName("scope=features", "board", rows), "All work")
})

test("save_view and delete_view validate, replace, and drop unknown keys", () => {
  assert.equal(viewSummary("scope=ops&q=deploy"), 'Ops · search "deploy"')
  const bad = actionFrom({ action: "save_view", name: "  ", query: "scope=ops" })
  assert.equal("error" in bad && bad.error, "invalid")
  assert.equal("error" in bad && bad.field, "name")
  const control = actionFrom({ action: "save_view", name: "Ops\n", query: "scope=ops" })
  assert.equal("error" in control && control.field, "name")
  const builtin = actionFrom({ action: "save_view", name: " all work ", query: "" })
  assert.deepEqual(builtin, { error: "invalid", field: "name", message: "All work is built in." })
  const huge = actionFrom({ action: "save_view", name: "Ops", query: "q=" + "x".repeat(500) })
  assert.equal("error" in huge && huge.error, "too_large")
  const kept = actionFrom({ action: "save_view", name: " Ops ", query: "evil=1&scope=ops&q=deploy&tab=board" })
  assert.deepEqual(kept, { action: "save_view", args: { name: "Ops", query: "scope=ops&q=deploy&tab=board" } })
  const drop = actionFrom({ action: "delete_view", name: "All work" })
  assert.equal("error" in drop && drop.error, "invalid")
  assert.equal("error" in drop && drop.field, "name")
  assert.deepEqual(actionFrom({ action: "delete_view", name: " Ops " }), { action: "delete_view", args: { name: "Ops" } })
})

test("save_view writes views.yaml atomically and delete_view removes one name", () => {
  const held = opened()
  try {
    writeFileSync(join(held.boardDir, "views.yaml"), ":\n- not yaml")
    assert.deepEqual(readSavedViews(held.boardDir), [])
    applyItem(held.board, ownerItem("save_view", { name: "Ops", query: "scope=ops&nope=1" }))
    applyItem(held.board, ownerItem("save_view", { name: "ops", query: "scope=ops&q=deploy" }, "d".repeat(16)))
    const saved = readSavedViews(held.boardDir)
    assert.deepEqual(saved, [{ name: "ops", query: "scope=ops&q=deploy" }])
    const raw = readFileSync(join(held.boardDir, "views.yaml"), "utf8")
    assert.match(raw, /ops/)
    assert.equal(readdirSync(held.boardDir).some((name) => name.includes(".tmp")), false)
    assert.throws(() => applyItem(held.board, ownerItem("save_view", { name: "All work", query: "" }, "e".repeat(16))), /invalid|built in/i)
    for (let i = 0; i < 49; i++) applyItem(held.board, ownerItem("save_view", { name: `V${i}`, query: `q=${i}` }, (i + 1).toString(16).padStart(16, "a")))
    assert.equal(readSavedViews(held.boardDir).length, 50)
    assert.throws(() => applyItem(held.board, ownerItem("save_view", { name: "One more", query: "q=more" }, "f".repeat(16))), /too_many/)
    applyItem(held.board, ownerItem("save_view", { name: "v0", query: "q=replaced" }, "1".repeat(16)))
    assert.equal(readSavedViews(held.boardDir).some((row) => row.name === "v0" && row.query === "q=replaced"), true)
    assert.throws(() => applyItem(held.board, ownerItem("delete_view", { name: "Missing" }, "2".repeat(16))), /not_found/)
    assert.throws(() => applyItem(held.board, ownerItem("delete_view", { name: "All work" }, "3".repeat(16))), /invalid/)
    applyItem(held.board, ownerItem("delete_view", { name: "OPS" }, "4".repeat(16)))
    assert.equal(readSavedViews(held.boardDir).some((row) => row.name.toLowerCase() === "ops"), false)
    const parsed = parseItem(JSON.stringify({ version: 1, id: "a".repeat(16), created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action: "save_view", args: { name: "Ok", query: "scope=ops" } }), 200)
    assert.equal(parsed.action, "save_view")
  } finally { held.board.close() }
})

test("GET /api/views returns the built-in view and saved rows", async () => {
  const project = tmpProject()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const call = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path, method: "GET", headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    const missing = JSON.parse((await call("/api/views")).body) as { builtin: { name: string; query: string }[]; saved: unknown[] }
    assert.deepEqual(missing.builtin, [{ name: "All work", query: "" }])
    assert.deepEqual(missing.saved, [])
    writeFileSync(join(project.dir, ".board/views.yaml"), "not: a list\n")
    const broken = JSON.parse((await call("/api/views")).body) as { saved: unknown[] }
    assert.deepEqual(broken.saved, [])
    mkdirSync(join(project.dir, ".board"), { recursive: true })
    writeFileSync(join(project.dir, ".board/views.yaml"), "- name: Ops\n  query: scope=ops\n")
    const ok = JSON.parse((await call("/api/views")).body) as { saved: { name: string; query: string }[] }
    assert.deepEqual(ok.saved, [{ name: "Ops", query: "scope=ops" }])
  } finally { await web.close() }
})
