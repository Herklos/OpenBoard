import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fixturePids, killFixtureChildren } from "./helpers.ts"

test("fixturePids reads ps and does not need /proc", () => {
  const dir = mkdtempSync(join(tmpdir(), "openboard-ps-"))
  const ps = join(dir, "ps")
  writeFileSync(ps, "#!/bin/sh\necho '424242 1 node unique-token-xyz'\n")
  chmodSync(ps, 0o755)
  const probe = spawnSync(process.execPath, ["--experimental-strip-types", "-e", `
    import { fixturePids } from ${JSON.stringify(new URL("./helpers.ts", import.meta.url).href)}
    const pids = fixturePids("unique-token-xyz")
    if (!pids.includes(424242)) {
      console.error(JSON.stringify(pids))
      process.exit(1)
    }
  `], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` } })
  assert.equal(probe.status, 0, probe.stderr || probe.stdout)
})

test("fixturePids finds a live child and killFixtureChildren clears it", async () => {
  const token = `obfix-${process.pid}-${Date.now()}`
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)", token], { stdio: "ignore" })
  assert.ok(child.pid)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(fixturePids(token).includes(child.pid))
  await killFixtureChildren(token)
  assert.deepEqual(fixturePids(token), [])
})
