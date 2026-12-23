import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ROOT } from "./helpers.ts"
import {
  SHOT_DRAWER_SIZES,
  SHOT_DRAWER_STATES,
  SHOT_HOME,
  SHOT_HOME_SIZES,
  SHOT_NEED_STATES,
  SHOT_OVERLAYS,
  SHOT_SCREENS,
  SHOT_SIZES,
  SHOT_THEMES,
} from "../src/web/shot-plan.ts"

test("web-shots exits 1 when chrome publishes no debug port", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-fake-chrome-"))
  const bin = join(dir, "chrome")
  writeFileSync(bin, "#!/bin/sh\nexec sleep 30\n")
  chmodSync(bin, 0o755)
  const child = spawn(process.execPath, [join(ROOT, "scripts/web-shots.mjs")], {
    cwd: ROOT,
    env: { ...process.env, CHROME: bin, SHOTS: dir },
  })
  let err = ""
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => { err += chunk })
  const code = await new Promise<number | null>((resolve) => child.on("exit", resolve))
  assert.doesNotMatch(err, /fixture:/)
  assert.equal(code, 1)
  assert.match(err, /chrome started without a debug port/)
})

test("web-shots runs axe on every capture and fails serious or critical violations", () => {
  const text = readFileSync(join(ROOT, "scripts/web-shots.mjs"), "utf8")
  assert.match(text, /axe\.run\(document/)
  assert.match(text, /impact === "serious" \|\| item\.impact === "critical"/)
  assert.match(text, /capturePng[\s\S]*axe/)
})

test("shot plan covers the main screens, drawers, composer, search and states", () => {
  assert.equal(SHOT_SCREENS.length, 8)
  assert.deepEqual(SHOT_SCREENS.map(([id]) => id), [
    "home", "needs", "board", "tasks", "specs", "activity", "stats", "agents",
  ])
  assert.deepEqual([...SHOT_OVERLAYS], ["card", "decision", "composer", "search", "states"])
  assert.deepEqual(SHOT_SIZES.map((row) => row.join("x")), ["390x844", "820x900", "1280x800"])
  assert.deepEqual([...SHOT_THEMES], ["light", "dark"])
  assert.deepEqual([...SHOT_NEED_STATES], ["queued", "stalled", "refused", "reject-validation"])
  const matrix = SHOT_SCREENS.length + SHOT_OVERLAYS.length
  assert.equal(matrix * SHOT_SIZES.length * SHOT_THEMES.length, 78)
  assert.equal(SHOT_HOME.length * SHOT_HOME_SIZES.length * SHOT_THEMES.length, 8)
  assert.deepEqual([...SHOT_DRAWER_STATES], ["blocked", "running", "review", "done"])
  assert.deepEqual(SHOT_DRAWER_SIZES.map((row) => row.join("x")), ["1280x800", "390x844"])
  assert.equal(SHOT_DRAWER_STATES.length * SHOT_DRAWER_SIZES.length * SHOT_THEMES.length, 16)
  const shots = readFileSync(join(ROOT, "scripts/web-shots.mjs"), "utf8")
  assert.match(shots, /SHOT_DRAWER_STATES/)
  assert.match(shots, /SHOT_DRAWER_SIZES/)
  assert.match(shots, /drawer-head/)
  assert.match(shots, /drawer-foot/)
  assert.match(shots, /drawer-body/)
})
