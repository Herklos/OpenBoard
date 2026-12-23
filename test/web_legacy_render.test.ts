import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { ROOT } from "./helpers.ts"

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path))
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) out.push(path)
  }
  return out
}

test("the legacy web renderer is not part of the page", () => {
  assert.equal(existsSync(join(ROOT, "src/web/render.ts")), false)
  const hits = walk(join(ROOT, "src/web"))
    .filter((path) => path.endsWith("generated.ts") === false)
    .filter((path) => /from ["'][^"']*render\.ts["']/.test(readFileSync(path, "utf8")))
  assert.deepEqual(hits, [])
})
