import assert from "node:assert/strict"
import { mkdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { tmpBoard } from "../helpers.ts"
import { inboxOverlay } from "../../src/inbox.ts"

test("a rejected related_to proposal exposes its args, and a chat rejection does not", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const rejected = join(boardDir, "inbox", "rejected")
  mkdirSync(rejected, { recursive: true })
  const name = "20260601T115800000Z-aaaaaaaaaaaaaaaa.json"
  const file = join(rejected, name)
  writeFileSync(file, JSON.stringify({
    version: 1,
    id: "aaaaaaaaaaaaaaaa",
    created_at: "2026-06-01T11:58:00.000Z",
    by: { user: "u" },
    via: "reviewer",
    action: "link",
    args: { id: "K-3", type: "related_to", to: "M-4", note: "keep" },
    error: { code: "duplicate_link", message: "K-3 already has a related_to relationship with M-4.", next: "Unlink the reverse or reject the proposal." },
  }) + "\n")
  writeFileSync(join(rejected, "20260601T115900000Z-bbbbbbbbbbbbbbbb.json"), JSON.stringify({
    version: 1,
    id: "bbbbbbbbbbbbbbbb",
    created_at: "2026-06-01T11:59:00.000Z",
    by: { user: "u" },
    action: "chat",
    args: { text: "secret-phrase" },
    error: { code: "rejected", message: "rejected" },
  }) + "\n")
  const overlay = inboxOverlay(boardDir, new Date("2026-06-01T12:00:00.000Z"))
  const row = overlay.items.find((item) => item.requestId === "aaaaaaaaaaaaaaaa")
  assert.ok(row)
  assert.equal(row.state, "refused")
  assert.deepEqual(row.proposal, { id: "K-3", type: "related_to", to: "M-4", note: "keep" })
  assert.equal(row.error?.code, "duplicate_link")
  assert.equal(row.submitter, "reviewer / you")
  assert.equal(row.rejectedAt, new Date(statSync(file).mtimeMs).toISOString())
  assert.deepEqual(row.ids, ["K-3", "M-4"])
  const chat = overlay.items.find((item) => item.action === "chat")
  assert.ok(chat)
  assert.equal(chat.proposal, undefined)
  assert.equal(JSON.stringify(chat).includes("secret-phrase"), false)
})

test("an owner rejection names you, and a role still wins", () => {
  const t = tmpBoard()
  const boardDir = join(t.dir, "b")
  const rejected = join(boardDir, "inbox", "rejected")
  mkdirSync(rejected, { recursive: true })
  const write = (name: string, body: Record<string, unknown>) => {
    writeFileSync(join(rejected, name), JSON.stringify(body) + "\n")
  }
  const base = {
    version: 1,
    created_at: "2026-06-01T11:58:00.000Z",
    action: "file",
    args: { title: "note" },
    error: { code: "rejected", message: "rejected" },
  }
  write("20260601T115800000Z-cccccccccccccccc.json", { ...base, id: "cccccccccccccccc", by: { user: "user" } })
  write("20260601T115810000Z-dddddddddddddddd.json", { ...base, id: "dddddddddddddddd", by: { user: "user" }, via: "web" })
  write("20260601T115820000Z-eeeeeeeeeeeeeeee.json", { ...base, id: "eeeeeeeeeeeeeeee", by: { user: "user", role: "builder" }, via: "web" })
  const overlay = inboxOverlay(boardDir, new Date("2026-06-01T12:00:00.000Z"))
  const byId = (id: string) => overlay.items.find((item) => item.requestId === id)
  assert.equal(byId("cccccccccccccccc")?.submitter, "you")
  assert.equal(byId("dddddddddddddddd")?.submitter, "web / you")
  assert.equal(byId("eeeeeeeeeeeeeeee")?.submitter, "web / builder")
})
