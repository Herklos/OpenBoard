import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, tmp } from "./helpers.ts"

test("the src typecheck fails on an undefined identifier", () => {
  const dir = tmp()
  writeFileSync(join(dir, "bad.ts"), "export const x = missingImport\n")
  const config = join(dir, "tsconfig.json")
  writeFileSync(config, JSON.stringify({
    extends: join(ROOT, "tsconfig.src.json"),
    compilerOptions: { typeRoots: [join(ROOT, "node_modules/@types")] },
    include: ["bad.ts"],
  }))
  const tsc = spawnSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", config], { encoding: "utf8" })
  const out = tsc.stdout + tsc.stderr
  assert.notEqual(tsc.status, 0, out)
  assert.match(out, /TS2304/)
})
