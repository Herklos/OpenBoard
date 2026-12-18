process.env.TZ = "UTC"
import assert from "node:assert/strict"
import test from "node:test"
import { boardTab } from "../../src/board-stage.ts"
import { A, approvedSpecAndTask, tmpBoard } from "../helpers.ts"

test("answering the first of two questions keeps the Needs you since", () => {
  let t = Date.parse("2026-12-16T12:00:00.000Z")
  const fx = tmpBoard(() => new Date(t))
  const { task } = approvedSpecAndTask(fx)
  const b = fx.board
  b.claim("builder", A, task.id)
  const asked = "2026-12-16T12:05:00.000Z"
  const later = "2026-12-16T12:07:00.000Z"
  t = Date.parse(asked)
  b.block(A.session, task.id, "question", "Fixed or exponential backoff?")
  t = Date.parse(later)
  b.block(A.session, task.id, "question", "Max retry count?")
  t = Date.parse("2026-12-16T12:10:00.000Z")
  b.release(A.session, task.id)
  const card = () => boardTab(b, { now: new Date(t) }).columns.flatMap((column) => column.cards).find((item) => item.id === task.id)
  const before = card()
  assert.equal(before?.stage, "needs_you")
  assert.equal(before?.since, asked)
  const refs = b.events.filter((event) => event.type === "block" && event.data.id === task.id && event.data.kind === "question")
  t = Date.parse("2026-12-16T12:20:00.000Z")
  b.answer(task.id, "Exponential.", { ref: refs[0]!.seq, answeredBy: "owner" })
  const after = card()
  assert.equal(after?.stage, "needs_you")
  assert.equal(after?.since, before?.since)
  b.close()
})
