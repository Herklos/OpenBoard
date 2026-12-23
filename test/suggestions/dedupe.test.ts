import assert from "node:assert/strict"
import { test } from "node:test"
import { jaccard, nearDuplicate, normalise, tokenSet } from "../../src/suggestions/dedupe.ts"
import type { DedupeCandidate } from "../../src/suggestions/dedupe.ts"

test("normalise lowercases, strips punctuation and collapses spaces", () => {
  assert.equal(normalise("  Don't  weaken the test! "), "dont weaken the test")
  assert.equal(jaccard(tokenSet("Do not weaken tests"), tokenSet("do not weaken tests")), 1)
})

test("token-set Jaccard hits at 0.8 and misses below", () => {
  const hit = jaccard(tokenSet("move a flaky test to a new card"), tokenSet("move a flaky test to a new card now"))
  assert.ok(hit >= 0.8)
  const miss = jaccard(tokenSet("move a flaky test to a new card"), tokenSet("commit messages stay in the imperative"))
  assert.ok(miss < 0.8)
})

test("nearDuplicate prefers a refusal, then a rule, then a suggestion", () => {
  const text = "Shell snippets in docs use fish syntax"
  const rows: DedupeCandidate[] = [
    { kind: "rule", ref: "L1", text: "Shell snippets in docs use fish syntax." },
    { kind: "suggestion", ref: "S-0002", text: "Shell snippets in docs use fish syntax" },
    { kind: "refused", ref: "S-0001", text: "Shell snippets in docs use fish syntax", reason: "already local" },
  ]
  const refused = nearDuplicate(text, rows)
  assert.equal(refused?.kind, "refused")
  assert.equal(refused?.reason, "already local")
  const rule = nearDuplicate(text, rows.filter((row) => row.kind !== "refused"))
  assert.equal(rule?.kind, "rule")
  assert.equal(rule?.ref, "L1")
  assert.equal(nearDuplicate("Write commit subjects in the imperative", rows), undefined)
})
