import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig } from "../src/config.ts"
import { applyItem, type InboxItem } from "../src/inbox.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard } from "../src/views.ts"
import { tmpBoard, tmpProject } from "./helpers.ts"

const NOW = () => new Date("2026-06-01T12:00:00.000Z")
const PLAN = { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }
const CRIT = { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }

function openBoard(extra = "") {
  const t = tmpBoard(NOW)
  t.board.close()
  if (extra) writeFileSync(join(t.dir, "b", "config.yaml"), readFileSync(join(t.dir, "b", "config.yaml"), "utf8") + extra)
  const board = Board.open(t.logPath, loadConfig(join(t.dir, "b")), NOW)
  return { ...t, board }
}

function approveDecision(board: Board, title: string, fields?: Record<string, unknown>, actor = "planner", domain?: string) {
  const filed = board.file({ kind: "decision", title, ...(fields ? { fields } : {}), ...(domain ? { domain } : {}) }, actor)
  board.claim("planner", PLAN, filed.id)
  board.submit(PLAN.session, filed.id, { summary: "draft" })
  board.claim("reviewer", { ...CRIT, session: `s-crit-${filed.id}` }, filed.id)
  board.verify(`s-crit-${filed.id}`, filed.id, { verdict: "accept" })
  board.decide(filed.id, "approve")
  return board.get(filed.id)
}

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
}

function gitRepo() {
  const t = openBoard()
  git(t.dir, ["init", "-b", "main"])
  git(t.dir, ["config", "user.email", "owner@example.com"])
  git(t.dir, ["config", "user.name", "Owner"])
  writeFileSync(join(t.dir, "README"), "repo\n")
  git(t.dir, ["add", "README"])
  git(t.dir, ["commit", "-m", "init"])
  return t
}

test("a decision filed by a role gets that role's domain as a tag", () => {
  const t = openBoard()
  const decision = t.board.file({ kind: "decision", title: "Retry once" }, "planner")
  const task = t.board.file({ kind: "task", title: "Not a decision", cites: [] }, "owner")
  assert.deepEqual(decision.tags, ["engineering"])
  assert.deepEqual(task.tags, [])
  assert.deepEqual(t.board.list({ tag: "engineering" }).map((record) => record.id), [decision.id])
  const record = viewsFromBoard(t.board, { now: NOW(), view: "record", id: decision.id }).record as { tags: string[]; domainTag: string | null }
  assert.deepEqual(record.tags, ["engineering"])
  assert.equal(record.domainTag, "engineering")
  const rows = viewsFromBoard(t.board, { now: NOW(), view: "records", kind: "decision" }).records as { items: { id: string; tags?: string[]; domainTag?: string | null }[] }
  assert.equal(rows.items[0]!.domainTag, "engineering")
  assert.deepEqual(rows.items[0]!.tags, ["engineering"])
})

test("the owner gets a domain tag only when a domain is given", () => {
  const t = openBoard()
  const plain = t.board.file({ kind: "decision", title: "No domain" }, "owner")
  const tagged = t.board.file({ kind: "decision", title: "Product call", domain: "engineering" }, "owner")
  assert.deepEqual(plain.tags, [])
  assert.deepEqual(tagged.tags, ["engineering"])
  const item: InboxItem = {
    version: 1, id: "0123456789abcdef", created_at: "2026-06-01T12:00:00.000Z", by: { user: "owner" },
    action: "file", args: { kind: "decision", title: "From the web", domain: "engineering" },
  }
  applyItem(t.board, item)
  const web = t.board.records().find((record) => record.title === "From the web")!
  assert.deepEqual(web.tags, ["engineering"])
})

test("an older decision without a domain tag stays valid", () => {
  const t = openBoard()
  const decision = t.board.file({ kind: "decision", title: "Already filed" }, "owner")
  assert.deepEqual(decision.tags, [])
  assert.equal(t.board.get(decision.id).kind, "decision")
  const record = viewsFromBoard(t.board, { now: NOW(), view: "record", id: decision.id }).record as { domainTag: string | null }
  assert.equal(record.domainTag, null)
})

test("openboard list --tag filters decisions", () => {
  const project = tmpProject()
  const init = project.cli(["init"])
  assert.equal(init.code, 0, init.out)
  const boardDir = join(project.dir, ".board")
  cpSync(new URL("../templates/domains/engineering/workflows", import.meta.url).pathname, join(boardDir, "workflows"), { recursive: true })
  cpSync(new URL("../templates/domains/engineering/domain.yaml", import.meta.url).pathname, join(boardDir, "domains", "engineering.yaml"))
  const board = Board.open(project.log, loadConfig(boardDir), NOW)
  board.file({ kind: "decision", title: "Keep the tag" }, "planner")
  board.file({ kind: "decision", title: "Leave it" }, "owner")
  board.close()
  const listed = project.cli(["list", "--tag", "engineering"])
  assert.equal(listed.code, 0, listed.out)
  assert.match(listed.out, /Keep the tag/)
  assert.doesNotMatch(listed.out, /Leave it/)
})

test("approval writes a stable decision file and commits only that file", () => {
  const t = gitRepo()
  writeFileSync(join(t.dir, "other.txt"), "staged\n")
  git(t.dir, ["add", "other.txt"])
  const decision = approveDecision(t.board, "Retry once", {
    goal: "Bound retries",
    acceptance: [{ id: "a", text: "Stops after one" }],
    scope: { in: ["client"], out: ["server"] },
    risks: [{ text: "Double send", level: "low" }],
  })
  const path = join(t.dir, "decisions", `${decision.id}-retry-once.md`)
  const body = readFileSync(path, "utf8")
  assert.match(body, /^# Retry once\n/)
  assert.match(body, new RegExp(`id: ${decision.id}`))
  assert.match(body, /domain: engineering/)
  assert.match(body, /status: approved/)
  assert.match(body, /approved: 2026-06-01/)
  assert.match(body, /## Goal\n\nBound retries/)
  assert.match(body, /- \[x\] a: Stops after one/)
  assert.match(body, /client/)
  assert.match(body, /Double send/)
  const names = git(t.dir, ["show", "--name-only", "--pretty=format:", "HEAD"]).split("\n").filter(Boolean)
  assert.deepEqual(names, [`decisions/${decision.id}-retry-once.md`])
  assert.equal(git(t.dir, ["diff", "--cached", "--name-only"]), "other.txt")
  const recorded = t.board.events.filter((event) => event.type === "decision_recorded")
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0]!.data.id, decision.id)
  assert.equal(recorded[0]!.data.path, `decisions/${decision.id}-retry-once.md`)
  assert.equal(recorded[0]!.data.commit, git(t.dir, ["rev-parse", "HEAD"]))
  assert.match(git(t.dir, ["log", "-1", "--pretty=%s"]), new RegExp(`^Record decision ${decision.id}: Retry once$`))
})

test("an approved decision renders each acceptance state and checks items with none", () => {
  const t = gitRepo()
  const decision = approveDecision(t.board, "Ship the list", {
    acceptance: [
      { id: "a", text: "Named pass", state: "pass" },
      { id: "b", text: "Still open", state: "todo" },
      { id: "c", text: "No state yet" },
      { id: "d", text: "Does not apply", state: "na" },
    ],
  })
  const body = readFileSync(join(t.dir, "decisions", `${decision.id}-ship-the-list.md`), "utf8")
  assert.match(body, /- \[pass\] a: Named pass/)
  assert.match(body, /- \[todo\] b: Still open/)
  assert.match(body, /- \[x\] c: No state yet/)
  assert.match(body, /- \[na\] d: Does not apply/)
})

test("a later approval keeps the file name and refreshes the body", () => {
  const t = gitRepo()
  const decision = approveDecision(t.board, "Retry once")
  const path = join(t.dir, "decisions", `${decision.id}-retry-once.md`)
  const before = git(t.dir, ["rev-parse", "HEAD"])
  const live = t.board.get(decision.id)
  live.title = "Renamed after approval"
  live.status = "open"
  live.run.phase = "awaiting_approval"
  live.run.pos = live.flow.findIndex((entry) => "gate" in entry)
  live.run.pending = { gate: true }
  t.board.decide(decision.id, "approve")
  assert.equal(readFileSync(path, "utf8").includes("# Renamed after approval"), true)
  assert.throws(() => readFileSync(join(t.dir, "decisions", `${decision.id}-renamed-after-approval.md`)))
  assert.notEqual(git(t.dir, ["rev-parse", "HEAD"]), before)
})

test("outside a git work tree the file is written and nothing is committed", () => {
  const t = openBoard()
  const decision = approveDecision(t.board, "Retry once")
  const path = join(t.dir, "decisions", `${decision.id}-retry-once.md`)
  assert.equal(readFileSync(path, "utf8").includes(decision.id), true)
  assert.equal(t.board.events.some((event) => event.type === "decision_recorded" && event.data.commit), false)
  assert.equal(t.board.get(decision.id).status, "approved")
})

test("a commit failure is journaled and the approval stands", () => {
  const t = gitRepo()
  writeFileSync(join(t.dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n")
  execFileSync("chmod", ["+x", join(t.dir, ".git", "hooks", "pre-commit")])
  const decision = approveDecision(t.board, "Retry once")
  assert.equal(decision.status, "approved")
  const failed = t.board.events.filter((event) => event.type === "decision_file_failed")
  assert.equal(failed.length, 1)
  assert.equal(failed[0]!.data.id, decision.id)
  assert.equal(typeof failed[0]!.data.reason, "string")
  assert.equal(git(t.dir, ["log", "-1", "--pretty=%s"]), "init")
})

test("decisions.commit false writes the file and does not commit", () => {
  const t = gitRepo()
  t.board.close()
  writeFileSync(join(t.dir, "b", "config.yaml"), readFileSync(join(t.dir, "b", "config.yaml"), "utf8") + "\ndecisions:\n  commit: false\n")
  t.board = Board.open(t.logPath, loadConfig(join(t.dir, "b")), NOW)
  const head = git(t.dir, ["rev-parse", "HEAD"])
  const decision = approveDecision(t.board, "Retry once")
  assert.equal(readFileSync(join(t.dir, "decisions", `${decision.id}-retry-once.md`), "utf8").includes("Retry once"), true)
  assert.equal(git(t.dir, ["rev-parse", "HEAD"]), head)
  const recorded = t.board.events.find((event) => event.type === "decision_recorded")
  assert.equal(recorded?.data.commit, undefined)
  assert.equal(t.board.events.some((event) => event.type === "decision_file_failed"), false)
})
