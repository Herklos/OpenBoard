import assert from "node:assert/strict"
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { join } from "node:path"
import { loadConfig } from "../src/config.ts"
import { tmpBoard } from "./helpers.ts"

async function wait(ready: () => boolean) {
  const deadline = Date.now() + 5_000
  while (!ready() && Date.now() < deadline) await delay(10)
  assert.ok(ready())
}

test("config watcher debounces edits, keeps the last good config and watches agent files", async (t) => {
  const { watchConfig } = await import("../src/config-watch.ts")
  const { dir, board } = tmpBoard()
  board.close()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const boardDir = join(dir, "b")
  const path = join(boardDir, "config.yaml")
  const original = readFileSync(path, "utf8")
  const agentsDir = join(dir, ".opencode", "agents")
  mkdirSync(agentsDir, { recursive: true })
  let current = loadConfig(boardDir)
  const reloads: string[][] = []
  const recoveries: boolean[] = []
  const errors: string[] = []
  const agents: string[][] = []
  const watcher = watchConfig(boardDir, current, {
    debounceMs: 15, agentsDir,
    onConfig(config, changed, recovered) {
      current = config
      reloads.push(changed)
      recoveries.push(recovered)
    },
    onError(error) { errors.push(error) },
    onAgents(files) { agents.push(files) },
  })
  t.after(() => watcher.close())
  writeFileSync(path, original.replace("lease_minutes: 40", "lease_minutes: 41"))
  writeFileSync(path, original.replace("lease_minutes: 40", "lease_minutes: 42"))
  await wait(() => reloads.length > 0)
  assert.equal(current.leaseMinutes, 42)
  assert.deepEqual(reloads, [["lease_minutes"]])

  writeFileSync(path, "roles: [\n")
  await wait(() => errors.length > 0)
  assert.equal(current.leaseMinutes, 42)
  writeFileSync(path, "roles: [\n\n")
  writeFileSync(join(agentsDir, "builder.md"), "builder")
  await wait(() => agents.length > 0)
  assert.deepEqual(agents, [["builder.md"]])
  assert.equal(errors.length, 1)

  writeFileSync(path, original.replace("lease_minutes: 40", "lease_minutes: 42"))
  await wait(() => reloads.length > 1)
  assert.equal(current.leaseMinutes, 42)
  assert.deepEqual(reloads, [["lease_minutes"], []])
  assert.deepEqual(recoveries, [false, true])
  writeFileSync(path, readFileSync(path, "utf8") + "\n# comment only\n")
  writeFileSync(join(agentsDir, "builder.md"), "builder")
  await delay(45)
  assert.equal(reloads.length, 2)
  assert.equal(errors.length, 1)
  assert.equal(agents.length, 1)

  const workflow = join(boardDir, "workflows", "spec-change.yaml")
  const domain = join(boardDir, "domains", "engineering.yaml")
  writeFileSync(workflow + ".tmp", readFileSync(workflow, "utf8") + "\ntrigger: live\n")
  renameSync(workflow + ".tmp", workflow)
  writeFileSync(domain, readFileSync(domain, "utf8").replace(/^title:.*$/m, "title: Updated"))
  await wait(() => reloads.length > 2)
  assert.deepEqual(reloads[2], ["workflows", "domains"])

  writeFileSync(path, "sandbox: { deny_read: invalid }\n")
  await wait(() => errors.length > 1)
  assert.match(errors[1]!, /sandbox.deny_read/)
  assert.equal(current.domains.engineering?.title, "Updated")

  const models: string[][] = []
  watcher.close()
  const modelWatch = watchConfig(boardDir, current, {
    debounceMs: 15, agentsDir,
    onConfig() {},
    onAgents(_files, changedModels) { models.push(changedModels) },
  })
  t.after(() => modelWatch.close())
  const builder = join(agentsDir, "builder.md")
  const front = "---\nmodel: a/one\n---\n"
  const deadline = Date.now() + 5_000
  while (models.length === 0 && Date.now() < deadline) {
    writeFileSync(builder, front)
    const until = Date.now() + 100
    while (models.length === 0 && Date.now() < until) await delay(10)
  }
  assert.ok(models.length > 0)
  assert.deepEqual(models[0], ["builder"])
  writeFileSync(join(agentsDir, "builder.md"), "---\nmodel: a/one\ndescription: note\n---\n")
  await wait(() => models.length > 1)
  assert.deepEqual(models[1], [])
  writeFileSync(join(agentsDir, "builder.md"), "---\nmodel: b/two\ndescription: note\n---\n")
  await wait(() => models.length > 2)
  assert.deepEqual(models[2], ["builder"])
  writeFileSync(path, original.replace("lease_minutes: 40", "lease_minutes: 43"))
  await delay(45)
  assert.equal(reloads.length, 3)
})

test("the first valid repair emits recovery when invalid bytes land after the hash", async (t) => {
  const { watchConfig } = await import("../src/config-watch.ts")
  const { dir, board } = tmpBoard()
  board.close()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const boardDir = join(dir, "b")
  const path = join(boardDir, "config.yaml")
  const original = readFileSync(path, "utf8")
  const good = original.replace("lease_minutes: 40", "lease_minutes: 44")
  const hashed = good.replace("lease_minutes: 44", "lease_minutes: 45")
  let current = loadConfig(boardDir)
  const recoveries: boolean[] = []
  const errors: string[] = []
  let corrupt = false
  const watcher = watchConfig(boardDir, current, {
    debounceMs: 15,
    beforeLoad() {
      if (!corrupt) return
      corrupt = false
      writeFileSync(path, "roles: [\n")
    },
    onConfig(config, _changed, recovered) {
      current = config
      recoveries.push(recovered)
    },
    onError(error) {
      errors.push(error)
      writeFileSync(path, hashed)
    },
  })
  t.after(() => watcher.close())
  writeFileSync(path, good)
  await wait(() => current.leaseMinutes === 44)
  corrupt = true
  writeFileSync(path, hashed)
  await wait(() => errors.length === 1 && recoveries.includes(true))
  assert.equal(current.leaseMinutes, 45)
})
