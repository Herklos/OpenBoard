import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { installDomain, removeDomain } from "../src/domain.ts"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { ROOT, tmpProject } from "./helpers.ts"

const main = join(ROOT, "src/main.ts")
const templates = join(ROOT, "templates")

function runUp(cwd: string): { child: ChildProcess; out: () => string } {
  let out = ""
  const child = spawn(process.execPath, [main, "up", "--port", "0", "--no-opencode"], {
    cwd,
    env: { ...process.env, OPENBOARD_OPENCODE_BIN: "/nonexistent/opencode" },
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout?.setEncoding("utf8")
  child.stderr?.setEncoding("utf8")
  child.stdout?.on("data", (c) => { out += c })
  child.stderr?.on("data", (c) => { out += c })
  return { child, out: () => out }
}

test("a running server journals a live domain install and removal, and openboard up shows the new set", async (t) => {
  const { default: plugin } = await import("../src/plugin.ts")
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const saved = process.env
  process.env = { ...saved, HOME: p.dir, XDG_CONFIG_HOME: join(p.dir, "config"), XDG_DATA_HOME: join(p.dir, "data"), XDG_STATE_HOME: join(p.dir, "state"), OPENBOARD_UNSAFE_NO_SANDBOX: "1", OPENBOARD_OPENCODE_BIN: "/nonexistent/opencode" }
  const ctx = {
    location: { directory: p.dir },
    tool: { transform() {}, hook() {} },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    shell: { hook() {} }, permission: { hook() {} },
    storage: { get: async () => undefined, set: async () => {} },
    session: { list: async () => [], update: async () => {}, create: async () => ({ id: "s-approvals" }), get: async () => ({}), context: async () => [], form: { create: async () => ({ id: "f1" }), cancel: async () => {} } },
    event: { subscribe: async function* () {} },
    agent: { get: async () => ({ data: {} }) },
  }
  let close: (() => Promise<void>) | undefined
  let up: ReturnType<typeof runUp> | undefined
  const read = () => {
    const board = Board.openReadOnly(p.log, loadConfig(join(p.dir, ".board")))
    const events = board.events
    board.close()
    return events
  }
  const named = (type: string, name: string) => read().filter((event) => event.type === type && event.data.name === name)
  const reloads = () => read().filter((event) => event.type === "config_reloaded")
  const waitFor = async (ready: () => boolean, label: string) => {
    const start = Date.now()
    while (!ready()) {
      if (Date.now() - start > 15_000) throw new Error(`timeout waiting: ${label}\n${up?.out().slice(-1200) ?? ""}`)
      await new Promise((r) => setTimeout(r, 40))
    }
  }
  try {
    close = await plugin.setup(ctx)
    await waitFor(() => named("domain_installed", "engineering").length === 1 && named("domain_installed", "general").length === 1, "startup reconciliation")
    assert.equal(named("domain_installed", "projects").length, 0)
    up = runUp(p.dir)
    t.after(() => up?.child.kill("SIGTERM"))
    await waitFor(() => /Ctrl\+C stops the web page/.test(up!.out()), "openboard up header")
    assert.match(up.out(), /domains\s+Engineering · General/)
    assert.doesNotMatch(up.out(), /Engineering · General · Projects/)

    const configPath = join(p.dir, ".board/config.yaml")
    writeFileSync(configPath, readFileSync(configPath, "utf8").replace("lease_minutes: 40", "lease_minutes: 41"))
    await waitFor(() => reloads().some((event) => Array.isArray(event.data.changed) && event.data.changed.includes("lease_minutes") && !event.data.changed.some((item) => String(item).startsWith("domains"))) && /config reloaded: lease_minutes/.test(up!.out()), "non-domain reload")
    assert.equal(named("domain_installed", "engineering").length, 1)
    assert.equal(named("domain_removed", "engineering").length, 0)

    installDomain(p.dir, "projects", { templates })
    await waitFor(() => named("domain_installed", "projects").length === 1 && /config reloaded:.*domains \+projects/.test(up!.out()) && /Engineering · General · Projects/.test(up!.out()), "live install")
    assert.equal(named("domain_installed", "projects").length, 1)
    assert.equal(named("domain_installed", "engineering").length, 1)
    assert.equal(named("domain_removed", "projects").length, 0)

    const domainPath = join(p.dir, ".board/domains/engineering.yaml")
    const installedBefore = named("domain_installed", "engineering").length + named("domain_installed", "projects").length
    const removedBefore = read().filter((event) => event.type === "domain_removed").length
    writeFileSync(domainPath, readFileSync(domainPath, "utf8").replace(/^title:.*$/m, "title: Engineering observed"))
    await waitFor(() => reloads().some((event) => Array.isArray(event.data.changed) && event.data.changed.includes("domains") && !event.data.changed.some((item) => /^domains [+-]/.test(String(item)))), "unchanged installed set")
    assert.equal(named("domain_installed", "engineering").length + named("domain_installed", "projects").length, installedBefore)
    assert.equal(read().filter((event) => event.type === "domain_removed").length, removedBefore)

    removeDomain(p.dir, "projects")
    await waitFor(() => named("domain_removed", "projects").length === 1 && /config reloaded:.*domains -projects/.test(up!.out()), "live removal")
    assert.equal(named("domain_installed", "projects").length, 1)
    assert.equal(named("domain_removed", "projects").length, 1)
    assert.equal(named("domain_installed", "engineering").length, 1)
  } finally {
    up?.child.kill("SIGTERM")
    await close?.()
    process.env = saved
    rmSync(p.dir, { recursive: true, force: true })
  }
})
