import assert from "node:assert/strict"
import { test } from "node:test"
import { contextFooter, contextProblemsOf, contextSaveFromDraft, countLabel, noteDateLabel, noteDeleteCopy, overLimitMessage, READ_ONLY_REASON, saveFieldsLabel, savedLabel } from "../src/web/app/context-model.ts"

test("context copy matches the empty, saved, over-limit and read-only states", () => {
  assert.equal(countLabel(0, 150), "0 / 150")
  assert.equal(countLabel(4126, 4000), "4,126 / 4,000")
  assert.equal(overLimitMessage(4126, 4000), "4,126 of 4,000 characters. Remove 126 to save.")
  assert.deepEqual(contextProblemsOf({ pitch: "", stage: "", focus: "", guidance: "x".repeat(4001) }), ["guidance"])
  assert.equal(contextFooter({ problems: 1, saving: false, empty: false, savedAt: null, now: 0 }), "Fix 1 field to save")
  assert.equal(contextFooter({ problems: 2, saving: false, empty: false, savedAt: null, now: 0 }), "Fix 2 fields to save")
  assert.equal(contextFooter({ problems: 0, saving: true, empty: false, savedAt: null, now: 0 }), "Saving…")
  assert.equal(contextFooter({ problems: 0, saving: false, empty: true, savedAt: null, now: 0 }), "Not saved yet")
  assert.equal(savedLabel(new Date(0).toISOString(), 2 * 60 * 1000), "Saved 2 min ago")
  assert.equal(noteDateLabel("2026-12-05"), "5 Dec")
  assert.match(noteDeleteCopy({ title: "Release checklist", author: "releaser", date: "2026-12-05" }), /Release checklist/)
  assert.match(noteDeleteCopy({ title: "Release checklist", author: "releaser", date: "2026-12-05" }), /releaser, 5 Dec/)
  assert.equal(READ_ONLY_REASON, "Read-only link: this page was opened with --read-only.")
})

test("a draft save posts accepted and rejected decisions and the button counts the checks", () => {
  const checked = new Set(["pitch", "guidance"])
  assert.deepEqual(contextSaveFromDraft("dr-abc12345", 4, ["pitch", "focus", "guidance"], checked), {
    action: "context_save",
    draftId: "dr-abc12345",
    baseVersion: 4,
    fields: {
      pitch: { decision: "accepted" },
      focus: { decision: "rejected" },
      guidance: { decision: "accepted" },
    },
  })
  assert.equal(saveFieldsLabel(checked.size), "Save 2 fields")
  assert.equal(saveFieldsLabel(0), "Save 0 fields")
  assert.equal(saveFieldsLabel(1), "Save 1 field")
})
