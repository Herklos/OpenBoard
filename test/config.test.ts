import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { loadConfig, parseRunner, parseSandbox, retrySeconds } from "../src/config.ts"
import { tmp } from "./helpers.ts"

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
