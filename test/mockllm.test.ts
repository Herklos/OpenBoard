import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"

test("the mock accepts a chat request that has no tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mock-"))
  const log = join(dir, "log")
  const child = spawn(process.execPath, [join(ROOT, "spikes/lib/mockllm.mjs"), "0", log], { stdio: ["ignore", "pipe", "pipe"] })
  const port = await new Promise<string>((resolve, reject) => {
    let buf = ""
    // Ceiling only: the mock signals listen by accepting; the deadline is not the normal wait.
    const timer = setTimeout(() => reject(new Error("mock did not listen")), 5000)
    child.stdout!.on("data", (c) => {
      buf += c
      const m = /mockllm (\d+)/.exec(buf)
      if (m) { clearTimeout(timer); resolve(m[1]!) }
    })
    child.on("exit", (code) => reject(new Error(`mock exited ${code}`)))
  })
  try {
    const r = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }),
    })
    assert.equal(r.status, 200)
    const body = await r.json() as { choices: { message: { content: string } }[] }
    assert.equal(body.choices[0]!.message.content, "ok")
  } finally {
    child.kill("SIGTERM")
  }
})
