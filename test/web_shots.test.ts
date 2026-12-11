import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ROOT } from "./helpers.ts"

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
  assert.equal(code, 1)
  assert.match(err, /chrome started without a debug port/)
})

test("web-shots source covers drawer, composer, and queued Needs me states", () => {
  const source = readFileSync(join(ROOT, "scripts/web-shots.mjs"), "utf8")
  assert.match(source, /drawer/)
  assert.match(source, /composer/)
  assert.match(source, /queued/)
  assert.match(source, /dataset\.theme/)
  assert.doesNotMatch(source, /dataset\.scheme/)
})
