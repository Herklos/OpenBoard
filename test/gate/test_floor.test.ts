import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { ROOT } from "../helpers.ts"

const floor = (input: string, min: number) => spawnSync("node", ["scripts/test-floor.mjs", String(min)], { cwd: ROOT, input, encoding: "utf8" })

test("the gate test floor fails when too few tests ran or no summary was printed", () => {
  const ok = floor("ℹ tests 1400\nℹ pass 1400\n", 1000)
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /1400 tests ran, floor 1000/)
  const few = floor("ℹ tests 11\nℹ pass 11\n", 1000)
  assert.equal(few.status, 1)
  assert.match(few.stderr, /11 tests ran, expected at least 1000/)
  assert.equal(floor("", 1000).status, 1)
})
