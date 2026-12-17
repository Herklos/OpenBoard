import assert from "node:assert/strict"
import { test } from "node:test"
import { composerPayload } from "../../src/web/app/composer/payload.ts"
import { addIncoming, attachHint, attachLabel, fileBlocked, markDone, markError, markProgress, payloadAttachments, removeItem, type AttachItem } from "../../src/web/app/attachments/state.ts"
import { pasteShouldAttach } from "../../src/web/app/attachments/paste.ts"

const file = (key: string, size = 100, name = `${key}.txt`): AttachItem => ({ key, name, size, type: "text/plain", s: "up", p: 0 })

test("composerPayload keeps only finished attachments", () => {
  const items = markDone(markError(addIncoming([], [
    { key: "a", name: "ok.txt", size: 10, type: "text/plain" },
    { key: "b", name: "bad.txt", size: 10, type: "text/plain" },
  ]).items, "b"), "a", "a".repeat(64))
  const payload = composerPayload({
    id: "task",
    installed: ["engineering"],
    values: { title: "With files" },
    attachments: payloadAttachments(items),
  })
  assert.deepEqual(payload.attachments, [{ sha256: "a".repeat(64), name: "ok.txt" }])
  assert.equal("attachments" in composerPayload({ id: "idea", installed: ["projects"], values: { title: "None" }, attachments: [] }), false)
})

test("the attach reducer caps the tray, blocks File, and counts failures in the hint", () => {
  let items: AttachItem[] = []
  const added = addIncoming(items, [file("a", 20, "a.png"), file("b")])
  items = added.items
  assert.equal(added.added, 2)
  items = markProgress(items, "a", 40)
  assert.equal(items.find((item) => item.key === "a")?.p, 40)
  assert.equal(fileBlocked(items), true)
  assert.match(attachHint(items), /Waiting for 2 uploads/)
  items = markDone(items, "a", "c".repeat(64), "image/png")
  items = markError(items, "b")
  assert.equal(fileBlocked(items), false)
  assert.equal(attachHint(items), "1 file won't be attached.")
  assert.equal(payloadAttachments(items).length, 1)
  const many = addIncoming(items, Array.from({ length: 12 }, (_, index) => file(`n${index}`)))
  const live = many.items.filter((item) => item.s !== "err")
  assert.equal(live.length, 10)
  assert.equal(many.skipped, 3)
  assert.equal(attachLabel(many.items).text, "Attach 10/10")
  assert.equal(attachLabel(many.items).disabled, true)
  assert.equal(attachLabel(items).text, "Attach")
  const eight = addIncoming([], Array.from({ length: 8 }, (_, index) => file(`e${index}`))).items
  assert.equal(attachLabel(eight).text, "Attach 8/10")
  items = removeItem(items, "a")
  assert.equal(items.some((item) => item.key === "a"), false)
  const huge = addIncoming([], [{ key: "z", name: "movie.mov", size: 10 * 1024 * 1024 + 1, type: "video/quicktime" }])
  assert.equal(huge.items[0]?.err, "Over 10 MB")
  assert.equal(huge.items[0]?.s, "err")
  assert.equal(huge.added, 0)
})

test("image paste attaches and text paste in a field attaches nothing", () => {
  assert.equal(pasteShouldAttach({ fileCount: 1, textField: false, hasPlainText: false }), true)
  assert.equal(pasteShouldAttach({ fileCount: 1, textField: true, hasPlainText: false }), true)
  assert.equal(pasteShouldAttach({ fileCount: 1, textField: true, hasPlainText: true }), false)
  assert.equal(pasteShouldAttach({ fileCount: 0, textField: false, hasPlainText: true }), false)
})
