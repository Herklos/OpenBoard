import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { waitForInbox } from "./helpers.ts"

test("waitForInbox fails when the child exits before an inbox file exists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-inbox-exit-"))
  const child = spawn(process.execPath, ["-e", "process.stdout.write('no deposit\\n'); process.exit(1)"])
  await assert.rejects(() => waitForInbox(dir, { child, timeout: 5_000 }), (error: unknown) => {
    assert.match(error instanceof Error ? error.message : String(error), /no deposit/)
    return true
  })
})
