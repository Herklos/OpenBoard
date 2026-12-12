import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpProject } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { addPlannerTaskWrite, enableRunnerInConfig, loadConfig } from "../src/config.ts"

const sha = (s: string) => createHash("sha256").update(s).digest("hex")
const OLD_PLUGIN = "// plugin 0.1.0\n"

function oldProject() {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const at = (path: string) => join(p.dir, path)
  const board = Board.open(p.log, loadConfig(at(".board")))
  board.file({ kind: "spec_row", title: "Retries are bounded" }, "planner")
  board.close()

  writeFileSync(at(".opencode/plugins/openboard.js"), OLD_PLUGIN)
  const install = JSON.parse(readFileSync(at(".board/install.json"), "utf8"))
  install.version = "0.1.0"
  install.files[".opencode/plugins/openboard.js"] = sha(OLD_PLUGIN)
  writeFileSync(at(".board/install.json"), JSON.stringify(install, null, 2) + "\n")

  const flow = ".board/workflows/spec-change.yaml"
  const oldFlow = readFileSync(at(flow), "utf8").split("  - step: planner.split_tasks")[0]!
  writeFileSync(at(flow), oldFlow)
  const manifest = JSON.parse(readFileSync(at(".board/domains/installed.json"), "utf8"))
  manifest.domains.engineering.files[flow] = sha(oldFlow)
  writeFileSync(at(".board/domains/installed.json"), JSON.stringify(manifest, null, 2) + "\n")

  const config = readFileSync(at(".board/config.yaml"), "utf8")
    .replace("# OpenBoard config.", "# mine: keep this comment.")
    .replace("writes: [spec_row, decision, task]", "writes: [spec_row, decision] # planner stays narrow")
  writeFileSync(at(".board/config.yaml"), config)
  writeFileSync(at(".opencode/agents/builder.md"), readFileSync(at(".opencode/agents/builder.md"), "utf8") + "\nmy rule\n")
  writeFileSync(at(".gitignore"), readFileSync(at(".gitignore"), "utf8").replace(".board/inbox/\n", ""))
  return { ...p, at, config }
}

const snapshot = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => { const f = join(e.parentPath, e.name); return `${f} ${sha(readFileSync(f, "utf8"))} ${statSync(f).mtimeMs}` })
  .sort()

test("doctor --fix migrates an old install, keeps what is yours and never touches the journal", () => {
  const p = oldProject()
  const logBefore = snapshot(p.at(".board/log"))
  const agent = readFileSync(p.at(".opencode/agents/builder.md"), "utf8")
  const r = p.cli(["doctor", "--fix"])
  assert.match(r.out, /fix \.board\/config\.yaml: updated/)
  assert.doesNotMatch(r.out, /kept \.board\/config\.yaml/)
  assert.match(r.out, /fix .*openboard\.js/)

  const config = readFileSync(p.at(".board/config.yaml"), "utf8")
  assert.equal(config, p.config.replace("writes: [spec_row, decision] #", "writes: [spec_row, decision, task] #"))
  assert.equal(readFileSync(p.at(".board/config.yaml.bak-0.1.0"), "utf8"), p.config)
  assert.notEqual(readFileSync(p.at(".opencode/plugins/openboard.js"), "utf8"), OLD_PLUGIN)
  assert.match(readFileSync(p.at(".board/workflows/spec-change.yaml"), "utf8"), /planner\.split_tasks/)
  assert.equal(readFileSync(p.at(".opencode/agents/builder.md"), "utf8"), agent)
  assert.match(readFileSync(p.at(".gitignore"), "utf8"), /^\.board\/inbox\/$/m)
  const install = JSON.parse(readFileSync(p.at(".board/install.json"), "utf8"))
  assert.notEqual(install.version, "0.1.0")
  assert.equal(install.files[".opencode/plugins/openboard.js"], sha(readFileSync(p.at(".opencode/plugins/openboard.js"), "utf8")))
  assert.deepEqual(snapshot(p.at(".board/log")), logBefore)

  const again = p.cli(["doctor", "--fix"])
  assert.match(again.out, /nothing to fix/)
  assert.doesNotMatch(again.out, /newer version|warn\s+(roles|workflow|inbox)/)
  assert.deepEqual(readdirSync(p.at(".board")).filter((f) => f.includes(".bak-")), ["config.yaml.bak-0.1.0"])
})

test("doctor --fix --dry-run prints the plan and writes nothing", () => {
  const p = oldProject()
  const before = snapshot(p.dir)
  const r = p.cli(["doctor", "--fix", "--dry-run"])
  assert.match(r.out, /would fix .*\.board\/config\.yaml/)
  assert.match(r.out, /would fix .*\.board\/config\.yaml\.bak-0\.1\.0/)
  assert.match(r.out, /would fix .*\.gitignore/)
  assert.deepEqual(snapshot(p.dir), before)
})

test("doctor --fix refuses to overwrite an existing backup and --dry-run alone is a usage error", () => {
  const p = oldProject()
  writeFileSync(p.at(".board/config.yaml.bak-0.1.0"), "older")
  const before = snapshot(p.dir)
  const r = p.cli(["doctor", "--fix"])
  assert.notEqual(r.code, 0)
  assert.match(r.out, /config\.yaml\.bak-0\.1\.0 already exists/)
  assert.deepEqual(snapshot(p.dir), before)
  const usage = p.cli(["doctor", "--dry-run"])
  assert.notEqual(usage.code, 0)
  assert.match(usage.out, /--fix/)
})

test("doctor --fix replaces an outdated config that was never edited, with a backup, once", () => {
  const p = oldProject()
  const untouched = p.config.replace("writes: [spec_row, decision] # planner stays narrow", "writes: [spec_row, decision]")
  writeFileSync(p.at(".board/config.yaml"), untouched)
  const install = JSON.parse(readFileSync(p.at(".board/install.json"), "utf8"))
  install.files[".board/config.yaml"] = sha(untouched)
  writeFileSync(p.at(".board/install.json"), JSON.stringify(install))
  const r = p.cli(["doctor", "--fix"])
  assert.equal(r.out.match(/fix \.board\/config\.yaml: updated/g)?.length, 1, r.out)
  assert.doesNotMatch(r.out, /kept \.board\/config\.yaml/)
  assert.equal(readFileSync(p.at(".board/config.yaml.bak-0.1.0"), "utf8"), untouched)
  assert.match(readFileSync(p.at(".board/config.yaml"), "utf8"), /writes: \[spec_row, decision, task\]/)
})

test("addPlannerTaskWrite edits only the planner writes list, in flow or block style", () => {
  const cases: [string, string | undefined][] = [
    ["roles:\n  planner:\n    writes: [spec_row] # keep\n  builder:\n    writes: [task]\n", "roles:\n  planner:\n    writes: [spec_row, task] # keep\n  builder:\n    writes: [task]\n"],
    ["roles:\n  planner:\n    writes: []\n", "roles:\n  planner:\n    writes: [task]\n"],
    ["roles:\n  planner:\n    writes:\n      - spec_row # one\n    skill: plan\n", "roles:\n  planner:\n    writes:\n      - spec_row # one\n      - task\n    skill: plan\n"],
    ["roles:\n  planner:\n    writes: [\n      spec_row,\n      decision, # last\n    ]\n", "roles:\n  planner:\n    writes: [\n      spec_row,\n      decision, task # last\n    ]\n"],
    ["roles:\n  planner:\n    writes: [spec_row,]\n", "roles:\n  planner:\n    writes: [spec_row, task]\n"],
    ["roles:\r\n  planner:\r\n    writes:\r\n      - spec_row\r\n", "roles:\r\n  planner:\r\n    writes:\r\n      - spec_row\r\n      - task\r\n"],
    ["roles:\n  planner:\n    writes: [spec_row, task]\n", undefined],
    ["roles:\n  builder:\n    writes: []\n", undefined],
    ["roles: [", undefined],
  ]
  for (const [input, want] of cases) assert.equal(addPlannerTaskWrite(input), want, input)
})

test("doctor --fix leaves an aliased planner writes list for a hand edit", () => {
  const p = oldProject()
  const config = `x-writes: &w [spec_row, decision]\n` + p.config.replace("writes: [spec_row, decision] # planner stays narrow", "writes: *w")
  writeFileSync(p.at(".board/config.yaml"), config)
  const r = p.cli(["doctor", "--fix"])
  assert.match(r.out, /kept \.board\/config\.yaml: add task to roles\.planner\.writes by hand/)
  assert.equal(readFileSync(p.at(".board/config.yaml"), "utf8"), config)
  assert.ok(!existsSync(p.at(".board/config.yaml.bak-0.1.0")))
})

test("doctor --fix never writes the backup outside .board, whatever install.json says", () => {
  const p = oldProject()
  const install = JSON.parse(readFileSync(p.at(".board/install.json"), "utf8"))
  install.version = "x/../../../escaped"
  writeFileSync(p.at(".board/install.json"), JSON.stringify(install))
  const r = p.cli(["doctor", "--fix"])
  assert.match(r.out, /fix \.board\/config\.yaml: updated/)
  assert.ok(existsSync(p.at(".board/config.yaml.bak-unknown")))
  assert.ok(!existsSync(join(p.dir, "..", "escaped")))
})

test("enableRunnerInConfig adds runner.enabled only when the key is absent", () => {
  assert.equal(enableRunnerInConfig("lease_minutes: 40\n"), "lease_minutes: 40\nrunner:\n  enabled: true\n")
  assert.equal(enableRunnerInConfig("runner:\n  enabled: false\n"), undefined)
  assert.equal(enableRunnerInConfig("runner:\n  enabled: true\n"), undefined)
})

test("doctor --fix adds runner.enabled when the runner key is missing and leaves an explicit false alone", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const at = (path: string) => join(p.dir, path)
  const withRunner = readFileSync(at(".board/config.yaml"), "utf8")
  const without = withRunner.replace(/\nrunner:\n(?:  .*\n)+/, "\n")
  assert.doesNotMatch(without, /^runner:/m)
  writeFileSync(at(".board/config.yaml"), without)
  const warned = p.cli(["doctor"])
  assert.match(warned.out, /warn\s+runner: not configured; new boards enable it/)
  const fixed = p.cli(["doctor", "--fix"])
  assert.match(fixed.out, /fix \.board\/config\.yaml: updated/)
  assert.match(readFileSync(at(".board/config.yaml"), "utf8"), /^runner:\n  enabled: true$/m)
  writeFileSync(at(".board/config.yaml"), without + "runner:\n  enabled: false\n")
  const disabled = p.cli(["doctor"])
  assert.match(disabled.out, /ok\s+runner: disabled in config \(runner\.enabled: false\)/)
  const again = p.cli(["doctor", "--fix"])
  assert.match(again.out, /nothing to fix/)
  assert.match(readFileSync(at(".board/config.yaml"), "utf8"), /^runner:\n  enabled: false$/m)
})
