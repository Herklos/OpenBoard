import assert from "node:assert/strict"
import http from "node:http"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { viewsFromBoard } from "../../src/views.ts"
import { tmpProject } from "../helpers.ts"

test("GET /api/rules and /api/context expose suggestions, refused and scan", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init", project.dir]).code, 0)
  const boardDir = join(project.dir, ".board")
  writeFileSync(join(boardDir, "workflows", "rule-scan.yaml"), "name: rule-scan\napplies_to: task\nflow:\n  - step: planner.investigate\n")
  const board = Board.open(project.log, loadConfig(boardDir))
  try {
    board.note("suggestion.created", {
      id: "S-0007", target: "rule", kind: "add", ref: null, from: null, to: "Keep journals append-only",
      reason: "a card rewrote events", evidence: ["C-2"], role: "builder", task: "C-2", session: "s", model: "m",
      source: "session", batch: null, baseVersion: 0,
    })
    board.note("suggestion.refused", { id: "S-0003", target: "rule", kind: "add", ref: null, to: "Old idea", reason: "no", note: "no" })
    board.file({ kind: "task", title: "Scan rules", workflow: "rule-scan" }, "owner")
  } finally { board.close() }
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  const get = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port: web.port, path, method: "GET", headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
  try {
    const rules = JSON.parse((await get("/api/rules")).body) as { version: string; versionNum: number; rules: unknown[]; nextRuleId: string; suggestions: { id: string }[]; refused: { id: string }[]; scan: { state: string }; otherScanBusy: boolean }
    assert.equal(typeof rules.version, "string")
    assert.equal(typeof rules.versionNum, "number")
    assert.ok(Array.isArray(rules.rules))
    assert.match(rules.nextRuleId, /^L\d+$/)
    assert.equal(rules.suggestions.some((row) => row.id === "S-0007"), true)
    assert.equal(rules.refused.some((row) => row.id === "S-0003"), true)
    assert.equal(rules.scan.state, "queued")
    assert.equal(rules.otherScanBusy, false)
    const context = JSON.parse((await get("/api/context")).body) as { suggestions: unknown[]; refused: unknown[]; scan: { state: string }; otherScanBusy: boolean }
    assert.ok(Array.isArray(context.suggestions))
    assert.ok(Array.isArray(context.refused))
    assert.equal(context.scan.state, "idle")
    assert.equal(context.otherScanBusy, true)
  } finally { await web.close() }
})

test("needs lists a suggestions summary and counts one extra row", () => {
  const project = tmpProject()
  mkdirSync(join(project.dir, ".board/log"), { recursive: true })
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  try {
    board.note("context_suggested", { id: "sg-1234abcd", field: "focus", from: "", to: "Later", reason: "shifted", role: "builder", baseVersion: 0 })
    board.note("suggestion.created", {
      id: "S-0001", target: "rule", kind: "change", ref: "OB5", from: "old", to: "new", reason: "two cards",
      role: "builder", task: "C-1", session: "s", model: "m", source: "session", batch: null, baseVersion: 0,
    })
    const needs = viewsFromBoard(board, { view: "needs", now: new Date("2026-06-01T00:00:00.000Z"), needsIds: true }).needs as {
      items: unknown[]
      ids?: string[]
      suggestions?: { count: number; refs: string[]; oldest: string | null }
      contextSuggestions: { id: string }[]
    }
    assert.equal(needs.contextSuggestions.length, 1)
    assert.equal(needs.suggestions?.count, 2)
    assert.ok(needs.suggestions?.refs.includes("OB5"))
    assert.ok(needs.suggestions?.refs.includes("focus"))
    assert.equal(typeof needs.suggestions?.oldest, "string")
    assert.ok(needs.ids?.includes("suggestions"))
    assert.equal(needs.items.length, 0)
  } finally { board.close() }
})
