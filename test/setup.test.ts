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
