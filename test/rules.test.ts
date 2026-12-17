import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import http from "node:http"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { actionFrom } from "../src/actions.ts"
import { loadConfig } from "../src/config.ts"
import { sessionContext } from "../src/context.ts"
import { applyItem, parseItem, type InboxItem } from "../src/inbox.ts"
import { applyRuleChange, readRules, rulesVersion } from "../src/rules.ts"
import { Board } from "../src/store.ts"
import { A, B, PASS, ROOT, readyTask, tmp, tmpBoard, tmpProject } from "./helpers.ts"

function opened() {
  const t = tmpBoard()
  t.board.close()
  const boardDir = join(t.dir, "b")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  return { boardDir, board }
}

function ownerItem(args: Record<string, unknown>): InboxItem {
  return { version: 1, id: "c".repeat(16), created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action: "rule_change", args }
}

test("standard rules merge with repo changes and a declined rule stays out of the session", () => {
  const { boardDir, board } = opened()
  try {
    const merged = readRules(boardDir)
    assert.ok(merged.rules.some((rule) => rule.id === "OB1" && rule.source === "standard" && rule.status === "standard" && rule.text.length > 0))
    assert.equal(merged.version, "0")
    writeFileSync(join(boardDir, "rules.yaml"), [
      "# keep this line",
      "- id: OB5",
      "  status: changed",
      "  text: A changed statement stays one line",
      "  note: tighter than the standard line",
      "- id: OB9",
      "  status: declined",
      "  note: we batch chores",
      "- id: L1",
      "  status: added",
      "  text: Shell snippets in docs use fish syntax",
      "",
    ].join("\n"))
    const next = readRules(boardDir)
    const ob5 = next.rules.find((rule) => rule.id === "OB5")
    const ob9 = next.rules.find((rule) => rule.id === "OB9")
    const added = next.rules.find((rule) => rule.id === "L1")
    assert.equal(ob5?.source, "standard")
    assert.equal(ob5?.status, "changed")
    assert.equal(ob5?.text, "A changed statement stays one line")
    assert.equal(ob5?.note, "tighter than the standard line")
    assert.equal(ob9?.status, "declined")
    assert.equal(ob9?.note, "we batch chores")
    assert.equal(added?.source, "repo")
    assert.equal(added?.status, "added")
    const standing = sessionContext(boardDir)
    assert.match(standing, /## Rules/)
    assert.match(standing, /OB1:/)
    assert.match(standing, /OB5: A changed statement stays one line/)
    assert.match(standing, /L1: Shell snippets in docs use fish syntax/)
    assert.doesNotMatch(standing, /OB9:/)
    assert.doesNotMatch(standing, /we batch chores/)
  } finally { board.close() }
})

test("rule_change checks the action version and the rules file version, and keeps comments", () => {
  const stale = JSON.stringify({ version: 2, id: "c".repeat(16), created_at: "2026-01-01T00:00:00.000Z", by: { user: "owner" }, action: "rule_change", args: { id: "OB9", status: "declined", note: "no", version: "0" } })
  assert.throws(() => parseItem(stale, stale.length), /Unknown inbox version/)
  const item = parseItem(JSON.stringify(ownerItem({ id: "OB9", status: "declined", note: "no", version: "0" })), 400)
  assert.equal(item.action, "rule_change")
  assert.equal("error" in actionFrom({ action: "rule_change", id: "OB9", status: "declined", note: "no" }), true)
  const shaped = actionFrom({ action: "rule_change", id: "OB9", status: "declined", note: "we batch chores", version: "0" })
  assert.equal("error" in shaped, false)

  const { boardDir, board } = opened()
  try {
    const original = "# keep this line\n- id: L1\n  status: added\n  text: Shell snippets in docs use fish syntax\n"
    writeFileSync(join(boardDir, "rules.yaml"), original)
    const version = rulesVersion(boardDir)
    assert.throws(() => applyRuleChange(boardDir, { id: "OB9", status: "declined", note: "we batch chores", version: "0" }), /rules file changed/)
    assert.equal(readFileSync(join(boardDir, "rules.yaml"), "utf8"), original)
    applyItem(board, ownerItem({ id: "OB9", status: "declined", note: "we batch chores", version }))
    const raw = readFileSync(join(boardDir, "rules.yaml"), "utf8")
    assert.match(raw, /# keep this line/)
    assert.match(raw, /id: L1/)
    assert.match(raw, /fish syntax/)
    assert.match(raw, /id: OB9/)
    assert.match(raw, /we batch chores/)
    assert.throws(() => applyItem(board, ownerItem({ id: "OB1", status: "changed", text: "Ask first", note: "shorter", version })), /rules file changed/)
    const ob9 = readRules(boardDir).rules.find((rule) => rule.id === "OB9")
    assert.equal(ob9?.status, "declined")
    assert.equal(ob9?.note, "we batch chores")
  } finally { board.close() }
})

test("a read-only server refuses rule_change", async () => {
  const project = tmpProject()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  const post = (body: string) => new Promise<{ status: number }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}`, origin: `http://127.0.0.1:${web.port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
    }, (res) => { res.resume(); res.on("end", () => resolve({ status: res.statusCode ?? 0 })) })
    req.on("error", reject)
    req.write(body)
    req.end()
  })
  try {
    assert.equal((await post(JSON.stringify({ action: "rule_change", id: "OB9", status: "declined", note: "no", version: "0" }))).status, 405)
  } finally { await web.close() }
})

test("a writer refuses a stale rules version on POST /api/action", async () => {
  const project = tmpProject()
  mkdirSync(join(project.dir, ".board"), { recursive: true })
  writeFileSync(join(project.dir, ".board/rules.yaml"), "# keep\n- id: L1\n  status: added\n  text: Fish\n")
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  const call = (method: string, path: string, body?: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path, method,
      headers: {
        host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}`, origin: `http://127.0.0.1:${web.port}`,
        ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
  try {
    const listed = await call("GET", "/api/rules")
    assert.equal(listed.status, 200)
    const payload = JSON.parse(listed.body) as { version: string; rules: { id: string; source: string }[] }
    assert.equal(payload.rules.find((rule) => rule.id === "L1")?.source, "repo")
    const stale = await call("POST", "/api/action", JSON.stringify({ action: "rule_change", id: "OB9", status: "declined", note: "no", version: "0" }))
    assert.equal(stale.status, 409)
    assert.match(stale.body, /stale_rules/)
    const ok = await call("POST", "/api/action", JSON.stringify({ action: "rule_change", id: "OB9", status: "declined", note: "we batch chores", version: payload.version }))
    assert.equal(ok.status, 202)
  } finally { await web.close() }
})

test("the plugin bundle returns OB1–OB9 with no templates directory beside it", async () => {
  const out = tmp()
  execFileSync("node", [join(ROOT, "scripts/build.mjs"), out], { cwd: ROOT, stdio: "pipe" })
  const isolated = tmp()
  copyFileSync(join(out, "plugin.js"), join(isolated, "plugin.js"))
  const plugin = await import(pathToFileURL(join(isolated, "plugin.js")).href) as { readRules: typeof readRules }
  const ids = plugin.readRules(tmp()).rules.map((rule) => rule.id)
  assert.deepEqual(ids.filter((id) => /^OB\d+$/.test(id)), ["OB1", "OB2", "OB3", "OB4", "OB5", "OB6", "OB7", "OB8", "OB9"])
})

test("board_verify stores an optional rule id on a send-back", () => {
  const t = tmpBoard()
  const id = readyTask(t)
  t.board.claim("builder", A, id)
  t.board.submit(A.session, id, { evidence: PASS })
  t.board.claim("reviewer", B, id)
  t.board.verify(B.session, id, { verdict: "reject", reason: "the clause is unmet", rule: "OB5" })
  const event = t.board.events.find((row) => row.type === "advanced" && row.data.id === id && row.data.reason === "the clause is unmet")
  assert.equal(event?.data.rule, "OB5")
  assert.equal(event?.data.reason, "the clause is unmet")
  const again = readyTask(t)
  t.board.claim("builder", A, again)
  t.board.submit(A.session, again, { evidence: PASS })
  t.board.claim("reviewer", B, again)
  assert.throws(() => t.board.verify(B.session, again, { verdict: "accept", rule: "OB5" }), /schema_invalid|rule/)
  t.board.close()
})
