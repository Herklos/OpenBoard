import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ROOT } from "./helpers.ts"

const script = join(ROOT, "scripts/check-size.mjs")

const tree = () => {
  const dir = mkdtempSync(join(tmpdir(), "size-"))
  for (const name of ["src", "test", "scripts", "clients"]) mkdirSync(join(dir, name))
  return dir
}

const lines = (n: number) => "x\n".repeat(n)

const run = (dir: string, args: string[] = []) =>
  spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" })

const out = (r: ReturnType<typeof run>) => r.stdout + r.stderr

test("a new source file over 400 lines fails", () => {
  const dir = tree()
  writeFileSync(join(dir, "src/big.ts"), lines(401))
  const r = run(dir)
  assert.notEqual(r.status, 0)
  assert.match(out(r), /src\/big\.ts/)
  assert.match(out(r), /401/)
})

test("a test file at 500 lines passes and at 601 fails", () => {
  const dir = tree()
  writeFileSync(join(dir, "test/ok.test.ts"), lines(500))
  assert.equal(run(dir).status, 0)
  writeFileSync(join(dir, "test/big.test.ts"), lines(601))
  const r = run(dir)
  assert.notEqual(r.status, 0)
  assert.match(out(r), /test\/big\.test\.ts/)
})

test("a folder of 16 files fails", () => {
  const dir = tree()
  const pack = join(dir, "src/pack")
  mkdirSync(pack)
  for (let i = 0; i < 16; i++) writeFileSync(join(pack, `f${i}.ts`), "export {}\n")
  const r = run(dir)
  assert.notEqual(r.status, 0)
  assert.match(out(r), /src\/pack/)
  assert.match(out(r), /16/)
})

test("a baselined violation passes", () => {
  const dir = tree()
  writeFileSync(join(dir, "src/big.ts"), lines(450))
  writeFileSync(join(dir, "scripts/size-baseline.json"), JSON.stringify({ "src/big.ts": { lines: 450 } }))
  assert.equal(run(dir).status, 0, out(run(dir)))
})

test("a baselined violation that got worse fails", () => {
  const dir = tree()
  writeFileSync(join(dir, "src/big.ts"), lines(451))
  writeFileSync(join(dir, "scripts/size-baseline.json"), JSON.stringify({ "src/big.ts": { lines: 450 } }))
  const r = run(dir)
  assert.notEqual(r.status, 0)
  assert.match(out(r), /src\/big\.ts/)
})

test("a baselined entry that is now compliant fails until it is removed", () => {
  const dir = tree()
  writeFileSync(join(dir, "src/small.ts"), lines(10))
  writeFileSync(join(dir, "scripts/size-baseline.json"), JSON.stringify({ "src/small.ts": { lines: 450 } }))
  const r = run(dir)
  assert.notEqual(r.status, 0)
  assert.match(out(r), /remove/i)
  assert.match(out(r), /src\/small\.ts/)
})

test("excluded paths are ignored", () => {
  const dir = tree()
  const fixtures = join(dir, "test/fixtures")
  mkdirSync(fixtures)
  for (let i = 0; i < 20; i++) writeFileSync(join(fixtures, `f${i}.ts`), lines(700))
  mkdirSync(join(dir, "src/web"))
  writeFileSync(join(dir, "src/web/generated.ts"), lines(500))
  const evidence = join(dir, "src/evidence")
  mkdirSync(evidence)
  for (let i = 0; i < 20; i++) writeFileSync(join(evidence, `e${i}.ts`), lines(500))
  mkdirSync(join(dir, "src/dist"))
  writeFileSync(join(dir, "src/dist/out.js"), lines(500))
  mkdirSync(join(dir, "spikes"))
  writeFileSync(join(dir, "spikes/huge.mjs"), lines(900))
  assert.equal(run(dir).status, 0, out(run(dir)))
})

test("observe lives in src/observe and is off the size baseline", () => {
  const baseline = JSON.parse(readFileSync(join(ROOT, "scripts/size-baseline.json"), "utf8")) as Record<string, unknown>
  assert.equal(baseline["src/observe.ts"], undefined)
  const files = readdirSync(join(ROOT, "src/observe")).filter((name) => name.endsWith(".ts"))
  assert.ok(files.length > 1 && files.length <= 15)
  for (const name of files) {
    const text = readFileSync(join(ROOT, "src/observe", name), "utf8")
    const n = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length
    assert.ok(n <= 400, `${name} has ${n} lines`)
  }
  assert.equal(run(ROOT).status, 0, out(run(ROOT)))
})

test("the runner lives in src/runner and is off the size baseline", () => {
  const baseline = JSON.parse(readFileSync(join(ROOT, "scripts/size-baseline.json"), "utf8")) as Record<string, unknown>
  assert.equal(baseline["src/runner.ts"], undefined)
  const files = readdirSync(join(ROOT, "src/runner")).filter((name) => name.endsWith(".ts"))
  assert.ok(files.length > 1 && files.length <= 15)
  for (const name of files) {
    const text = readFileSync(join(ROOT, "src/runner", name), "utf8")
    const n = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length
    assert.ok(n <= 400, `${name} has ${n} lines`)
  }
  assert.equal(run(ROOT).status, 0, out(run(ROOT)))
})

test("apps and packages are in scope with the same limits", () => {
  for (const scope of ["apps", "packages"]) {
    const dir = tree()
    mkdirSync(join(dir, scope, "x/src"), { recursive: true })
    mkdirSync(join(dir, scope, "x/test"), { recursive: true })
    writeFileSync(join(dir, scope, "x/src/ok.ts"), lines(400))
    writeFileSync(join(dir, scope, "x/test/ok.test.ts"), lines(600))
    assert.equal(run(dir).status, 0, out(run(dir)))
    writeFileSync(join(dir, scope, "x/src/big.ts"), lines(401))
    writeFileSync(join(dir, scope, "x/test/big.test.ts"), lines(601))
    const pack = join(dir, scope, "x/pack")
    mkdirSync(pack)
    for (let i = 0; i < 16; i++) writeFileSync(join(pack, `f${i}.ts`), "export {}\n")
    const r = run(dir)
    assert.notEqual(r.status, 0)
    assert.match(out(r), new RegExp(`${scope}/x/src/big\\.ts has 401`))
    assert.match(out(r), new RegExp(`${scope}/x/test/big\\.test\\.ts has 601`))
    assert.match(out(r), new RegExp(`${scope}/x/pack has 16`))
  }
})

