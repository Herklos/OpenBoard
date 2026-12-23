import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig, parseDomain, parseRole, parseRunner, parseSandbox, retrySeconds } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { projectionFacts, statusData, statusText } from "../src/status.ts"
import { ROOT, tmp } from "./helpers.ts"

test("server.lock_retry_seconds defaults to 5 and clamps to 1..60", () => {
  assert.equal(retrySeconds(undefined), 5)
  assert.equal(retrySeconds(5), 5)
  assert.equal(retrySeconds(1), 1)
  assert.equal(retrySeconds(60), 60)
  assert.equal(retrySeconds(0), 1)
  assert.equal(retrySeconds(-4), 1)
  assert.equal(retrySeconds(61), 60)
  assert.equal(retrySeconds(10_000), 60)
  const dir = tmp()
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "config.yaml"), "server:\n  lock_retry_seconds: 0\n")
    assert.equal(loadConfig(dir).lockRetrySeconds, 1)
    writeFileSync(join(dir, "config.yaml"), "server:\n  lock_retry_seconds: 61\n")
    assert.equal(loadConfig(dir).lockRetrySeconds, 60)
    writeFileSync(join(dir, "config.yaml"), "server:\n  lock_retry_seconds: 5\n")
    assert.equal(loadConfig(dir).lockRetrySeconds, 5)
    rmSync(join(dir, "config.yaml"))
    assert.equal(loadConfig(dir).lockRetrySeconds, 5)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("global domains alone allow empty workflows and Home requires its builtin", () => {
  const base = `
title: Global
summary: Questions
icon: home
ready: Question
done: Answer
skills: {manager: orchestrate, executor: orchestrate, validator: orchestrate}
grants: {tools: [read], reads: ["*"], writes: []}
roles: {primary: {class: manager, mode: interactive}}
screens: [{id: home, title: Home, layout: home, builtin: home}]
workflows: []
`
  assert.equal(parseDomain("general", base + "scope: global\n").roles?.primary?.mode, "interactive")
  assert.throws(() => parseDomain("general", base))
  assert.throws(() => parseDomain("general", base.replace(", builtin: home", "") + "scope: global\n"), /screens/)
  assert.throws(() => parseDomain("general", base + "scope: other\n"))
  assert.ok(parseRole("primary", { class: "manager", mode: "other" }).error)
})

test("runner signal sources are optional, unique and exclude runner", () => {
  assert.deepEqual(parseRunner({ signals: { sources: ["ci", "log_probe-1"] } }).signals?.sources, ["ci", "log_probe-1"])
  assert.deepEqual(parseRunner({ signals: { incident_after: 2, sources: [] } }).signals, { incident_after: 2, sources: [] })
  for (const sources of ["ci", ["runner"], ["Bad"], ["ci", "ci"], ["a".repeat(33)], [1]])
    assert.match(parseRunner({ signals: { sources } }).error ?? "", /^runner\.signals\.sources/)
})

test("sandbox.network and sandbox.env_allow are parsed and checked", () => {
  assert.deepEqual(parseSandbox(undefined), { deny_read: [], allow_read: [], network: "allow", env_allow: [] })
  assert.deepEqual(parseSandbox({ network: "deny", env_allow: ["GOPATH", "MY_TOOL_*"] }), { deny_read: [], allow_read: [], network: "deny", env_allow: ["GOPATH", "MY_TOOL_*"] })
  assert.match(parseSandbox({ network: "off" }).error ?? "", /network must be allow or deny/)
  assert.match(parseSandbox({ env_allow: "PATH" }).error ?? "", /env_allow must be a list/)
  assert.match(parseSandbox({ env_allow: ["$(id)"] }).error ?? "", /not a variable name/)
})

const DOMAIN = `title: Engineering
summary: Build
icon: code
ready: ready
done: done
skills: {manager: plan, executor: build, validator: verify}
grants: {tools: [], reads: [], writes: []}
workflows: [coding-task]
roles:
  builder:
    class: executor
    writes: [task]
    isolation: worktree
    children: { task: 1 }
    check: "npm test"
    runner: { max_steps_per_session: 10 }
`

test("doctor warns when config.yaml drops a domain role field", () => {
  const dir = tmp()
  const board = join(dir, ".board")
  mkdirSync(join(board, "domains"), { recursive: true })
  writeFileSync(join(board, "domains/engineering.yaml"), DOMAIN)
  const doctor = () => {
    const r = spawnSync(process.execPath, [join(ROOT, "src/main.ts"), "doctor"], { cwd: dir, encoding: "utf8" })
    return r.stdout + r.stderr
  }
  const ignored = (field: string) =>
    `roles.builder.${field} in .board/domains/engineering.yaml is ignored because .board/config.yaml defines roles.builder; move it to config.yaml`
  writeFileSync(join(board, "config.yaml"), "roles:\n  builder:\n    class: executor\n    writes: [task]\n    check: \"npm test\"\n")
  const warned = doctor()
  for (const field of ["isolation", "children", "runner"]) assert.match(warned, new RegExp(`warn\\s+roles: ${ignored(field).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  assert.doesNotMatch(warned, /roles\.builder\.check in/)
  const loaded = loadConfig(board)
  assert.equal(loaded.roles.builder?.isolation, undefined)
  assert.deepEqual(loaded.warnings, ["isolation", "children", "runner"].map(ignored))
  mkdirSync(join(board, "log"), { recursive: true })
  const open = Board.open(join(board, "log/events.ndjson"), loaded)
  try {
    assert.match(statusText(statusData(open, projectionFacts(open))), /Needs attention:[\s\S]*roles\.builder\.isolation in \.board\/domains\/engineering\.yaml is ignored/)
  } finally { open.close() }

  writeFileSync(join(board, "config.yaml"), "roles:\n  builder:\n    class: executor\n    writes: [task]\n    isolation: worktree\n    children: { task: 1 }\n    check: \"npm test\"\n    runner: { max_steps_per_session: 10 }\n")
  assert.doesNotMatch(doctor(), /is ignored because/)
  assert.equal(loadConfig(board).warnings, undefined)
  assert.equal(loadConfig(board).roles.builder?.isolation, "worktree")

  writeFileSync(join(board, "config.yaml"), "lease_minutes: 40\n")
  assert.doesNotMatch(doctor(), /is ignored because/)
  assert.equal(loadConfig(board).roles.builder?.isolation, "worktree")

  writeFileSync(join(board, "config.yaml"), "roles:\n  builder:\n    class: executor\n    writes: [task]\n")
  rmSync(join(board, "domains/engineering.yaml"))
  assert.doesNotMatch(doctor(), /is ignored because/)
  rmSync(dir, { recursive: true, force: true })
})
