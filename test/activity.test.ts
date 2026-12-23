import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { appendActivity, pruneActivity, readActivity, shortenTarget } from "../src/activity.ts"

import { sanitizeProviderText } from "../src/cause.ts"
import { sessionView, visibleActivity } from "../src/web/feed.ts"

const dayStamp = (at: Date) => {
  const m = String(at.getMonth() + 1).padStart(2, "0")
  const d = String(at.getDate()).padStart(2, "0")
  return `${at.getFullYear()}-${m}-${d}`
}

test("activity appends and reads local day files, filters, redacts, truncates and prunes", () => {
  const board = join(mkdtempSync(join(tmpdir(), "activity-")), ".board")
  mkdirSync(board, { recursive: true })
  const early = new Date(2026, 11, 13, 23, 30, 0)
  const later = new Date(2026, 11, 14, 9, 0, 0)
  const mid = new Date(2026, 11, 14, 15, 0, 0)
  const prev = process.env.OPENCODE_SERVER_PASSWORD
  process.env.OPENCODE_SERVER_PASSWORD = "hunter2-secret"
  try {
    appendActivity(board, { session: "ses-a", role: "builder", type: "start", model: "openai/gpt" }, early)
    appendActivity(board, { session: "ses-b", role: "reviewer", type: "text", text: "sees hunter2-secret and sk-abcdef" }, early)
    appendActivity(board, { session: "ses-a", role: "builder", type: "tool", tool: "read", target: "dir\\".repeat(30), ok: true, ms: 4 }, later)
    appendActivity(board, { session: "ses-a", role: "builder", type: "text", text: "word ".repeat(50) }, mid)
    const all = readActivity(board, {})
    assert.equal(all.length, 4)
    assert.equal(all[0]!.type, "start")
    assert.equal(all[0]!.model, "openai/gpt")
    assert.equal(all[0]!.ts, early.toISOString())
    assert.equal(all[1]!.session, "ses-b")
    assert.match(all[1]!.text ?? "", /\[redacted\]/)
    assert.doesNotMatch(all[1]!.text ?? "", /hunter2-secret/)
    assert.doesNotMatch(all[1]!.text ?? "", /sk-abcdef/)
    assert.equal(all[2]!.target?.length, 80)
    assert.equal(all[3]!.text?.length, 200)
    assert.deepEqual(readdirSync(join(board, "state", "activity")).sort(), ["2026-12-13.ndjson", "2026-12-14.ndjson"])
    assert.deepEqual(readActivity(board, { since: mid }).map((line) => line.type), ["text"])
    const onlyA = readActivity(board, { session: "ses-a" })
    assert.equal(onlyA.length, 3)
    assert.ok(onlyA.every((line) => line.session === "ses-a"))
    const file = join(board, "state", "activity", "2026-12-14.ndjson")
    writeFileSync(file, `not json\n${readFileSync(file, "utf8")}`)
    assert.equal(readActivity(board, { session: "ses-a" }).length, 3)
    writeFileSync(join(board, "state", "keep.json"), "{}\n")
    writeFileSync(join(board, "state", "activity", "notes.txt"), "keep\n")
    writeFileSync(join(board, "state", "activity", "2026-11-01.ndjson"), "{}\n")
    const boundary = new Date(2026, 11, 14)
    boundary.setDate(boundary.getDate() - 14)
    const name = `${dayStamp(boundary)}.ndjson`
    writeFileSync(join(board, "state", "activity", name), "{\"ts\":\"x\",\"session\":\"s\",\"role\":\"r\",\"type\":\"start\"}\n")
    pruneActivity(board, 14, new Date(2026, 11, 14, 12, 0, 0))
    const left = readdirSync(join(board, "state", "activity")).sort()
    assert.ok(left.includes("2026-12-14.ndjson"))
    assert.ok(left.includes("2026-12-13.ndjson"))
    assert.ok(left.includes(name))
    assert.ok(!left.includes("2026-11-01.ndjson"))
    assert.ok(left.includes("notes.txt"))
    assert.ok(existsSync(join(board, "state", "keep.json")))
  } finally {
    if (prev === undefined) delete process.env.OPENCODE_SERVER_PASSWORD
    else process.env.OPENCODE_SERVER_PASSWORD = prev
  }
})

test("shortenTarget keeps paths inside the project or worktree relative and shortens a shell root", () => {
  const project = "/Users/me/proj"
  const worktree = "/Users/me/trees/T-1"
  assert.equal(shortenTarget(`${project}/.board/records/S-1.md`, [project]), ".board/records/S-1.md")
  assert.equal(shortenTarget(`${worktree}/src/app.ts`, [project, worktree]), "src/app.ts")
  assert.equal(shortenTarget("/Users/me/other/file.ts", [project, worktree]), "/Users/me/other/file.ts")
  assert.equal(shortenTarget(`cat ${project}/.board/records/S-1.md`, [project, worktree]), "cat .board/records/S-1.md")
  assert.equal(shortenTarget(`cd ${project} && npm test`, [project]), "cd . && npm test")
  assert.equal(shortenTarget(`echo ${project}-other`, [project]), `echo ${project}-other`)
})

test("tool targets abbreviate Git object ids and keep credentials redacted", () => {
  const board = mkdtempSync(join(tmpdir(), "activity-targets-"))
  const sha = "73ee846" + "a".repeat(33)
  const other = "abcdef0" + "b".repeat(33)
  const targets = [
    [`git show ${sha}:index.js`, "git show 73ee846:index.js"],
    [`git diff ${sha} ${other}`, "git diff 73ee846 abcdef0"],
    [`sk-${sha}`, "[redacted]"],
    [`Bearer ${sha}`, "Bearer [redacted]"],
    ["a".repeat(32), "[redacted]"],
    ["a".repeat(64), "[redacted]"],
    [`refresh_token=${sha}`, "refresh_token=[redacted]"],
  ]
  const now = new Date()
  const lines = targets.map(([target]) => ({ session: "s", role: "builder", type: "tool" as const, tool: "shell", target }))
  for (const line of lines) appendActivity(board, line, now)
  const expected = targets.map(([, target]) => target)
  assert.deepEqual(readActivity(board).map((line) => line.target), expected)
  const visible = visibleActivity(lines.map((line) => ({ ...line, ts: now.toISOString() })), false)
  assert.deepEqual(sessionView(visible).events.map((line) => line.sentence), expected.map((target) => `shell ${target}`))
  assert.equal(sanitizeProviderText(sha), "[redacted]")
})
