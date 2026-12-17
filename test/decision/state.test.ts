import assert from "node:assert/strict"
import { test } from "node:test"
import { decisionOf } from "../../src/web/app/decision/state.ts"
import type { InboxItem } from "../../src/web/app/data.ts"
import type { RefusedFile } from "../../src/web/app/rejected/model.ts"

const item = (patch: Partial<InboxItem>): InboxItem => ({ requestId: "r1", action: "approve", targetId: "S-1", state: "queued", ageMs: 1000, ...patch })
const refused = (patch: Partial<RefusedFile>): RefusedFile => ({
  id: "r1", action: "approve", target: "S-1", message: "too late", next: "", code: "stale_approval", path: "", ageMs: 1000, ids: [], ...patch,
})

test("idle when nothing is waiting", () => {
  assert.equal(decisionOf({ id: "S-1", items: [], refused: [], writerAlive: true, now: 0 }).kind, "idle")
})

test("queued, slow at 10000 ms, and offline follow the writer", () => {
  const queued = decisionOf({ id: "S-1", items: [item({ ageMs: 9999 })], refused: [], writerAlive: true, now: 0 })
  assert.equal(queued.kind, "queued")
  assert.equal(queued.action, "approve")
  const slow = decisionOf({ id: "S-1", items: [item({ ageMs: 10000 })], refused: [], writerAlive: true, now: 0 })
  assert.equal(slow.kind, "slow")
  const offline = decisionOf({ id: "S-1", items: [item({ ageMs: 10 })], refused: [], writerAlive: false, now: 0 })
  assert.equal(offline.kind, "offline")
  const reject = decisionOf({ id: "S-1", items: [item({ action: "reject", ageMs: 10 })], refused: [], writerAlive: true, now: 0 })
  assert.equal(reject.kind, "queued")
  assert.equal(reject.action, "reject")
})

test("a refusal maps known codes and falls back to the message", () => {
  const stale = decisionOf({ id: "S-1", items: [], refused: [refused({ code: "stale_approval", message: "raw" })], writerAlive: true, now: 0 })
  assert.equal(stale.kind, "refused")
  assert.equal(stale.action, "approve")
  assert.equal(stale.reason, "The card changed before your decision arrived.")
  for (const code of ["card_changed", "not_awaiting_approval"]) {
    const row = decisionOf({ id: "S-1", items: [], refused: [refused({ code })], writerAlive: true, now: 0 })
    assert.equal(row.reason, "The card changed before your decision arrived.")
  }
  const message = decisionOf({ id: "S-1", items: [], refused: [refused({ code: "other", message: "Not allowed." })], writerAlive: false, now: 0 })
  assert.equal(message.reason, "Not allowed.")
  const empty = decisionOf({ id: "S-1", items: [], refused: [refused({ code: "other", message: "" })], writerAlive: true, now: 0 })
  assert.equal(empty.reason, "The board refused it.")
  const reject = decisionOf({ id: "S-1", items: [], refused: [refused({ action: "reject", code: "other", message: "No." })], writerAlive: true, now: 0 })
  assert.equal(reject.action, "reject")
  assert.equal(reject.reason, "No.")
})

test("a refusal is ignored when a decision is queued, too old, or for someone else", () => {
  const queued = decisionOf({ id: "S-1", items: [item({})], refused: [refused({})], writerAlive: true, now: 0 })
  assert.equal(queued.kind, "queued")
  const old = decisionOf({ id: "S-1", items: [], refused: [refused({ ageMs: 600001 })], writerAlive: true, now: 0 })
  assert.equal(old.kind, "idle")
  const other = decisionOf({ id: "S-1", items: [], refused: [refused({ target: "S-2" })], writerAlive: true, now: 0 })
  assert.equal(other.kind, "idle")
  const otherAction = decisionOf({ id: "S-1", items: [], refused: [refused({ action: "requeue" })], writerAlive: true, now: 0 })
  assert.equal(otherAction.kind, "idle")
  const newest = decisionOf({
    id: "S-1",
    items: [],
    refused: [refused({ ageMs: 5000, message: "older", code: "other" }), refused({ id: "r2", ageMs: 100, message: "newer", code: "other" })],
    writerAlive: true,
    now: 0,
  })
  assert.equal(newest.reason, "newer")
})

test("a newer done decision hides an older refusal", () => {
  const hidden = decisionOf({
    id: "S-1",
    items: [item({ state: "done", ageMs: 100 })],
    refused: [refused({ ageMs: 1000 })],
    writerAlive: true,
    now: 5000,
  })
  assert.equal(hidden.kind, "idle")
  const older = decisionOf({
    id: "S-1",
    items: [item({ state: "done", ageMs: 5000 })],
    refused: [refused({ ageMs: 1000 })],
    writerAlive: true,
    now: 5000,
  })
  assert.equal(older.kind, "refused")
  const queued = decisionOf({
    id: "S-1",
    items: [item({ state: "queued", ageMs: 50 })],
    refused: [refused({ ageMs: 1000 })],
    writerAlive: true,
    now: 5000,
  })
  assert.equal(queued.kind, "queued")
})

test("a refusal older than sentAt is hidden", () => {
  const hidden = decisionOf({
    id: "S-1",
    items: [],
    refused: [refused({ ageMs: 4000 })],
    writerAlive: true,
    sentAt: 8000,
    now: 10000,
  })
  assert.equal(hidden.kind, "idle")
  const fresh = decisionOf({
    id: "S-1",
    items: [],
    refused: [refused({ ageMs: 500 })],
    writerAlive: true,
    sentAt: 8000,
    now: 10000,
  })
  assert.equal(fresh.kind, "refused")
})

test("a card that is not awaiting a decision never shows a refusal", () => {
  const hidden = decisionOf({
    id: "S-1",
    items: [],
    refused: [refused({})],
    writerAlive: true,
    awaiting: false,
    now: 0,
  })
  assert.equal(hidden.kind, "idle")
  const waiting = decisionOf({
    id: "S-1",
    items: [],
    refused: [refused({})],
    writerAlive: true,
    awaiting: true,
    now: 0,
  })
  assert.equal(waiting.kind, "refused")
})
