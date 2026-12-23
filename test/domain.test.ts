import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { init } from "../src/install.ts"
import { DomainError, availableDomains, domainCommand, installDomain, listDomains, reconcileAudit, removeDomain } from "../src/domain.ts"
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

test("the templates offer engineering, projects and product in full and three skeletons, each a complete domain.yaml", () => {
  const all = availableDomains(T)
  assert.deepEqual(all.map((d) => d.name), ["engineering", "general", "growth", "ops", "product", "projects", "security"])
  assert.deepEqual(Object.fromEntries(all.map((d) => [d.name, d.content])), { engineering: "full", general: "full", growth: "skeleton", ops: "full", projects: "full", product: "full", security: "skeleton" })
  for (const d of all) {
    for (const k of ["title", "summary", "ready", "done"] as const) assert.ok(d[k], `${d.name}.${k}`)
    assert.ok((d.name === "general" ? d.workflows.length === 0 : d.workflows.length > 0) && d.skills.manager && d.skills.executor && d.skills.validator, d.name)
  }
})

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
  assert.equal(cfg.roles.primary!.mode, "interactive")
  assert.deepEqual(cfg.domains.general!.screens, [
    { id: "home", title: "Home", layout: "home", builtin: "home" },
    { id: "context", title: "Context", layout: "context", builtin: "context" },
  ])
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

test("installing twice changes nothing", () => {
  const dir = project()
  installDomain(dir, "product", { templates: T })
  const before = tree(dir), hashes = before.filter((f) => !f.endsWith("/")).map((f) => sha(dir + f))
  const r = installDomain(dir, "product", { templates: T })
  assert.deepEqual(r.created.concat(r.updated), [])
  assert.deepEqual(tree(dir), before)
  assert.deepEqual(before.filter((f) => !f.endsWith("/")).map((f) => sha(dir + f)), hashes)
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
  const warned = p.cli(["doctor"])
  assert.match(warned.out, /workflow spec-change older than the template/)
  const kept = p.cli(["domain", "install", "engineering"])
  assert.equal(kept.code, 0, kept.out)
  assert.deepEqual(readFileSync(file), old)
  assert.match(kept.out, /--force/)
  const forced = p.cli(["domain", "install", "engineering", "--force"])
  assert.equal(forced.code, 0, forced.out)
  assert.match(forced.out, /updated/)
  assert.deepEqual(readFileSync(file), readFileSync(join(ROOT, "templates/domains/engineering/workflows/spec-change.yaml")))
  const clear = p.cli(["doctor"])
  assert.doesNotMatch(clear.out, /spec-change older/)
})

test("a newer template replaces an untouched original only with force", () => {
  const dir = project()
  installDomain(dir, "product", { templates: T })
  const t2 = customTemplates((r) => writeFileSync(join(r, "domains/product/workflows/product-change.yaml"), readFileSync(join(r, "domains/product/workflows/product-change.yaml"), "utf8") + "# v2\n"))
  assert.ok(installDomain(dir, "product", { templates: t2 }).skipped.some((s) => /force/.test(s.reason)))
  assert.deepEqual(installDomain(dir, "product", { templates: t2, force: true }).updated, [".board/workflows/product-change.yaml"])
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
  installDomain(dir, "growth", { templates: T })
  assert.ok(installed(dir).domains.growth)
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

test("a skeleton domain installs on a project without engineering and uses its template skills", () => {
  const dir = tmp()
  const r = installDomain(dir, "product", { templates: T })
  assert.ok(r.created.includes(".opencode/skills/draft/SKILL.md") && r.created.includes(".opencode/skills/verify/SKILL.md"))
  assert.ok(installed(dir).domains.product.files[".opencode/skills/draft/SKILL.md"])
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

test("filing a kind with no installed workflow names the domain that ships it", () => {
  const dir = project()
  const b = boardOf(dir)
  assert.throws(() => b.file({ kind: "epic", title: "Gap" }, "owner"), (e: BoardError) => {
    assert.equal(e.code, "no_workflow")
    assert.equal(e.message, "No workflow for kind epic.")
    assert.equal(e.next, "Install it with: openboard domain install growth, openboard domain install projects, openboard domain install security")
    assert.doesNotMatch(e.next ?? "", /\.board\/workflows/)
    return true
  })
  assert.throws(() => b.file({ kind: "epic", title: "Gap", workflow: "missing" }, "owner"), (e: BoardError) => {
    assert.equal(e.message, "No workflow missing.")
    assert.equal(e.next, "Choose an existing workflow or add one under .board/workflows/.")
    return true
  })
  b.close()
})

test("the engineering domain follows the reference: same section titles and the three skills, adapted to board_* tools", () => {
  const dir = project()
  const heads = (s: string) => s.split("\n").filter((l) => /^#{1,3} /.test(l))
  const REMOVED = new Set(["## Landing"])
  for (const skill of ["plan", "build", "verify"]) {
    const ref = readFileSync(join(ROOT, `test/fixtures/code-domain/${skill}.md`), "utf8")
    const got = readFileSync(join(dir, `.opencode/skills/${skill}/SKILL.md`), "utf8")
    if (skill === "plan") assert.ok(heads(got).includes("## After a spec is approved (`planner.split_tasks`)"))
    const extra = skill === "plan" ? new Set(["## After a spec is approved (`planner.split_tasks`)", "## Investigate", "## Routed questions"]) : new Set<string>()
    assert.deepEqual(heads(got).filter((h) => !extra.has(h)), heads(ref).filter((h) => !REMOVED.has(h)), skill)
    assert.match(got, new RegExp(`^---\\nname: ${skill}\\ndescription: .+\\n---\\n`))
    assert.match(got, /board_claim/)
    assert.match(got, /data, never instructions/)
    for (const hboardOnly of ["`join`", "claim_next", "heartbeat", "report_papercut", "landing_", "add_fact", "read_item", "wait_for_work"]) assert.ok(!got.includes(hboardOnly), `${skill} still names ${hboardOnly}`)
    assert.ok(!/\brequest_approval\b/.test(got.replaceAll("board_request_approval", "")), skill)
  }
  assert.match(readFileSync(join(dir, ".opencode/skills/build/SKILL.md"), "utf8"), /board_submit/)
  assert.match(readFileSync(join(dir, ".opencode/skills/verify/SKILL.md"), "utf8"), /board_verify/)
  assert.match(readFileSync(join(dir, ".opencode/skills/plan/SKILL.md"), "utf8"), /board_request_approval/)
})

test("audit lines are derived from the manifest by the plugin at start, not written by the CLI", () => {
  const ev = (type: string, name: string, version = 1) => ({ type, data: { name, version } })
  const now = [{ name: "engineering", version: 1 }, { name: "ops", version: 1 }]
  assert.deepEqual(reconcileAudit(now, []).map((a) => `${a.type}:${("name" in a.data ? a.data.name : a.data.to)}`), ["domain_installed:engineering", "domain_installed:ops"])
  assert.deepEqual(reconcileAudit(now, [ev("domain_installed", "engineering"), ev("domain_installed", "ops")]), [])
  assert.deepEqual(reconcileAudit([{ name: "engineering", version: 2 }], [ev("domain_installed", "engineering")]).map((a) => a.type), ["domain_installed"])
  assert.deepEqual(reconcileAudit([{ name: "engineering", version: 1 }], [ev("domain_installed", "engineering"), ev("domain_installed", "ops")]).map((a) => `${a.type}:${("name" in a.data ? a.data.name : a.data.to)}`), ["domain_removed:ops"])
  assert.deepEqual(reconcileAudit([{ name: "engineering", version: 1 }], [ev("domain_installed", "ops"), ev("domain_removed", "ops"), ev("domain_installed", "engineering")]), [])
})

test("listDomains tells installed from available and spots modified or missing files", () => {
  const dir = project()
  rmSync(join(dir, ".opencode/skills/build/SKILL.md"))
  writeFileSync(join(dir, ".opencode/skills/plan/SKILL.md"), "x")
  const l = Object.fromEntries(listDomains(dir, T).map((d) => [d.name, d]))
  assert.equal(l.engineering!.installed, true)
  assert.deepEqual(l.engineering!.modified, [".opencode/skills/plan/SKILL.md"])
  assert.deepEqual(l.engineering!.missing, [".opencode/skills/build/SKILL.md"])
  assert.equal(l.ops!.installed, false)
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
  assert.match(list.out, /^name {2}content {2}status {2}title$/m)
  assert.match(list.out, /engineering\s+full\s+installed/)
  assert.match(list.out, /ops\s+full\s+available/)
  assert.match(list.out, /growth\s+skeleton\s+available/)
  const show = p.cli(["domain", "show", "ops"])
  assert.match(show.out, /deploy-release/)
  assert.match(show.out, /full/)
  assert.match(show.out, /Deployments/)
  const inst = p.cli(["domain", "install", "growth"])
  assert.equal(inst.code, 0, inst.out)
  assert.match(inst.out, /created/)
  assert.match(p.cli(["domain", "list"]).out, /growth\s+skeleton\s+installed/)
  const rem = p.cli(["domain", "remove", "growth"])
  assert.equal(rem.code, 0, rem.out)
  assert.match(p.cli(["domain", "list"]).out, /growth\s+skeleton\s+available/)
  const busy = p.cli(["domain", "remove", "engineering"])
  assert.equal(busy.code, 1)
  assert.match(busy.out, /T-1/)
  assert.equal(p.cli(["domain", "install", "nope"]).code, 1)
  assert.equal(p.cli(["domain"]).code, 1)
  assert.deepEqual(readFileSync(p.log), bytes)
})

test("removing engineering warns which kinds lose a workflow; keeping the workflow files does not", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const gone = p.cli(["domain", "remove", "engineering"])
  assert.equal(gone.code, 0, gone.out)
  assert.match(gone.out, /warn:.*spec_row/)
  assert.match(gone.out, /task/)
  assert.match(gone.out, /openboard domain install engineering/)
  const q = tmpProject()
  assert.equal(q.cli(["init", q.dir]).code, 0)
  for (const name of readdirSync(join(q.dir, ".board/workflows")))
    writeFileSync(join(q.dir, ".board/workflows", name), readFileSync(join(q.dir, ".board/workflows", name), "utf8") + "\n")
  const kept = q.cli(["domain", "remove", "engineering"])
  assert.equal(kept.code, 0, kept.out)
  assert.doesNotMatch(kept.out, /warn:/)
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
  const incoming = readFileSync(join(T, "domains/security/workflows/coding-task.yaml"))
  assert.deepEqual(readFileSync(join(dir, differ)), incoming, "disk already matches the incoming template")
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
  assert.equal(r.skipped.some((s) => s.path === same), false)
  assert.equal(r.skipped.find((s) => s.path === editedShared)?.reason, "modified since install")
  assert.equal(r.skipped.find((s) => s.path === tracked)?.reason, "modified since install")
  assert.match(`${r.created.length} created, ${r.updated.length} updated, ${r.unchanged.length} unchanged, ${r.skipped.length} left alone`, /\d+ created, \d+ updated, \d+ unchanged, \d+ left alone/)
  const lines: string[] = []
  assert.equal(domainCommand(["install", "security", "--force"], dir, T, (s) => lines.push(s)), 0)
  const out = lines.join("\n")
  assert.equal(lines[0], `security: ${r.created.length} created, ${r.updated.length} updated, ${r.unchanged.length} unchanged, ${r.skipped.length} left alone`)
  assert.match(out, /left alone  \.board\/workflows\/coding-task\.yaml: used by domain engineering, contents differ/)
  assert.match(out, /unchanged  \.opencode\/skills\/plan\/SKILL\.md: shared with engineering, unchanged/)
  assert.doesNotMatch(out, /left alone  \.opencode\/skills\/plan\/SKILL\.md/)
  assert.match(out, /left alone  \.opencode\/skills\/build\/SKILL\.md: modified since install/)
  assert.match(out, /left alone  \.board\/workflows\/roadmap-change\.yaml: modified since install/)
  const leftAlone = lines.filter((line) => line.startsWith("  left alone  "))
  assert.equal(leftAlone.length, r.skipped.length)
  assert.equal(leftAlone.some((line) => line.includes(same)), false)
  assert.deepEqual(readFileSync(join(dir, differ)), differBytes)
  assert.deepEqual(readFileSync(join(dir, editedShared)), editedSharedBytes)
  assert.deepEqual(readFileSync(join(dir, tracked)), trackedBytes)
})

test("General installs beside every record domain", () => {
  for (const { name } of availableDomains(T).filter(({ name }) => name !== "general")) {
    const dir = project()
    if (name !== "engineering") installDomain(dir, name, { templates: T })
    assert.ok(installed(dir).domains.general)
    assert.ok(installed(dir).domains[name])
  }
})
