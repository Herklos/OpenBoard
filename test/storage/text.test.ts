import assert from "node:assert/strict"
import { test } from "node:test"
import { isHeicName, isShot, lightboxCaption, tileLabel } from "../../src/web/app/attachments/heic/text.ts"
import { commitLive, usageBand, usageText, usageWarning } from "../../src/web/app/storage/text.ts"

test("usage text uses whole megabytes and a singular file", () => {
  assert.equal(usageText(0, 0), "0 KB of 1 GB · 0 files")
  assert.equal(usageText(500, 1), "1 KB of 1 GB · 1 file")
  assert.equal(usageText(312 * 1024 * 1024, 41), "312 MB of 1 GB · 41 files")
  const limit = 1073741824
  assert.equal(usageBand(limit * 0.89), "ok")
  assert.equal(usageBand(limit * 0.9), "warn")
  assert.equal(usageWarning("warn"), "Almost full. Uploads stop at 1 GB.")
  assert.equal(usageBand(limit), "full")
  assert.equal(usageWarning("full"), "Store full. New uploads are blocked.")
  assert.equal(usageWarning("ok"), undefined)
})

test("commit failure copy names gitignore only for that error", () => {
  assert.deepEqual(commitLive(500, "gitignore_failed"), { text: "Couldn't update .gitignore. Run openboard doctor --fix.", reload: false })
  assert.deepEqual(commitLive(409, "settings_stale"), { text: "Settings changed on disk. Reloaded — try again.", reload: true })
  assert.deepEqual(commitLive(409, "settings_unreadable", "Config is unreadable"), { text: "Config is unreadable", reload: false })
  assert.deepEqual(commitLive(400, "invalid"), { text: "Couldn't update attachment storage.", reload: false })
  assert.deepEqual(commitLive(401), { text: "Couldn't update attachment storage.", reload: false })
  assert.deepEqual(commitLive(405, "method", "Use GET"), { text: "Use GET", reload: false })
  assert.deepEqual(commitLive(0), { text: "Couldn't update attachment storage.", reload: false })
  assert.deepEqual(commitLive(500, "other", "Couldn't update .gitignore. Run openboard doctor --fix."), { text: "Couldn't update .gitignore. Run openboard doctor --fix.", reload: false })
})

test("HEIC names join the shot grid and the tile and caption copy", () => {
  assert.equal(isHeicName("IMG_4821.HEIC"), true)
  assert.equal(isHeicName("a.jpg"), false)
  assert.equal(isShot({ type: "image/png", name: "a.png" }), true)
  assert.equal(isShot({ type: "application/octet-stream", name: "IMG_4821.heic" }), true)
  assert.equal(isShot({ type: "application/octet-stream", name: "a.bin" }), false)
  const sr = ", added by you"
  assert.equal(tileLabel("IMG_4821.heic", 2.1 * 1024 * 1024, "preview", sr), "IMG_4821.heic, HEIC photo, 2.1 MB. Open preview., added by you")
  assert.equal(tileLabel("IMG_4822.heic", 2.1 * 1024 * 1024, "none", sr), "IMG_4822.heic, HEIC photo, 2.1 MB, no preview. Open., added by you")
  assert.equal(tileLabel("IMG_4822.heic", 2.1 * 1024 * 1024, "loading", sr), "IMG_4822.heic, added by you")
  assert.deepEqual(lightboxCaption("IMG_4821.heic", 2.1 * 1024 * 1024, "preview"), { alt: "Preview of IMG_4821.heic", line: "Preview of the original HEIC (2.1 MB)", download: "Download original" })
  assert.deepEqual(lightboxCaption("IMG_4821.heic", 2.1 * 1024 * 1024, "original"), { alt: "IMG_4821.heic", line: "Original HEIC · 2.1 MB" })
  assert.equal(lightboxCaption("IMG_4822.heic", 2.1 * 1024 * 1024, "none").heading, "No preview for this photo")
  assert.match(lightboxCaption("IMG_4822.heic", 2.1 * 1024 * 1024, "none").body, /Download it to open/)
  assert.match(lightboxCaption("IMG_4822.heic", 2.1 * 1024 * 1024, "none").download, /Download photo · 2\.1 MB/)
})
