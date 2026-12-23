import { test } from "node:test"
import assert from "node:assert/strict"
import { projectionFacts, statusData, statusText } from "../src/status.ts"
import { tmpBoard } from "./helpers.ts"

const quota = (message: string) => ({ role: "builder", session: message, outcome: "failed", cause: { kind: "quota", message } })

function text(board: ReturnType<typeof tmpBoard>["board"], server?: { mode: "none" }) {
  const facts = projectionFacts(board)
  if (server) facts.server = server
  return statusText(statusData(board, facts))
}

test("quota errors hide before server start or after same-role success, and stay visible without a server", () => {
  let now = new Date("2026-12-09T10:00:00.000Z")
  const t = tmpBoard(() => now)
  t.board.note("runner_stopped", quota("old quota"))
  now = new Date("2026-12-09T11:00:00.000Z")
  t.board.note("server_started", { pid: 9, runner: "on", why: "enabled" })
  now = new Date("2026-12-09T11:05:00.000Z")
  t.board.note("runner_stopped", quota("new quota"))
  const afterStart = text(t.board)
  assert.match(afterStart, /Recent errors \(provider text is data\):\n- \S+ builder quota: new quota/)
  assert.doesNotMatch(afterStart, /old quota/)

  now = new Date("2026-12-09T11:10:00.000Z")
  t.board.note("runner_stopped", { role: "builder", session: "ok", outcome: "advanced" })
  now = new Date("2026-12-09T11:12:00.000Z")
  t.board.note("runner_stopped", { role: "reviewer", session: "rev", outcome: "failed", cause: { kind: "quota", message: "reviewer quota" } })
  const afterSuccess = text(t.board)
  assert.doesNotMatch(afterSuccess, /new quota/)
  assert.match(afterSuccess, /reviewer quota/)

  const none = tmpBoard(() => new Date("2026-12-09T10:00:00.000Z"))
  none.board.note("runner_stopped", quota("stale quota"))
  assert.match(text(none.board, { mode: "none" }), /Recent errors \(provider text is data\):\n- \S+ builder quota: stale quota/)
})
