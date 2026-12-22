import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { tmp, tmpProject } from "./helpers.ts"
import { Board } from "../src/store.ts"
import { addPlannerTaskWrite, loadConfig, removeLegacyRunnerTrigger } from "../src/config.ts"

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
  .filter((e) => e.isFile() && e.name !== ".config.lock")
  .map((e) => { const f = join(e.parentPath, e.name); return `${f} ${sha(readFileSync(f, "utf8"))} ${statSync(f).mtimeMs}` })
  .sort()

test("doctor lists providers outside the board and leaves the journal untouched", () => {
  const p = oldProject()
  const home = tmp()
  const xdgData = join(home, "data")
  writeFileSync(join(home, "opencode"), `#!/bin/sh
case "$*" in
  --version) echo 2.5.1 ;;
  'auth list --format json')
    pwd -P > "$HOME/auth-cwd"
    [ "$XDG_DATA_HOME" = "$HOME/data" ] || exit 1
    [ -z "$OPENCODE_CONFIG_DIR" ] || exit 1
    echo '[{"id":"xai"}]'
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 })
  const journal = p.at(".board/log")
  const before = snapshot(journal)
  const r = p.cli(["doctor"], {
    HOME: home,
    XDG_DATA_HOME: xdgData,
    PATH: home,
    OPENCODE_CONFIG_DIR: p.at(".opencode"),
    XAI_API_KEY: "",
  })

  const cwd = readFileSync(join(home, "auth-cwd"), "utf8").trim()
  assert.notEqual(cwd, realpathSync(p.dir))
  assert.equal(cwd, realpathSync(tmpdir()))
  assert.match(r.out, /providers:.*builder xai present/)
  assert.deepEqual(snapshot(journal), before)
})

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

test("doctor --fix replaces an unedited outdated config with empty runner triggers, with a backup, once", () => {
  const p = oldProject()
  const untouched = p.config
    .replace("writes: [spec_row, decision] # planner stays narrow", "writes: [spec_row, decision]")
    .replace("runner:\n", "runner:\n  triggers: []\n")
  writeFileSync(p.at(".board/config.yaml"), untouched)
  const install = JSON.parse(readFileSync(p.at(".board/install.json"), "utf8"))
  install.files[".board/config.yaml"] = sha(untouched)
  writeFileSync(p.at(".board/install.json"), JSON.stringify(install))
  const r = p.cli(["doctor", "--fix"])
  assert.equal(r.out.match(/fix \.board\/config\.yaml: updated/g)?.length, 1, r.out)
  assert.doesNotMatch(r.out, /kept \.board\/config\.yaml/)
  assert.equal(readFileSync(p.at(".board/config.yaml.bak-0.1.0"), "utf8"), untouched)
  const config = readFileSync(p.at(".board/config.yaml"), "utf8")
  assert.match(config, /writes: \[spec_row, decision, task\]/)
  assert.doesNotMatch(config, /triggers: \[\]/)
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

test("doctor reports the default runner and doctor --fix preserves runner settings", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const path = join(p.dir, ".board/config.yaml")
  const withRunner = readFileSync(path, "utf8")
  const without = withRunner.replace(/\nrunner:\n(?:  .*\n)+/, "\n")
  assert.doesNotMatch(without, /^runner:/m)
  writeFileSync(path, without)
  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, /ok\s+runner: enabled.*\(limits: 1 concurrent, 1 per role, 20 per UTC day\)/)
  assert.doesNotMatch(doctor.out, /warn\s+runner: not configured/)
  assert.match(p.cli(["doctor", "--fix"]).out, /nothing to fix/)
  assert.equal(readFileSync(path, "utf8"), without)

  const disabled = without + "runner:\n  enabled: false\n"
  writeFileSync(path, disabled)
  assert.match(p.cli(["doctor"]).out, /ok\s+runner: disabled in config \(runner\.enabled: false\)/)
  assert.match(p.cli(["doctor", "--fix"]).out, /nothing to fix/)
  assert.equal(readFileSync(path, "utf8"), disabled)
})

const legacyTrigger = "  triggers:\n    - { kind: task, step: builder.implement }\n"

test("doctor warns about the legacy trigger and --fix removes it with a backup", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const path = join(p.dir, ".board/config.yaml")
  const original = readFileSync(path, "utf8")
  const legacy = original.replace("runner:\n", "runner:\n" + legacyTrigger)
  writeFileSync(path, legacy)
  const installPath = join(p.dir, ".board/install.json")
  const install = JSON.parse(readFileSync(installPath, "utf8"))
  install.files[".board/config.yaml"] = sha(legacy)
  writeFileSync(installPath, JSON.stringify(install))
  const backup = path + ".bak-" + install.version

  const warning = /warn\s+runner:.*kind: task.*step: builder\.implement.*only matching eligible records start automatically.*others wait.*remove runner\.triggers.*openboard doctor --fix/
  assert.match(p.cli(["doctor"]).out, warning)
  const before = snapshot(p.dir)
  assert.match(p.cli(["doctor", "--fix", "--dry-run"]).out, /would fix \.board\/config\.yaml: updated/)
  assert.deepEqual(snapshot(p.dir), before)

  writeFileSync(backup, "existing")
  const blocked = snapshot(p.dir)
  assert.equal(p.cli(["doctor", "--fix"]).code, 1)
  assert.deepEqual(snapshot(p.dir), blocked)
  rmSync(backup)

  assert.match(p.cli(["doctor", "--fix"]).out, /fix \.board\/config\.yaml: updated/)
  assert.equal(readFileSync(backup, "utf8"), legacy)
  assert.equal(readFileSync(path, "utf8"), original)
  assert.doesNotMatch(p.cli(["doctor"]).out, /warn\s+runner:.*runner\.triggers/)
  assert.match(p.cli(["doctor", "--fix"]).out, /nothing to fix/)
})

test("doctor warns about custom triggers without offering to remove them", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const path = join(p.dir, ".board/config.yaml")
  const original = readFileSync(path, "utf8")
  for (const triggers of [
    "[{ kind: spec_row }, { kind: task }]",
    "[{ kind: task, step: builder.implement, status: queued }]",
  ]) {
    const config = original.replace("runner:\n", `runner:\n  triggers: ${triggers}\n`)
    writeFileSync(path, config)
    const warning = p.cli(["doctor"]).out.split("\n").find((line) => /warn\s+runner:.*runner\.triggers/.test(line))
    assert.ok(warning)
    assert.doesNotMatch(warning, /--fix/)
    assert.match(p.cli(["doctor", "--fix"]).out, /nothing to fix/)
    assert.equal(readFileSync(path, "utf8"), config)
  }
  for (const runner of ["runner:\n  triggers: []", "runner:\n  enabled: false\n" + legacyTrigger.trimEnd()]) {
    writeFileSync(path, original.replace(/runner:\n  enabled: true/, runner))
    assert.doesNotMatch(p.cli(["doctor"]).out, /warn\s+runner:.*runner\.triggers/)
  }
})

test("removeLegacyRunnerTrigger removes only the exact legacy list", () => {
  const cases: [string, string | undefined][] = [
    ["runner:\n" + legacyTrigger + "  max_concurrent: 2 # keep\n", "runner:\n  max_concurrent: 2 # keep\n"],
    ["runner: { enabled: true, triggers: [{ step: builder.implement, kind: task }], max_concurrent: 2 } # keep\n", "runner: { enabled: true, max_concurrent: 2 } # keep\n"],
    ["runner: { triggers: [{ kind: task, step: builder.implement }], enabled: true }\n", "runner: { enabled: true }\n"],
    ["runner:\n" + legacyTrigger.replace("- { kind: task, step: builder.implement }", "- kind: task\n      step: builder.implement"), "runner:\n  {}\n"],
    ...["[]", "[{ kind: spec_row, step: builder.implement }]", "[{ kind: task, step: builder.other }]",
      "[{ kind: task, step: builder.implement, status: queued }]", "[{ kind: task, step: builder.implement, extra: true }]",
      "[{ kind: task, step: builder.implement }, { kind: task }]"].map((triggers): [string, undefined] => [`runner:\n  triggers: ${triggers}\n`, undefined]),
    ["runner: { enabled: true }\n", undefined],
  ]
  for (const [input, want] of cases) assert.equal(removeLegacyRunnerTrigger(input), want, input)
})

test("doctor distinguishes a breaker stop file from a manual stop", () => {
  const p = oldProject()
  const stop = p.at(".board/runner.stop")
  const board = Board.open(p.log, loadConfig(p.at(".board")))
  board.note("runner_breaker_tripped", { role: "planner" })
  board.close()
  assert.doesNotMatch(p.cli(["doctor"]).out, /warn.*breaker tripped today/)
  writeFileSync(stop, "breaker\n")
  assert.match(p.cli(["doctor"]).out, /warn.*breaker tripped today.*openboard runner resume planner/)
  writeFileSync(stop, "")
  assert.match(p.cli(["doctor"]).out, /warn.*remove \.board\/runner.stop to start the runner/)
})

test("doctor reports suspended roles with their cause and resume command", () => {
  const p = oldProject()
  const board = Board.open(p.log, loadConfig(p.at(".board")))
  board.note("runner_suspended", { role: "planner", until: "2030-01-03T18:50:00.000Z", cause: { kind: "no_progress", message: "no claim" } })
  board.close()
  assert.match(p.cli(["doctor"]).out, /warn.*planner suspended until 2030-01-03 18:50 UTC.*no_progress.*openboard runner resume planner/)
})

test("doctor names ignored runner keys and reports a null runner once", () => {
  const p = oldProject()
  const config = p.at(".board/config.yaml")
  writeFileSync(config, p.config.replace("runner:\n", "runner:\n  extra: 1\n  typo: true\n"))
  assert.match(p.cli(["doctor"]).out, /warn.*extra.*typo.*ignored/)
  writeFileSync(config, p.config.replace(/^runner:\n(?: +[^\n]*\n)*/m, "runner: null\n"))
  assert.equal(p.cli(["doctor"]).out.match(/runner must be an object/g)?.length, 1)
})

test("fresh init uses class runner limits without an override warning", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.doesNotMatch(p.cli(["doctor"]).out, /overrides runner\.limits/)
})

test("doctor fixes legacy global runner limits and preserves the rest of the config", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const path = join(p.dir, ".board/config.yaml")
  const config = readFileSync(path, "utf8").replace(/^  (max_steps_per_session|idle_stop_seconds): .*\n/gm, "")
  const kept = config.replace("  limits:\n", "  # Keep these limits\n  limits:\n")
  const legacy = kept.replace("  limits:\n", "  max_steps_per_session: 30\n  idle_stop_seconds: 120 # old template\n  limits:\n")
  writeFileSync(path, legacy)
  const installPath = join(p.dir, ".board/install.json")
  const install = JSON.parse(readFileSync(installPath, "utf8"))
  install.files[".board/config.yaml"] = sha(legacy)
  writeFileSync(installPath, JSON.stringify(install))
  const backup = path + ".bak-" + install.version

  const { out } = p.cli(["doctor"])
  assert.match(out, /runner\.max_steps_per_session: 30 overrides runner\.limits.*openboard doctor --fix/)
  assert.match(out, /runner\.idle_stop_seconds: 120 overrides runner\.limits.*openboard doctor --fix/)
  assert.match(p.cli(["doctor", "--fix", "--dry-run"]).out, /would fix \.board\/config\.yaml: updated/)
  assert.equal(readFileSync(path, "utf8"), legacy)
  writeFileSync(backup, "existing")
  const blocked = snapshot(p.dir)
  assert.equal(p.cli(["doctor", "--fix"]).code, 1)
  assert.deepEqual(snapshot(p.dir), blocked)
  rmSync(backup)

  assert.match(p.cli(["doctor", "--fix"]).out, /fix \.board\/config\.yaml: updated/)
  assert.equal(readFileSync(backup, "utf8"), legacy)
  assert.equal(readFileSync(path, "utf8"), kept)
  assert.match(p.cli(["doctor", "--fix"]).out, /nothing to fix/)
})

test("doctor warns when global runner limits override configured class limits", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const path = join(p.dir, ".board/config.yaml")
  const config = readFileSync(path, "utf8")
  const globals = "  max_steps_per_session: 90\n  idle_stop_seconds: 45.5\n"
  const limits = "  limits:\n    manager: { max_steps_per_session: 60 }\n    executor: { idle_stop_seconds: 600 }\n    validator: { max_steps_per_session: 80 }\n"
  const withRunner = (settings: string) => config.replace(/^runner:\n(?: +[^\n]*\n)*/m, `runner:\n${settings}`)
  for (const settings of [globals, limits, globals + "  limits: {}\n"]) {
    writeFileSync(path, withRunner(settings))
    assert.doesNotMatch(p.cli(["doctor"]).out, /overrides runner\.limits/)
  }
  const combined = withRunner(globals + limits)
  writeFileSync(path, combined)
  const installPath = join(p.dir, ".board/install.json")
  const install = JSON.parse(readFileSync(installPath, "utf8"))
  install.files[".board/config.yaml"] = sha(combined)
  writeFileSync(installPath, JSON.stringify(install, null, 2) + "\n")
  const { out } = p.cli(["doctor", "--fix"])
  assert.match(out, /warn.*runner\.max_steps_per_session: 90 overrides runner\.limits for manager, validator\. Remove runner\.max_steps_per_session to use runner\.limits/)
  assert.match(out, /warn.*runner\.idle_stop_seconds: 45\.5 overrides runner\.limits for executor\. Remove runner\.idle_stop_seconds to use runner\.limits/)
  assert.equal(readFileSync(path, "utf8"), combined)
  assert.doesNotMatch(out, /openboard doctor --fix|fix \.board\/config\.yaml/)
})

test("doctor reports missing role models when the configured model check is enabled", () => {
  const p = oldProject()
  const config = p.at(".board/config.yaml")
  const agent = p.at(".opencode/agents/planner.md")
  writeFileSync(agent, readFileSync(agent, "utf8").replace(/^model:.*\n/m, ""))
  assert.match(p.cli(["doctor"]).out, /warn.*role planner has no configured model.*unknown.*planner\.md.*require_configured_model: false/)
  writeFileSync(config, p.config.replace("runner:\n", "runner:\n  require_configured_model: false\n"))
  assert.doesNotMatch(p.cli(["doctor"]).out, /role planner has no configured model/)
})

test("doctor repairs missing runtime directories and appends missing ignore lines with a backup", () => {
  const p = oldProject()
  const dirs = [".board/inbox", ".board/state"]
  for (const dir of dirs) rmSync(p.at(dir), { recursive: true, force: true })
  const ignore = readFileSync(p.at(".gitignore"), "utf8").replace(".board/runner.stop\n", "") + "# keep"
  writeFileSync(p.at(".gitignore"), ignore)
  const before = snapshot(p.dir)
  const report = p.cli(["doctor"]).out
  assert.match(report, /warn.*\.board\/inbox.*missing/)
  assert.match(report, /warn.*\.board\/state.*missing/)
  assert.match(report, /warn.*gitignore.*\.board\/runner.stop/)
  const dry = p.cli(["doctor", "--fix", "--dry-run"]).out
  for (const path of [...dirs, ".gitignore", ".gitignore.bak-0.1.0"])
    assert.ok(dry.includes(`would fix ${path}:`), dry)
  assert.deepEqual(snapshot(p.dir), before)
  for (const dir of dirs) assert.equal(existsSync(p.at(dir)), false)
  writeFileSync(p.at(".gitignore.bak-0.1.0"), "older")
  const guarded = snapshot(p.dir)
  assert.equal(p.cli(["doctor", "--fix"]).code, 1)
  assert.deepEqual(snapshot(p.dir), guarded)
  for (const dir of dirs) assert.equal(existsSync(p.at(dir)), false)
  rmSync(p.at(".gitignore.bak-0.1.0"))
  p.cli(["doctor", "--fix"])
  for (const dir of dirs) assert.ok(statSync(p.at(dir)).isDirectory())
  assert.equal(readFileSync(p.at(".gitignore.bak-0.1.0"), "utf8"), ignore)
  assert.equal(readFileSync(p.at(".gitignore"), "utf8"), ignore + "\n.board/runner.stop\n.board/inbox/\n")
  assert.match(p.cli(["doctor", "--fix"]).out, /nothing to fix/)
})
