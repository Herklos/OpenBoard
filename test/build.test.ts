import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, tmp } from "./helpers.ts"

const build = (out: string) => execFileSync("node", [join(ROOT, "scripts/build.mjs"), out], { cwd: ROOT, stdio: "pipe" })

test("the build is deterministic: two builds are byte for byte identical", () => {
  const a = tmp(), b = tmp()
  build(a)
  build(b)
  assert.deepEqual(readdirSync(a).sort(), ["BUILD.json", "cli.js", "plugin.js", "tui.js"])
  for (const f of readdirSync(a)) assert.deepEqual(readFileSync(join(a, f)), readFileSync(join(b, f)), f)
})

test("the installed plugin and the CLI import nothing from the project", () => {
  const dist = built()
  for (const f of ["plugin.js", "cli.js", "tui.js"]) {
    const src = readFileSync(join(dist, f), "utf8")
    const specs = [...src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]!)
    assert.deepEqual(specs.filter((s) => !s.startsWith("node:")), [], f)
  }
})

test("the bundled plugin is a plain opencode V2 plugin object", async () => {
  const p = (await import(join(built(), "plugin.js"))).default
  assert.equal(p.id, "openboard")
  assert.equal(typeof p.setup, "function")
})
