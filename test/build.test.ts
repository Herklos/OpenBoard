import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, tmp } from "./helpers.ts"

const build = (out: string) => execFileSync("node", [join(ROOT, "scripts/build.mjs"), out], { cwd: ROOT, stdio: "pipe" })

test("the build is deterministic: two builds are byte for byte identical", () => {
  const a = tmp(), b = tmp()
  build(a)
  build(b)
  assert.deepEqual(readdirSync(a).sort(), ["BUILD.json", "cli.js", "next.css", "next.html", "next.js", "plugin.js", "tui.js"])
  for (const f of readdirSync(a)) {
    if (f === "BUILD.json") {
      const left = JSON.parse(readFileSync(join(a, f), "utf8")) as { built_at: string; git_dirty: boolean }
      const right = JSON.parse(readFileSync(join(b, f), "utf8")) as { built_at: string; git_dirty: boolean }
      assert.match(left.built_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/)
      assert.match(right.built_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/)
      assert.equal(typeof left.git_dirty, "boolean")
      assert.equal(typeof right.git_dirty, "boolean")
      left.built_at = right.built_at = ""
      left.git_dirty = right.git_dirty = false
      assert.deepEqual(left, right)
      continue
    }
    assert.deepEqual(readFileSync(join(a, f)), readFileSync(join(b, f)), f)
  }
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

test("a rebuild replaces each output file instead of rewriting it in place", () => {
  const out = tmp()
  const inodes = () => readdirSync(out).sort().map((f) => [f, statSync(join(out, f)).ino])
  build(out)
  const first = inodes()
  build(out)
  assert.deepEqual(first.map(([f]) => f), ["BUILD.json", "cli.js", "next.css", "next.html", "next.js", "plugin.js", "tui.js"])
  for (const [i, [f, ino]] of inodes().entries()) assert.notEqual(ino, first[i]![1], f)
})
