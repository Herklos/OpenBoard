import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { applyItem, type InboxItem } from "../src/inbox.ts"
import { projectionFacts, statusData, statusText } from "../src/status.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard } from "../src/views.ts"
import { setupStatusLine, setupView } from "../src/setup.ts"
import { actionFrom } from "../src/actions.ts"

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "ob-setup-"))
  const boardDir = join(root, ".board")
  mkdirSync(join(boardDir, "log"), { recursive: true })
  cpSync(new URL("../templates/board", import.meta.url).pathname, boardDir, { recursive: true })
  for (const domain of ["engineering", "projects"]) {
    const base = new URL(`../templates/domains/${domain}`, import.meta.url).pathname
    cpSync(join(base, "workflows"), join(boardDir, "workflows"), { recursive: true })
    cpSync(join(base, "domain.yaml"), join(boardDir, "domains", `${domain}.yaml`))
  }
  const logPath = join(boardDir, "log", "events.ndjson")
  const board = Board.open(logPath, loadConfig(boardDir))
  const held = { root, boardDir, logPath, board, close: () => { try { held.board.close() } catch { /* already closed */ } rmSync(root, { recursive: true, force: true }) } }
  return held
}

function step(id: string, view = setupView) {
  return (board: Board) => view(board).steps.find((item) => item.id === id)!
}

const item = (action: string): InboxItem => ({
  version: 1,
  id: "a".repeat(16),
  created_at: "2026-01-01T00:00:00.000Z",
  by: { user: "owner" },
  action,
  args: {},
})

function call(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}

test("each setup step detects itself, and all five mark the checklist done", () => {
  const t = scratch()
  try {
    const fresh = setupView(t.board)
    assert.deepEqual(fresh.steps.map((item) => item.id), ["domain", "focus", "opencode", "spec", "runner"])
    assert.deepEqual(fresh.steps.map((item) => item.label), [
      "install a domain", "set focus", "connect opencode", "file the first spec", "start the runner",
    ])
    assert.equal(fresh.steps.filter((item) => item.id !== "opencode").every((item) => !item.done), true)
    assert.equal(step("opencode")(t.board).done, true)
    assert.equal(fresh.done, false)
    assert.equal(fresh.dismissed, false)
    assert.equal(setupStatusLine(fresh), "Setup: 1 of 5 done (next: install a domain)")
    t.board.close()
    const idle = Board.openReadOnly(t.logPath, loadConfig(t.boardDir))
    assert.equal(setupView(idle).steps.find((item) => item.id === "opencode")!.done, false)
    idle.close()
    t.board = Board.open(t.logPath, loadConfig(t.boardDir))

    writeFileSync(join(t.boardDir, "domains", "installed.json"), JSON.stringify({
      format: 1,
      domains: { general: { version: 1, content: "full" } },
    }))
    assert.equal(step("domain")(t.board).done, false)
    writeFileSync(join(t.boardDir, "domains", "installed.json"), JSON.stringify({
      format: 1,
      domains: { engineering: { version: 1, content: "full" } },
    }))
    assert.equal(step("domain")(t.board).done, true)

    writeFileSync(join(t.boardDir, "context.yaml"), "pitch: hello\n")
    assert.equal(step("focus")(t.board).done, false)
    writeFileSync(join(t.boardDir, "context.yaml"), "focus: \"  \"\n")
    assert.equal(step("focus")(t.board).done, true)
    writeFileSync(join(t.boardDir, "context.yaml"), `focus: "${" ".repeat(141)}"\n`)
    assert.equal(step("focus")(t.board).done, true)
    writeFileSync(join(t.boardDir, "context.yaml"), `focus: ${"f".repeat(141)}\n`)
    assert.equal(step("focus")(t.board).done, true)
    writeFileSync(join(t.boardDir, "context.yaml"), "focus: [\n")
    assert.equal(step("focus")(t.board).done, false)
    writeFileSync(join(t.boardDir, "context.yaml"), "- not a map\n")
    assert.equal(step("focus")(t.board).done, false)
    writeFileSync(join(t.boardDir, "context.yaml"), "focus: ship the checklist\n")
    assert.equal(step("focus")(t.board).done, true)

    t.board.close()
    const quiet = Board.openReadOnly(t.logPath, loadConfig(t.boardDir))
    assert.equal(setupView(quiet).steps.find((item) => item.id === "opencode")!.done, false)
    quiet.close()
    t.board = Board.open(t.logPath, loadConfig(t.boardDir))
    t.board.note("server_started", { pid: 1 })
    t.board.close()
    const ran = Board.openReadOnly(t.logPath, loadConfig(t.boardDir))
    assert.equal(setupView(ran).steps.find((item) => item.id === "opencode")!.done, true)
    ran.close()
    t.board = Board.open(t.logPath, loadConfig(t.boardDir))

    assert.equal(step("spec")(t.board).done, false)
    t.board.file({ kind: "task", title: "not a spec" }, "owner")
    assert.equal(step("spec")(t.board).done, false)
    t.board.file({ kind: "spec_row", title: "First spec" }, "owner")
    assert.equal(step("spec")(t.board).done, true)

    assert.equal(step("runner")(t.board).done, false)
    t.board.note("runner_started", { role: "builder", session: "ses-1" })
    const done = setupView(t.board)
    assert.equal(step("runner")(t.board).done, true)
    assert.equal(done.done, true)
    assert.equal(setupStatusLine(done), undefined)
    const home = viewsFromBoard(t.board, { now: new Date() })
    assert.equal((home.setup as { done: boolean }).done, true)
  } finally { t.close() }
})

test("setup_dismiss persists and hides the status line", () => {
  const t = scratch()
  try {
    const line = () => statusText({ ...statusData(t.board, projectionFacts(t.board)), setup: setupStatusLine(setupView(t.board)) })
    assert.match(line(), /Setup: 1 of 5 done \(next: install a domain\)/)
    assert.deepEqual(actionFrom({ action: "setup_dismiss" }), { action: "setup_dismiss", args: {} })
    applyItem(t.board, item("setup_dismiss"))
    const saved = JSON.parse(readFileSync(join(t.boardDir, "state", "setup.json"), "utf8")) as { dismissed: boolean }
    assert.equal(saved.dismissed, true)
    assert.equal(setupView(t.board).dismissed, true)
    assert.equal(setupView(t.board).done, false)
    assert.doesNotMatch(line(), /Setup:/)
    assert.equal(t.board.events.some((event) => event.type === "inbox_applied" && event.data.action === "setup_dismiss"), true)
  } finally { t.close() }
})

test("GET /api/setup requires the bearer and POST /api/action accepts setup_dismiss", async () => {
  const t = scratch()
  const { startWeb } = await import("../src/web/server.ts")
  const web = await startWeb({ root: t.root, host: "127.0.0.1", port: 0, write: true })
  try {
    const open = await call(web.port, "GET", "/api/setup")
    assert.equal(open.status, 401)
    assert.equal(open.body, "")
    const authed = await call(web.port, "GET", "/api/setup", { authorization: `Bearer ${web.token}` })
    assert.equal(authed.status, 200)
    const view = JSON.parse(authed.body) as { steps: { id: string; done: boolean }[]; done: boolean; dismissed: boolean }
    assert.equal(view.steps.length, 5)
    assert.equal(view.done, false)
    const body = JSON.stringify({ action: "setup_dismiss" })
    const posted = await call(web.port, "POST", "/api/action", {
      authorization: `Bearer ${web.token}`,
      origin: `http://127.0.0.1:${web.port}`,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    }, body)
    assert.equal(posted.status, 202, posted.body)
    const snap = await call(web.port, "GET", "/api/snapshot", { authorization: `Bearer ${web.token}` })
    const home = JSON.parse(snap.body) as { views: { setup: { steps: unknown[] } } }
    assert.equal(home.views.setup.steps.length, 5)
  } finally {
    await web.close()
    t.close()
  }
})
