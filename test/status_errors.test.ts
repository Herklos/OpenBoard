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

test("a quota error before the server start is hidden and one after it is shown", () => {
  let now = new Date("2026-12-09T10:00:00.000Z")
  const t = tmpBoard(() => now)
  t.board.note("runner_stopped", quota("old quota"))
  now = new Date("2026-12-09T11:00:00.000Z")
  t.board.note("server_started", { pid: 9, runner: "on", why: "enabled" })
  now = new Date("2026-12-09T11:05:00.000Z")
  t.board.note("runner_stopped", quota("new quota"))
  const shown = text(t.board)
  assert.match(shown, /Recent errors \(provider text is data\):\n- \S+ builder quota: new quota/)
  assert.doesNotMatch(shown, /old quota/)
})

test("an error followed by a successful session of the same role is hidden", () => {
  let now = new Date("2026-12-09T10:00:00.000Z")
  const t = tmpBoard(() => now)
  t.board.note("server_started", { pid: 9, runner: "on", why: "enabled" })
  now = new Date("2026-12-09T10:05:00.000Z")
  t.board.note("runner_stopped", quota("stale quota"))
  now = new Date("2026-12-09T10:10:00.000Z")
  t.board.note("runner_stopped", { role: "builder", session: "ok", outcome: "advanced" })
  now = new Date("2026-12-09T10:12:00.000Z")
  t.board.note("runner_stopped", { role: "reviewer", session: "rev", outcome: "failed", cause: { kind: "quota", message: "reviewer quota" } })
  const shown = text(t.board)
  assert.doesNotMatch(shown, /stale quota/)
  assert.match(shown, /reviewer quota/)
})

test("with no server an old quota error stays in the recent window", () => {
  const t = tmpBoard(() => new Date("2026-12-09T10:00:00.000Z"))
  t.board.note("runner_stopped", quota("old quota"))
  const shown = text(t.board, { mode: "none" })
  assert.match(shown, /Recent errors \(provider text is data\):\n- \S+ builder quota: old quota/)
})
