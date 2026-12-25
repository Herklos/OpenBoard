import assert from "node:assert/strict"
import { test } from "node:test"
import { mapDecisionFault } from "../../apps/openboard/src/board/decision/fault.ts"

test("already_queued becomes Already decided in another tab", () => {
  const row = mapDecisionFault({ status: 409, code: "already_queued", outcome: "already_queued" })
  assert.equal(row.title, "Already decided in another tab")
  assert.equal(row.action, "reload")
  assert.doesNotMatch(row.title, /already_queued/)
})

test("409 stale version becomes This card changed since you opened it", () => {
  for (const code of ["stale_version", "stale_approval", "card_changed"]) {
    const row = mapDecisionFault({ status: 409, code })
    assert.equal(row.title, "This card changed since you opened it", code)
    assert.equal(row.action, "reload")
  }
})

test("not_allowed becomes a read-only message with no action", () => {
  const row = mapDecisionFault({ code: "not_allowed" })
  assert.equal(row.title, "This link can only read the board")
  assert.equal(row.action, undefined)
})

test("network and Failed to fetch become Not sent with Try again and Details", () => {
  for (const input of [
    { message: "Failed to fetch" },
    { code: "network", message: "Failed to fetch" },
    { outcome: "Failed to fetch" },
  ]) {
    const row = mapDecisionFault(input)
    assert.equal(row.title, "Not sent: the board server didn't answer")
    assert.equal(row.action, "retry")
    assert.equal(row.details, "Failed to fetch")
    assert.doesNotMatch(row.title, /Failed to fetch/)
  }
})

test("unknown codes become Something went wrong with the code in Details", () => {
  const row = mapDecisionFault({ code: "weird_code", outcome: "weird_code" })
  assert.equal(row.title, "Something went wrong")
  assert.equal(row.details, "weird_code")
})
