import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { test } from "node:test"
import http from "node:http"
import { loadConfig } from "../src/config.ts"
import { Board, type BoardRecord } from "../src/store.ts"
import { decisionStatus, signalStatus, type SignalLink } from "../src/views.ts"
import { A, B, PASS, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

function record(id: string, over: Partial<BoardRecord> = {}): BoardRecord {
  return {
    id, kind: "idea", title: id, body: "", status: "open", workflow: "w", flow: [], cites: [], links: [], tags: [], fields: {}, seq: 1,
    run: { pos: 0, phase: "queued", loops: 0 },
    ...over,
  }
}

function link(id: string, over: Partial<SignalLink> = {}): SignalLink {
  return { id, status: "open", phase: "queued", seq: 1, ...over }
}

test("signal status is new, follows the least advanced link, and closes with the cancel note", () => {
  assert.deepEqual(signalStatus(record("I-1"), []), { status: "new" })
  const running = link("T-2", { seq: 2 })
  assert.deepEqual(signalStatus(record("I-1"), [link("T-1", { status: "done", phase: "done", seq: 1 }), running]), { status: "progress", statusDrivenBy: "T-2" })
  assert.deepEqual(signalStatus(record("I-1"), [link("T-1", { status: "done", phase: "done" }), link("T-3", { status: "done", phase: "done", seq: 3 })]), { status: "shipped", statusDrivenBy: "T-1" })
  assert.deepEqual(signalStatus(record("I-1", { status: "cancelled", run: { pos: 0, phase: "cancelled", loops: 0, reason: "Not planned: later" } }), [running]), { status: "closed", note: "Not planned: later" })
  assert.deepEqual(signalStatus(record("I-1"), [link("T-9", { status: "cancelled", phase: "cancelled" })]), { status: "new" })
})

test("decision status is needs, decided, superseded or open", () => {
  assert.equal(decisionStatus(record("D-1", { run: { pos: 0, phase: "awaiting_approval", loops: 0, pending: { gate: true, reason: { summary: "pick" } } } })), "needs")
  assert.equal(decisionStatus(record("D-1", { run: { pos: 0, phase: "queued", loops: 0, pending: { gate: false, reason: { summary: "pick" } } } })), "needs")
  assert.equal(decisionStatus(record("D-1", { status: "approved", run: { pos: 0, phase: "done", loops: 0 } })), "decided")
  assert.equal(decisionStatus(record("D-1", { status: "cancelled", run: { pos: 0, phase: "cancelled", loops: 0 } })), "superseded")
  assert.equal(decisionStatus(record("D-1")), "open")
})

function call(port: number, path: string, token: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("signal screens are Preact views, not injected HTML", () => {
  const product = readFileSync(new URL("../src/web/app/product.tsx", import.meta.url), "utf8")
  const server = readFileSync(new URL("../src/web/server.ts", import.meta.url), "utf8")
  assert.equal(product.includes("dangerouslySetInnerHTML"), false)
  assert.equal(existsSync(new URL("../src/web/product_page.ts", import.meta.url)), false)
  assert.equal(server.includes("/api/signals/page"), false)
  assert.equal(server.includes("/api/product/decisions/page"), false)
  assert.equal(existsSync(new URL("../src/web/app/icons.tsx", import.meta.url)), false)
  assert.match(readFileSync(new URL("../src/web/app/shell.tsx", import.meta.url), "utf8"), /from "lucide-preact"/)
})

test("signals and decisions endpoints filter read-only views", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.equal(project.cli(["domain", "install", "product"]).code, 0)
  assert.equal(project.cli(["domain", "install", "projects"]).code, 0)
  const board = Board.open(project.log, loadConfig(`${project.dir}/.board`))
  const older = board.file({ kind: "idea", title: "Older idea", domain: "product" }, "owner")
  const fresh = board.file({ kind: "feedback", title: "Fresh feedback", body: "A note", domain: "product" }, "owner")
  const risk = board.file({ kind: "risk", title: "A risk", domain: "projects" }, "owner")
  board.cancel(risk.id, "Not planned: later")
  const spec = board.file({ kind: "spec_row", title: "Spec", domain: "engineering" }, "planner")
  board.claim("planner", { session: "s-plan", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  board.submit("s-plan", spec.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-crit", model: "openai/gpt-6.2-sol", agent: "reviewer" }, spec.id)
  board.verify("s-crit", spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  board.claim("planner", { session: "s-split", model: "anthropic/claude-opus-5-5", agent: "planner" }, spec.id)
  const task = board.file({ kind: "task", title: "Ship it", cites: [spec.id], refs: [fresh.id], domain: "engineering" }, "planner")
  board.submit("s-split", spec.id, { summary: "tasks" })
  board.claim("builder", A, task.id)
  board.submit(A.session, task.id, { evidence: PASS })
  board.claim("reviewer", B, task.id)
  board.verify(B.session, task.id, { verdict: "accept" })
  const epic = board.file({ kind: "epic", title: "Epic", domain: "projects" }, "owner")
  const open = board.file({ kind: "decision", title: "Still open", domain: "engineering", links: [{ type: "part_of", target: epic.id }] }, "owner")
  const waiting = board.file({ kind: "decision", title: "Pick one", domain: "engineering" }, "planner")
  board.claim("planner", { session: "s-dec", model: "anthropic/claude-opus-5-5", agent: "planner" }, waiting.id)
  board.submit("s-dec", waiting.id, { summary: "draft" })
  board.claim("reviewer", { session: "s-dec-rev", model: "openai/gpt-6.2-sol", agent: "reviewer" }, waiting.id)
  board.verify("s-dec-rev", waiting.id, { verdict: "accept" })
  const dropped = board.file({ kind: "decision", title: "Old call", domain: "engineering" }, "owner")
  board.cancel(dropped.id, "replaced")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  try {
    const all = JSON.parse((await call(web.port, "/api/signals", web.token)).body) as { counts: Record<string, number>; items: { id: string; kind: string; status: string; links?: string[]; note?: string; statusDrivenBy?: string }[] }
    assert.deepEqual(all.counts, { new: 1, progress: 0, shipped: 1, closed: 1 })
    assert.deepEqual(all.items.map((item) => item.id), [risk.id, fresh.id, older.id])
    assert.equal(all.items[0]!.status, "closed")
    assert.equal(all.items[0]!.note, "Not planned: later")
    assert.equal(all.items[1]!.status, "shipped")
    assert.equal(all.items[1]!.statusDrivenBy, task.id)
    assert.deepEqual(all.items[1]!.links, [task.id])
    assert.equal(all.items[1]!.kind, "feedback")
    const closed = JSON.parse((await call(web.port, "/api/signals?status=closed", web.token)).body) as { items: { id: string }[] }
    assert.deepEqual(closed.items.map((item) => item.id), [risk.id])
    const decisions = JSON.parse((await call(web.port, "/api/product/decisions", web.token)).body) as { counts: Record<string, number>; items: { id: string; status: string; from?: string; title: string; date: string }[] }
    assert.equal(decisions.counts.all, 3)
    assert.equal(decisions.counts.needs, 1)
    assert.equal(decisions.counts.superseded, 1)
    assert.equal(decisions.counts.decided, 0)
    assert.equal(decisions.items.find((item) => item.id === open.id)?.from, epic.id)
    assert.equal(decisions.items.find((item) => item.id === open.id)?.status, "open")
    assert.match(decisions.items[0]!.date, /^\d{4}-\d{2}-\d{2}$/)
    const needs = JSON.parse((await call(web.port, "/api/product/decisions?status=needs", web.token)).body) as { items: { id: string }[] }
    assert.deepEqual(needs.items.map((item) => item.id), [waiting.id])
    assert.equal((await call(web.port, "/api/signals?status=nope", web.token)).status, 400)
    assert.equal((await call(web.port, "/api/signals/page", web.token)).status, 404)
    assert.equal((await call(web.port, "/api/product/decisions/page", web.token)).status, 404)
  } finally {
    await web.close()
  }
})
