import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { init } from "../src/install.ts"
import { DomainError, domainCommand, installDomain, reconcileAudit, removeDomain } from "../src/domain.ts"
import { Board, BoardError } from "../src/store.ts"
import { loadConfig } from "../src/config.ts"

const T = join(ROOT, "templates")
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex")
const tree = (d: string): string[] => readdirSync(d, { recursive: true, withFileTypes: true }).map((e) => join(e.parentPath, e.name).slice(d.length) + (e.isDirectory() ? "/" : "")).sort()
const code = (f: () => unknown) => {
  try { f() } catch (e) { return (e as DomainError).code }
  return "no_error"
}
const project = () => {
  const dir = tmp()
  init(dir, { templates: T, plugin: join(built(), "plugin.js"), version: "0.0.1" })
  return dir
}
const boardOf = (dir: string) => Board.open(join(dir, ".board/log/events.ndjson"), loadConfig(join(dir, ".board")))
const customTemplates = (edit: (root: string) => void) => {
  const t = tmp()
  cpSync(T, t, { recursive: true })
  edit(t)
  return t
}
const installed = (dir: string) => JSON.parse(readFileSync(join(dir, ".board/domains/installed.json"), "utf8"))

test("init installs the engineering domain: skills, workflows, domain file and manifest", () => {
  const dir = project()
  for (const f of [".opencode/skills/plan/SKILL.md", ".opencode/skills/build/SKILL.md", ".opencode/skills/verify/SKILL.md", ".board/workflows/coding-task.yaml", ".board/workflows/spec-change.yaml", ".board/workflows/decision-record.yaml", ".board/domains/engineering.yaml"])
    assert.ok(existsSync(join(dir, f)), f)
  const m = installed(dir).domains.engineering
  assert.equal(m.content, "full")
  assert.ok(m.version)
  for (const [p, h] of Object.entries(m.files)) assert.equal(sha(join(dir, p)), h, p)
  const cfg = loadConfig(join(dir, ".board"))
  assert.equal(cfg.domains.general!.scope, "global")
  assert.equal(cfg.domains.engineering!.title, "Engineering")
  assert.deepEqual(cfg.domains.engineering!.workflows, ["coding-task", "chore", "bug-fix", "spike", "spec-change", "decision-record", "context-scan", "rule-scan", "suggestion-revise"])
})

test("installing a skeleton domain adds its workflows and roles, marked skeleton in the manifest", () => {
  const dir = project()
  const r = installDomain(dir, "growth", { templates: T })
  assert.ok(r.created.includes(".board/workflows/roadmap-change.yaml") && r.created.includes(".board/domains/growth.yaml"))
  assert.equal(installed(dir).domains.growth.content, "skeleton")
  const cfg = loadConfig(join(dir, ".board"))
  assert.ok(cfg.roles.roadmapper && cfg.roles.challenger && cfg.workflows["roadmap-review"])
  assert.ok(cfg.roles.planner, "config.yaml roles stay")
})

test("a file the person changed survives a reinstall, even with force, and stays theirs on remove", () => {
  const dir = project()
  const p = join(dir, ".opencode/skills/plan/SKILL.md")
  writeFileSync(p, "my planner\n")
  const r = installDomain(dir, "engineering", { templates: T, force: true })
  assert.equal(readFileSync(p, "utf8"), "my planner\n")
  assert.ok(r.skipped.some((s) => s.path === ".opencode/skills/plan/SKILL.md" && /modified/.test(s.reason)))
  const out = removeDomain(dir, "engineering")
  assert.equal(readFileSync(p, "utf8"), "my planner\n")
  assert.ok(out.kept.some((k) => k.path === ".opencode/skills/plan/SKILL.md" && /modified/.test(k.reason)))
  assert.ok(!existsSync(join(dir, ".opencode/skills/build/SKILL.md")))
  assert.ok(!existsSync(join(dir, ".board/domains/engineering.yaml")))
  assert.equal(installed(dir).domains.engineering, undefined)
})

test("domain install --force replaces a workflow OpenBoard did not install", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const flow = ".board/workflows/spec-change.yaml"
  const file = join(p.dir, flow)
  const manifestPath = join(p.dir, ".board/domains/installed.json")
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  delete manifest.domains.engineering.files[flow]
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
  writeFileSync(file, readFileSync(join(ROOT, "test/fixtures/spec-change-before-split.yaml")))
  const old = readFileSync(file)
  const kept = p.cli(["domain", "install", "engineering"])
  assert.equal(kept.code, 0, kept.out)
  assert.deepEqual(readFileSync(file), old)
  assert.match(kept.out, /--force/)
  const forced = p.cli(["domain", "install", "engineering", "--force"])
  assert.equal(forced.code, 0, forced.out)
  assert.match(forced.out, /updated/)
  assert.deepEqual(readFileSync(file), readFileSync(join(ROOT, "templates/domains/engineering/workflows/spec-change.yaml")))
})

test("a failure half way leaves nothing behind, whichever write fails, the manifest included", () => {
  const dir = project()
  const before = tree(dir), manifest = readFileSync(join(dir, ".board/domains/installed.json"))
  let total = 0
  installDomain(project(), "growth", { templates: T, write: (p, d) => { total++; writeFileSync(p, d) } })
  assert.ok(total >= 3)
  for (const n of [1, 2, total]) {
    let calls = 0
    const write = (p: string, d: string | Buffer) => { if (++calls === n) throw new Error("disk full"); writeFileSync(p, d) }
    assert.throws(() => installDomain(dir, "growth", { templates: T, write }), /disk full/)
    assert.deepEqual(tree(dir), before, `after failing write ${n}`)
    assert.deepEqual(readFileSync(join(dir, ".board/domains/installed.json")), manifest)
  }
})

test("an invalid domain is refused before anything is written: unknown name, bad YAML, missing role, workflow or skill", () => {
  const dir = project()
  const before = tree(dir)
  assert.equal(code(() => installDomain(dir, "nope", { templates: T })), "unknown_domain")
  const cases: [string, (r: string) => void][] = [
    ["bad yaml", (r) => writeFileSync(join(r, "domains/growth/domain.yaml"), "title: [unclosed\n")],
    ["missing role", (r) => writeFileSync(join(r, "domains/growth/workflows/roadmap-change.yaml"), readFileSync(join(r, "domains/growth/workflows/roadmap-change.yaml"), "utf8").replace("roadmapper.draft", "nobody.draft"))],
    ["missing workflow", (r) => rmSync(join(r, "domains/growth/workflows/roadmap-review.yaml"))],
    ["missing skill", (r) => writeFileSync(join(r, "domains/growth/domain.yaml"), readFileSync(join(r, "domains/growth/domain.yaml"), "utf8").replace(/executor: \w+/, "executor: ghost"))],
  ]
  for (const [name, edit] of cases) {
    assert.equal(code(() => installDomain(dir, "growth", { templates: customTemplates(edit) })), "invalid_domain", name)
    assert.deepEqual(tree(dir), before, name)
  }
})

test("two domains may share a workflow; removing one keeps it for the other", () => {
  const dir = project()
  installDomain(dir, "security", { templates: T })
  const out = removeDomain(dir, "security")
  assert.ok(existsSync(join(dir, ".board/workflows/coding-task.yaml")))
  assert.ok(out.kept.some((k) => k.path === ".board/workflows/coding-task.yaml" && /engineering/.test(k.reason)))
  assert.ok(!existsSync(join(dir, ".board/domains/security.yaml")))
})

test("a domain cannot be removed while an unfinished record uses one of its workflows; the journal is only read", () => {
  const dir = project()
  installDomain(dir, "growth", { templates: T })
  const b = boardOf(dir)
  const rel = b.file({ kind: "epic", title: "v1", workflow: "roadmap-change" })
  b.close()
  const log = join(dir, ".board/log/events.ndjson")
  const bytes = readFileSync(log), before = tree(dir)
  try { removeDomain(dir, "growth"); assert.fail("removed") } catch (e) {
    assert.equal((e as DomainError).code, "domain_in_use")
    assert.match((e as Error).message, new RegExp(rel.id))
  }
  assert.deepEqual(tree(dir), before)
  assert.deepEqual(readFileSync(log), bytes)
  const b2 = boardOf(dir)
  b2.file({ kind: "task", title: "t" })
  b2.close()
  assert.equal(code(() => removeDomain(dir, "engineering")), "domain_in_use")
  assert.equal(code(() => removeDomain(dir, "product")), "not_installed")
  installDomain(dir, "security", { templates: T })
  assert.equal(code(() => removeDomain(dir, "engineering")), "domain_in_use", "a shared workflow does not lift the refusal")
})

test("the engine loads installed domains and board_file carries the domain on the record", () => {
  const dir = project()
  installDomain(dir, "ops", { templates: T })
  const b = boardOf(dir)
  const plain = b.file({ kind: "task", title: "plain" })
  assert.equal(plain.domain, undefined)
  const t = b.file({ kind: "task", title: "in engineering", domain: "engineering" })
  assert.equal(t.domain, "engineering")
  assert.equal(b.file({ kind: "deployment", title: "v2", domain: "ops" }).workflow, "deploy-release")
  assert.throws(() => b.file({ kind: "task", title: "x", domain: "product" }), (e: BoardError) => e.code === "unknown_domain")
  assert.throws(() => b.file({ kind: "release", title: "x", domain: "engineering" }), (e: BoardError) => e.code === "no_workflow")
  b.close()
  assert.equal(boardOf(dir).get(t.id).domain, "engineering")
})

test("openboard domain list, show, install and remove through the CLI, without touching the journal", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const b = boardOf(p.dir)
  b.file({ kind: "task", title: "t" })
  b.close()
  const bytes = readFileSync(p.log)
  const list = p.cli(["domain", "list"])
  assert.equal(list.code, 0, list.out)
  assert.match(list.out, /engineering\s+full\s+installed/)
  assert.match(list.out, /ops\s+full\s+available/)
  const show = p.cli(["domain", "show", "ops"])
  assert.match(show.out, /deploy-release/)
  assert.equal(p.cli(["domain", "install", "growth"]).code, 0)
  assert.match(p.cli(["domain", "list"]).out, /growth\s+skeleton\s+installed/)
  assert.equal(p.cli(["domain", "remove", "growth"]).code, 0)
  const busy = p.cli(["domain", "remove", "engineering"])
  assert.equal(busy.code, 1)
  assert.match(busy.out, /T-1/)
  assert.equal(p.cli(["domain", "install", "nope"]).code, 1)
  assert.deepEqual(readFileSync(p.log), bytes)
})

test("shared domain files are classified in first-match order, and identical ones print unchanged", () => {
  const dir = project()
  const manifestPath = join(dir, ".board/domains/installed.json")
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  const differ = ".board/workflows/coding-task.yaml"
  const same = ".opencode/skills/plan/SKILL.md"
  const editedShared = ".opencode/skills/build/SKILL.md"
  const tracked = ".board/workflows/roadmap-change.yaml"
  manifest.domains.engineering.files[differ] = "0".repeat(64)
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
  const editedSharedBytes = Buffer.from("local edit of shared skill\n")
  writeFileSync(join(dir, editedShared), editedSharedBytes)
  installDomain(dir, "security", { templates: T })
  const trackedBytes = Buffer.from(readFileSync(join(dir, tracked), "utf8") + "# local edit\n")
  writeFileSync(join(dir, tracked), trackedBytes)
  const differBytes = readFileSync(join(dir, differ))
  const sameBytes = readFileSync(join(dir, same))
  const r = installDomain(dir, "security", { templates: T, force: true, replaceForeign: true })
  assert.deepEqual(readFileSync(join(dir, differ)), differBytes)
  assert.deepEqual(readFileSync(join(dir, editedShared)), editedSharedBytes)
  assert.deepEqual(readFileSync(join(dir, tracked)), trackedBytes)
  assert.deepEqual(readFileSync(join(dir, same)), sameBytes)
  assert.deepEqual(r.skipped.find((s) => s.path === differ), { path: differ, reason: "used by domain engineering, contents differ" })
  assert.equal(r.unchanged.includes(same), true)
  assert.equal(r.skipped.find((s) => s.path === editedShared)?.reason, "modified since install")
  assert.equal(r.skipped.find((s) => s.path === tracked)?.reason, "modified since install")
  const lines: string[] = []
  assert.equal(domainCommand(["install", "security", "--force"], dir, T, (s) => lines.push(s)), 0)
  const out = lines.join("\n")
  assert.match(out, /left alone  \.board\/workflows\/coding-task\.yaml: used by domain engineering, contents differ/)
  assert.match(out, /unchanged  \.opencode\/skills\/plan\/SKILL\.md: shared with engineering, unchanged/)
  assert.match(out, /left alone  \.opencode\/skills\/build\/SKILL\.md: modified since install/)
})

test("audit lines are derived from the manifest by the plugin at start, not written by the CLI", () => {
  const ev = (type: string, name: string, version = 1) => ({ type, data: { name, version } })
  const now = [{ name: "engineering", version: 1 }, { name: "ops", version: 1 }]
  assert.deepEqual(reconcileAudit(now, []).map((a) => `${a.type}:${("name" in a.data ? a.data.name : a.data.to)}`), ["domain_installed:engineering", "domain_installed:ops"])
  assert.deepEqual(reconcileAudit(now, [ev("domain_installed", "engineering"), ev("domain_installed", "ops")]), [])
  assert.deepEqual(reconcileAudit([{ name: "engineering", version: 1 }], [ev("domain_installed", "engineering"), ev("domain_installed", "ops")]).map((a) => `${a.type}:${("name" in a.data ? a.data.name : a.data.to)}`), ["domain_removed:ops"])
})
