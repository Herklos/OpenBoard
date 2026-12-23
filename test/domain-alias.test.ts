import assert from "node:assert/strict"
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { installedDomains, reconcileAudit } from "../src/domain.ts"
import { EventLog } from "../src/events.ts"
import { Board, snapshotSum } from "../src/store.ts"
import { startWeb } from "../src/web/server.ts"
import { ROOT, tmpProject } from "./helpers.ts"

const fixture = () => {
  const p = tmpProject()
  const boardDir = join(p.dir, ".board")
  const source = join(ROOT, "test/fixtures/board-v041")
  cpSync(join(source, "board"), boardDir, { recursive: true })
  cpSync(join(source, "opencode"), join(p.dir, ".opencode"), { recursive: true })
  return { ...p, boardDir, domains: join(boardDir, "domains") }
}

test("canonical aliases prefer explicitly installed ids", async () => {
  const path = "../src/domain-alias.ts"
  const { canonicalDomain, resolveInstalled } = await import(path)
  for (const [from, to] of [["code", "engineering"], ["pm", "projects"], ["product", "product"], ["custom", "custom"], ["toString", "toString"]] as const) {
    assert.equal(canonicalDomain(from), to)
  }
  assert.equal(resolveInstalled(["pm"], "projects"), "pm")
  assert.equal(resolveInstalled(["projects"], "pm"), "projects")
  assert.equal(resolveInstalled(["pm", "projects"], "pm"), "pm")
  assert.equal(resolveInstalled(["pm", "projects"], "projects"), "projects")
  assert.equal(resolveInstalled([], "pm"), "projects")
})

test("v0.4.1 journals expose canonical domains and retain handoff refs", async () => {
  const p = fixture()
  const cfg = loadConfig(p.boardDir)
  assert.deepEqual(Object.keys(cfg.domains), ["engineering", "projects", "product"])
  const result = p.cli(["board", "records", "--json"])
  assert.equal(result.code, 0, result.out)
  const rows = JSON.parse(result.out).records.items
  const filed = readFileSync(p.log, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((event) => event.type === "filed")
  assert.deepEqual(rows.map((row: { id: string }) => row.id).sort(), filed.map((event) => event.data.id).sort())
  const epic = rows.find((row: { kind: string }) => row.kind === "epic")
  assert.equal(epic.domain, "projects")
  assert.deepEqual(epic.refs, [rows.find((row: { kind: string }) => row.kind === "brief").id])
  assert.equal(rows.find((row: { kind: string }) => row.kind === "spec_row").domain, "engineering")
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const get = async (path: string) => {
      const response = await fetch(`http://127.0.0.1:${web.port}${path}`, { headers: { authorization: `Bearer ${web.token}` } })
      assert.equal(response.status, 200)
      return await response.json()
    }
    const snapshot = await get("/api/snapshot")
    assert.deepEqual(snapshot.views.domains.items.map((row: { name: string }) => row.name).sort(), ["engineering", "product", "projects"])
    const records = await get("/api/view/records?kind=epic")
    assert.equal(records.items[0].id, epic.id)
    assert.equal(records.items[0].domain, "projects")
  } finally { await web.close() }
  const b = Board.open(p.log, cfg)
  try {
    assert.equal(b.file({ kind: "spec_row", title: "Alias", domain: "code" }, "planner").domain, "engineering")
  } finally { b.close() }
})

test("a cached v0.4.1 snapshot restores canonical record domains", () => {
  const p = fixture()
  const cfg = loadConfig(p.boardDir)
  const replay = Board.openReadOnly(p.log, cfg, undefined, false)
  const snapshot = replay.snapshotState()
  replay.close()
  const epic = snapshot.state.records.find((row) => row.kind === "epic")!
  epic.domain = "pm"
  mkdirSync(join(p.boardDir, "state"))
  const path = join(p.boardDir, "state", "snapshot.json")
  writeFileSync(path, JSON.stringify({ ...snapshot, format: 4, sum: snapshotSum(snapshot.state) }))
  const loaded = Board.openReadOnly(p.log, cfg)
  try {
    assert.equal(loaded.fromSnapshot, snapshot.seq)
    assert.equal(loaded.get(epic.id).domain, "projects")
    assert.equal(loaded.matchesSnapshot(path), true)
  } finally { loaded.close() }
})

test("domain commands resolve aliases against old and new installations", () => {
  const p = fixture()
  for (const [args, alias, canonical] of [
    [["install", "code"], "code", "engineering"],
    [["show", "pm"], "pm", "projects"],
  ] as const) {
    const result = p.cli(["domain", ...args])
    assert.equal(result.code, 0, result.out)
    assert.equal(result.out.split(`${alias} is now ${canonical}`).length, 2)
  }
  const list = p.cli(["domain", "list"])
  assert.match(list.out, /^projects\s+full\s+installed/m)
  assert.doesNotMatch(list.out, /^(?:code|pm)\s/m)
  assert.equal(p.cli(["domain", "remove", "pm"]).code, 1)
  const fresh = tmpProject()
  assert.equal(fresh.cli(["init"]).code, 0)
  assert.equal(fresh.cli(["domain", "install", "projects"]).code, 0)
  const removed = fresh.cli(["domain", "remove", "pm"])
  assert.equal(removed.code, 0, removed.out)
  assert.match(removed.out, /pm is now projects/)
})

test("doctor migrates aliases, preserves custom descriptors and reconciles the audit once", () => {
  const p = fixture()
  const journal = readFileSync(p.log, "utf8")
  const old = join(p.domains, "pm.yaml")
  const custom = readFileSync(old, "utf8").replace("title: Project Management", "title: Our roadmap")
  writeFileSync(old, custom)
  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, /warn\s+domains: code is now engineering; run openboard doctor --fix/)
  assert.match(doctor.out, /^FAIL\s+domains: general is not installed/m)
  assert.doesNotMatch(doctor.out, /^FAIL\s+domains: (?!general )/m)
  const before = readFileSync(join(p.domains, "installed.json"), "utf8")
  const dryRun = p.cli(["doctor", "--fix", "--dry-run"])
  assert.match(dryRun.out, /would fix .board\/domains\/engineering.yaml/)
  assert.equal(readFileSync(join(p.domains, "installed.json"), "utf8"), before)
  assert.ok(existsSync(old))
  assert.match(p.cli(["doctor", "--fix"]).out, /kept .board\/domains\/projects.yaml: modified \(yours\)/)
  const settled = p.cli(["doctor", "--fix"])
  assert.match(/nothing to fix/.test(settled.out) ? settled.out : p.cli(["doctor", "--fix"]).out, /nothing to fix/)
  assert.equal(readFileSync(p.log, "utf8"), journal)
  assert.equal(EventLog.verify(p.log).ok, true)
  assert.equal(existsSync(old), false)
  assert.equal(existsSync(join(p.domains, "code.yaml")), false)
  assert.equal(readFileSync(join(p.domains, "projects.yaml"), "utf8"), custom)
  assert.equal(readFileSync(`${old}.bak-1`, "utf8"), custom)
  assert.deepEqual(installedDomains(p.dir).map(({ name }) => name), ["engineering", "general", "product", "projects"])
  const manifest = JSON.parse(readFileSync(join(p.domains, "installed.json"), "utf8"))
  assert.equal(manifest.domains.projects.files[".board/domains/projects.yaml"], JSON.parse(before).domains.pm.files[".board/domains/pm.yaml"])
  assert.equal(manifest.domains.projects.files[".board/domains/pm.yaml"], undefined)
  assert.equal(loadConfig(p.boardDir).domains.engineering!.title, "Engineering")
  const events = journal.trim().split("\n").map((line) => JSON.parse(line))
  const installed = installedDomains(p.dir)
  const general = installed.find((domain) => domain.name === "general")!
  const audit = reconcileAudit(installed, events)
  assert.deepEqual(audit, [
    { type: "domain_renamed", data: { from: "code", to: "engineering" } },
    { type: "domain_installed", data: { name: "general", version: general.version, content: general.content } },
    { type: "domain_renamed", data: { from: "pm", to: "projects" } },
  ])
  assert.deepEqual(reconcileAudit(installedDomains(p.dir), [...events, ...audit]), [])
})

test("doctor refuses a migration with a live writer or an existing backup", () => {
  const p = fixture()
  const b = Board.open(p.log, loadConfig(p.boardDir))
  try {
    assert.match(p.cli(["doctor", "--fix"]).out, /server_running: the journal is held by pid \d+ .*Run .openboard stop. to stop it/)
  } finally { b.close() }
  writeFileSync(join(p.domains, "code.yaml.bak-1"), "previous backup")
  assert.match(p.cli(["doctor", "--fix"]).out, /backup_exists/)
  assert.ok(existsSync(join(p.domains, "code.yaml")))
  assert.equal(existsSync(join(p.domains, "engineering.yaml")), false)
})

test("half-migrated descriptors fail configuration loading", () => {
  const p = fixture()
  cpSync(join(p.domains, "code.yaml"), join(p.domains, "engineering.yaml"))
  const error = /domain engineering is defined twice \(code.yaml, engineering.yaml\)/
  assert.throws(() => loadConfig(p.boardDir), error)
  const doctor = p.cli(["doctor"])
  assert.equal(doctor.code, 1, doctor.out)
  assert.match(doctor.out, /^FAIL\s+config: domain engineering is defined twice/m)
})
