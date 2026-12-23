import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import { cpSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { run } from "../src/cli.ts"
import { drainInbox } from "../src/inbox.ts"
import { statusData, statusText } from "../src/status.ts"
import { Board } from "../src/store.ts"
import { runTool, TOOLS } from "../src/tools.ts"
import { viewsFromBoard } from "../src/views.ts"
import { afterFile, needSection } from "../src/web/app/model.ts"
import { boardHealth } from "../src/health.ts"
import { metaLine, runningEmpty } from "../src/web/app/present.ts"
import { ROOT, tmp, tmpBoard, waitForInbox } from "./helpers.ts"

const SENTENCE = "T-1 can't start: needs an approved spec (cite S-n, or file it as a spec)"
const WARNING = "T-1 has no approved spec: the builder will not start it until it cites an approved spec row (S-n) or you file it as a spec"

function rooted() {
  const t = tmpBoard()
  const root = tmp()
  const boardDir = join(root, ".board")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  cpSync(join(t.dir, "b"), boardDir, { recursive: true })
  const logPath = join(boardDir, "log", "events.ndjson")
  const board = Board.open(logPath, loadConfig(boardDir))
  return { root, board, boardDir, logPath }
}

test("status names a queued task a claim guard refuses", () => {
  const t = tmpBoard()
  const task = t.board.file({ kind: "task", title: "No spec" }, "owner")
  assert.equal(task.id, "T-1")
  const line = statusData(t.board, { now: new Date(), server: { mode: "none" }, runner: { state: "on", why: "enabled" }, readonly: true }).roles.find((role) => role.role === "builder")!.line
  assert.match(line, /waiting: T-1 can't start: needs an approved spec/)
  assert.doesNotMatch(line, /no eligible records/)
  assert.match(statusText(statusData(t.board, { now: new Date(), server: { mode: "none" }, runner: { state: "on", why: "enabled" }, readonly: true })), /builder: waiting: T-1 can't start: needs an approved spec/)
})

test("views, agents why and show name the refusing guard", async () => {
  const { root, board } = rooted()
  const task = board.file({ kind: "task", title: "No spec" }, "owner")
  const now = new Date()
  const views = viewsFromBoard(board, { now, view: "board" }) as { board: { columns: { id: string; cards: { id: string; waitingReason?: { kind?: string; code?: string; text?: string } }[] }[] } }
  const card = views.board.columns.find((column) => column.id === "queued")!.cards.find((row) => row.id === task.id)!
  assert.equal(card.waitingReason?.kind, "guard")
  assert.equal(card.waitingReason?.code, "spec_rows_not_approved")
  assert.equal(card.waitingReason?.text, SENTENCE)
  const agents = viewsFromBoard(board, { now, view: "agents" }) as { agents: { live: { role: string; why: string; reason?: string }[] } }
  assert.equal(agents.agents.live.find((row) => row.role === "builder")!.why, SENTENCE)
  const needs = viewsFromBoard(board, { now, view: "needs" }) as { needs: { items: { id: string; blocked?: string; decision?: string }[] } }
  const item = needs.needs.items.find((row) => row.id === task.id)!
  assert.equal(item.blocked, SENTENCE)
  assert.equal(item.summary, SENTENCE)
  assert.equal(needSection(item), "blocked")
  assert.equal(agents.agents.live.find((row) => row.role === "builder")!.reason, "guard_blocked")
  const health = boardHealth(board, now)
  const blocked = health.checks.find((row) => row.id === "blocked")!
  assert.equal(blocked.state, "warn")
  assert.match(blocked.sentence, /T-1/)
  assert.ok(blocked.ids?.includes(task.id))
  const record = viewsFromBoard(board, { now, view: "record", id: task.id }) as { record: { waitingReason?: { kind?: string; text?: string } } }
  assert.equal(record.record.waitingReason?.text, SENTENCE)
  let out = ""
  const code = await run(["show", task.id], root, (line) => { out += line + "\n" })
  assert.equal(code, 0)
  assert.match(out, new RegExp(SENTENCE.replace(/[()]/g, "\\$&")))
  let status = ""
  assert.equal(await run(["status"], root, (line) => { status += line + "\n" }), 0)
  assert.match(status, /builder: waiting: T-1 can't start: needs an approved spec/)
  assert.equal(metaLine({ id: "T-1", column: "queued", owner_role: "builder", ageSeconds: 10, waitingReason: { text: SENTENCE } }), SENTENCE)
  assert.equal(runningEmpty([{ state: "idle", why: SENTENCE }]), `No agent is running. ${SENTENCE}`)
  assert.equal(runningEmpty([{ state: "idle", why: "Idle: no claimable work." }]), "No agent is running.")
})

test("a role suspended on quota is paused, not failed", () => {
  const t = tmpBoard(() => new Date("2026-06-02T12:00:00.000Z"))
  const until = "2026-06-02T18:50:00.000Z"
  const cause = { kind: "quota", message: "You exceeded your current quota", provider: "openai" }
  t.board.note("runner_stopped", { role: "reviewer", session: "q1", outcome: "failed", cause })
  t.board.note("runner_suspended", { role: "reviewer", until, failures: 3, level: 1, cause })
  const agents = viewsFromBoard(t.board, { now: new Date("2026-06-02T12:00:00.000Z"), view: "agents" }) as { agents: { live: { role: string; why: string; reason?: string }[] } }
  const row = agents.agents.live.find((item) => item.role === "reviewer")!
  assert.equal(row.reason, "quota_paused")
  assert.equal(row.why, "Paused: openai quota reached. Wait until 18:50 UTC, or switch the reviewer's model.")
  assert.doesNotMatch(row.why, /exceeded/)
  t.board.close()
})

test("a quota suspension still pauses the role when the runner is off", () => {
  const t = tmpBoard(() => new Date("2026-06-02T12:00:00.000Z"))
  const until = "2026-06-02T18:50:00.000Z"
  const cause = { kind: "quota", message: "You exceeded your current quota", provider: "openai" }
  t.board.note("runner_stopped", { role: "reviewer", session: "q1", outcome: "failed", cause })
  t.board.note("runner_suspended", { role: "reviewer", until, failures: 3, level: 1, cause })
  t.board.reconfigure({ ...t.board.config, runner: { ...t.board.config.runner, enabled: false } })
  const agents = viewsFromBoard(t.board, { now: new Date("2026-06-02T12:00:00.000Z"), view: "agents" }) as { agents: { live: { role: string; why: string; reason?: string }[] } }
  const row = agents.agents.live.find((item) => item.role === "reviewer")!
  assert.equal(row.reason, "quota_paused")
  assert.equal(row.why, "Paused: openai quota reached. Wait until 18:50 UTC, or switch the reviewer's model.")
  t.board.close()
})

test("filing a task without cites warns from the tool, the inbox and the CLI", async () => {
  const t = tmpBoard()
  const tool = TOOLS.find((row) => row.name === "board_file")!
  const filed = JSON.parse(runTool(tool, t.board, { session: "s", model: "openai/gpt", agent: "owner" }, { kind: "task", title: "Bare" }).text)
  assert.equal(filed.warning, WARNING)
  assert.equal(filed.id, "T-1")
  const cited = JSON.parse(runTool(tool, t.board, { session: "s2", model: "openai/gpt", agent: "owner" }, { kind: "task", title: "Cited", cites: ["S-1"] }).text)
  assert.equal(cited.warning, undefined)

  const { root, board, boardDir } = rooted()
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "file", "--kind", "task", "--title", "From cli wait", "--wait", "3"], { cwd: root })
  let out = ""
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (chunk) => { out += chunk })
  child.stderr?.on("data", (chunk) => { out += chunk })
  await waitForInbox(join(boardDir, "inbox"), { child })
  await drainInbox(board, boardDir)
  const code = await new Promise<number>((resolve) => child.once("exit", (value) => resolve(value ?? 1)))
  assert.equal(code, 0, out)
  assert.match(out, /T-1 has no approved spec: the builder will not start it/)
})

test("filing a task without cites warns while the file sits in the inbox", async () => {
  const quiet = rooted()
  quiet.board.close()
  let bare = ""
  const code = await run(["file", "--kind", "task", "--title", "Bare queued", "--wait", "0"], quiet.root, (line) => { bare += line + "\n" }, (line) => { bare += line + "\n" })
  assert.equal(code, 2, bare)
  assert.match(bare, /queued in \.board\/inbox\//)
  assert.match(bare, /T-1 has no approved spec: the builder will not start it/)
  let cited = ""
  await run(["file", "--kind", "task", "--title", "Cited queued", "--cites", "S-1", "--wait", "0"], quiet.root, (line) => { cited += line + "\n" }, (line) => { cited += line + "\n" })
  assert.match(cited, /queued in \.board\/inbox\//)
  assert.doesNotMatch(cited, /has no approved spec/)

  const held = rooted()
  let queued = ""
  const heldCode = await run(["file", "--kind", "task", "--title", "Held lock", "--wait", "0"], held.root, (line) => { queued += line + "\n" }, (line) => { queued += line + "\n" })
  held.board.close()
  assert.equal(heldCode, 0, queued)
  assert.match(queued, /queued for the server \(not applied yet\)/)
  assert.match(queued, /T-1 has no approved spec: the builder will not start it/)
})

test("POST /api/action returns the file warning and the composer toasts it", async () => {
  const { root } = rooted()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root, host: "127.0.0.1", port: 0, write: true })
  const body = JSON.stringify({ action: "file", kind: "task", title: "From the page" })
  const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: {
        host: `127.0.0.1:${web.port}`,
        authorization: `Bearer ${web.token}`,
        origin: `http://127.0.0.1:${web.port}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
  await web.close()
  assert.equal(res.status, 202)
  const parsed = JSON.parse(res.body) as { warning?: string }
  assert.equal(parsed.warning, WARNING)
  const notes: string[] = []
  afterFile(parsed, (text) => notes.push(text))
  assert.deepEqual(notes, [WARNING])
  afterFile({}, () => notes.push("no"))
  assert.deepEqual(notes, [WARNING])
})

test("POST /api/action does not warn when the task is filed under a spec row", async () => {
  const rootedBoard = rooted()
  const spec = rootedBoard.board.file({ kind: "spec_row", title: "Bound retries" }, "planner")
  const epic = rootedBoard.board.file({ kind: "epic", title: "Recovery" }, "owner")
  rootedBoard.board.close()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: rootedBoard.root, host: "127.0.0.1", port: 0, write: true })
  const post = (payload: Record<string, unknown>) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const body = JSON.stringify(payload)
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path: "/api/action", method: "POST",
      headers: {
        host: `127.0.0.1:${web.port}`,
        authorization: `Bearer ${web.token}`,
        origin: `http://127.0.0.1:${web.port}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
    }, (response) => {
      const chunks: Buffer[] = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end(body)
  })
  try {
    const underSpec = await post({ action: "file", kind: "task", title: "Under the spec", parent: spec.id })
    assert.equal(underSpec.status, 202)
    assert.equal((JSON.parse(underSpec.body) as { warning?: string }).warning, undefined)
    const underEpic = await post({ action: "file", kind: "task", title: "Under the epic", parent: epic.id })
    assert.equal(underEpic.status, 202)
    assert.equal((JSON.parse(underEpic.body) as { warning?: string }).warning, WARNING)
  } finally {
    await web.close()
  }
})
