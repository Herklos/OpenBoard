import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"

test("the typecheck script runs a config that includes src", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: { typecheck: string } }
  assert.match(pkg.scripts.typecheck, /tsc -p clients\/tsconfig\.json/)
  assert.match(pkg.scripts.typecheck, /tsc -p tsconfig\.src\.json/)
  const ts = JSON.parse(readFileSync(join(ROOT, "tsconfig.src.json"), "utf8")) as {
    compilerOptions: { strict?: boolean; noEmit?: boolean; allowImportingTsExtensions?: boolean; types?: string[]; lib?: string[] }
    include?: string[]
  }
  assert.equal(ts.compilerOptions.strict, true)
  assert.equal(ts.compilerOptions.noEmit, true)
  assert.equal(ts.compilerOptions.allowImportingTsExtensions, true)
  assert.deepEqual(ts.compilerOptions.types, ["node"])
  assert.ok((ts.compilerOptions.lib ?? []).some((lib) => lib.toLowerCase() === "dom"))
  assert.ok((ts.include ?? []).some((pattern) => pattern.replaceAll("\\", "/").includes("src/**/*.ts")))
})
