import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { init } from "../src/install.ts"
import { DomainError, availableDomains, installDomain } from "../src/domain.ts"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard, NAME_LOCK, VIEW_NAMES } from "../src/views.ts"

const T = join(ROOT, "templates")
const project = () => {
  const dir = tmp()
  init(dir, { templates: T, plugin: join(built(), "plugin.js"), version: "0.0.1" })
  return dir
}
const boardOf = (dir: string) => Board.open(join(dir, ".board/log/events.ndjson"), loadConfig(join(dir, ".board")))
const code = (f: () => unknown) => {
  try { f(); return "no_error" } catch (e) { return (e as DomainError).code ?? "error" }
}
const errMsg = (f: () => unknown) => {
  try { f(); return "" } catch (e) { return String((e as Error).message) }
}

test("templates ship engineering, projects and product as full domains with owns, screens and handoffs", () => {
  const all = availableDomains(T)
  assert.deepEqual(all.map((d) => d.name), ["engineering", "general", "growth", "ops", "product", "projects", "security"])
  const by = Object.fromEntries(all.map((d) => [d.name, d]))
  assert.equal(by.engineering!.content, "full")
  assert.equal(by.projects!.content, "full")
  assert.equal(by.product!.content, "full")
  assert.equal(by.ops!.content, "full")
  assert.deepEqual(by.engineering!.owns, ["spec_row", "task", "decision"])
  assert.deepEqual(by.projects!.owns, ["roadmap_phase", "epic", "milestone", "risk", "release"])
  assert.deepEqual(by.product!.owns, ["idea", "feedback", "persona", "vision", "experience", "goal", "brief"])
  assert.ok(by.product!.handoffs!.some((h) => h.kind === "brief" && h.on === "approved" && h.to === "epic"))
  assert.ok(by.projects!.handoffs!.some((h) => h.kind === "epic" && h.to === "spec_row"))
  assert.deepEqual(by.ops!.owns, ["deployment", "incident", "audit", "report"])
  for (const name of ["growth", "security"] as const) assert.equal((by[name]!.owns ?? []).length, 0)
})

test("fresh init installs engineering and general; config.yaml has no embedded PM roles", () => {
  const dir = project()
  const m = JSON.parse(readFileSync(join(dir, ".board/domains/installed.json"), "utf8"))
  assert.deepEqual(Object.keys(m.domains).sort(), ["engineering", "general"])
  const cfg = readFileSync(join(dir, ".board/config.yaml"), "utf8")
  assert.doesNotMatch(cfg, /^ {2}roadmapper:/m)
  assert.ok(!existsSync(join(dir, ".opencode/agents/roadmapper.md")))
  assert.ok(loadConfig(join(dir, ".board")).roles.planner)
  assert.equal(loadConfig(join(dir, ".board")).roles.roadmapper, undefined)
})

test("installing a domain whose owns overlaps another installed domain is refused", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  const conflict = customOverlap()
  assert.equal(code(() => installDomain(dir, "overlap", { templates: conflict })), "owns_conflict")
  const msg = errMsg(() => installDomain(dir, "overlap", { templates: conflict }))
  assert.match(msg, /epic/)
  assert.match(msg, /projects/)
  assert.match(msg, /overlap/)
})

function customOverlap() {
  const t = tmp()
  cpSync(T, t, { recursive: true })
  mkdirSync(join(t, "domains/overlap/workflows"), { recursive: true })
  writeFileSync(join(t, "domains/overlap/domain.yaml"), `version: 1
content: skeleton
title: Overlap
summary: Conflicts on epic.
icon: alert
workflows: [roadmap-change]
ready: x
done: y
skills: {manager: plan, executor: build, validator: verify}
grants: {tools: [read], reads: [epic], writes: [epic]}
owns: [epic]
roles:
  roadmapper:
    class: manager
    description: "Drafts and revises phases, epics, milestones, risks and ideas."
    skill: plan
    writes: [roadmap_phase, epic, milestone, risk, idea]
  challenger:
    class: validator
    description: "Reviews project-management revisions against the frozen bar."
    skill: verify
    writes: []
    independent_of: roadmapper
`)
  cpSync(join(T, "domains/projects/workflows/roadmap-change.yaml"), join(t, "domains/overlap/workflows/roadmap-change.yaml"))
  return t
}

test("refs round-trip through file, journal and reopen; invalid refs are refused", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  const b = boardOf(dir)
  const epic = b.file({ kind: "epic", title: "Ship domains", fields: { acceptance: "done" } }, "roadmapper")
  const row = b.file({ kind: "spec_row", title: epic.title, refs: [epic.id] }, "planner")
  assert.deepEqual(row.refs, [epic.id])
  assert.equal(code(() => b.file({ kind: "task", title: "x", refs: ["T-missing"] }, "planner")), "ref_missing")
  b.close()
  assert.deepEqual(boardOf(dir).get(row.id).refs, [epic.id])
})

const journalFiled = (dir: string, kind: string, ref: string) =>
  readFileSync(join(dir, ".board/log/events.ndjson"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line) as { type: string; data: { kind?: string; refs?: string[] } })
    .filter((e) => e.type === "filed" && e.data.kind === kind && (e.data.refs ?? []).includes(ref)).length

test("approval hands off content from brief to epic to spec row exactly once", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  installDomain(dir, "product", { templates: T })
  const b = boardOf(dir)
  const fields = { acceptance: "Switching preserves the selected view.", priority: 2 }
  const brief = b.file({ kind: "brief", title: "Domain switcher brief", body: "Add a domain switcher.", fields }, "strategist")
  b.tag(brief.id, { add: ["planning"] }, "owner")
  b.claim("strategist", { session: "s1", model: "openai/gpt-6.2-sol", agent: "strategist" })
  b.submit("s1", brief.id, { summary: "draft", fields: { evidence: { checks: [{ name: "typecheck", result: "pass" }] } } })
  b.claim("critic", { session: "s2", model: "anthropic/claude-opus-5-5", agent: "critic" })
  b.verify("s2", brief.id, { verdict: "accept" })
  b.decide(brief.id, "approve")
  const epics = b.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id))
  assert.equal(epics.length, 1)
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.deepEqual(b.events.find((e) => e.type === "filed" && e.data.id === epics[0]!.id)?.data.handoff, { from: brief.id })
  const epic = epics[0]!
  assert.equal(epic.domain, "projects")
  assert.deepEqual(epic.fields, fields)
  assert.deepEqual(epic.refs, [brief.id])
  b.sweep()
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  for (let i = 0; i < 2; i++) {
    b.claim("roadmapper", { session: `rm${i}`, model: "openai/gpt-6.2-sol", agent: "roadmapper" })
    b.submit(`rm${i}`, epic.id, { summary: i ? "checked" : "draft" })
  }
  b.claim("challenger", { session: "ch", model: "anthropic/claude-opus-5-5", agent: "challenger" })
  b.verify("ch", epic.id, { verdict: "accept" })
  b.decide(epic.id, "approve")
  const specs = b.list().filter((r) => r.kind === "spec_row" && r.refs?.includes(epic.id))
  assert.equal(specs.length, 1)
  assert.equal(specs[0]!.domain, "engineering")
  assert.equal(journalFiled(dir, "spec_row", epic.id), 1)
  b.close()
  const reopened = boardOf(dir)
  assert.equal(reopened.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id)).length, 1)
  reopened.sweep()
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.equal(journalFiled(dir, "spec_row", epic.id), 1)
  reopened.close()
})

test("handoff is skipped when the target domain is not installed", () => {
  const dir = project()
  installDomain(dir, "product", { templates: T })
  const b = boardOf(dir)
  const brief = b.file({ kind: "brief", title: "No projects domain yet" }, "strategist")
  b.claim("strategist", { session: "s1", model: "openai/gpt-6.2-sol", agent: "strategist" })
  b.submit("s1", brief.id, { summary: "draft" })
  b.claim("critic", { session: "s2", model: "anthropic/claude-opus-5-5", agent: "critic" })
  b.verify("s2", brief.id, { verdict: "accept" })
  b.decide(brief.id, "approve")
  assert.equal(b.list().filter((r) => r.kind === "epic").length, 0)
  b.close()
})

test("a v0.3.4 board with embedded PM roles keeps working until doctor --fix migrates it", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const v034 = readFileSync(join(ROOT, "test/fixtures/config-v034.yaml"), "utf8")
  writeFileSync(join(p.dir, ".board/config.yaml"), v034)
  assert.match(p.cli(["doctor"]).out, /warn\s+roles:.*(roadmapper|pm|embedded|project-management)/i)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  assert.ok(b.config.roles.roadmapper)
  b.close()
  const fixed = p.cli(["doctor", "--fix"])
  assert.equal(fixed.code, 0, fixed.out)
  assert.doesNotMatch(readFileSync(join(p.dir, ".board/config.yaml"), "utf8"), /^ {2}roadmapper:/m)
  assert.ok(JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8")).domains.projects)
  assert.ok(loadConfig(join(p.dir, ".board")).roles.roadmapper)
})

test("views expose domains and records; NAME_LOCK lists them", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  installDomain(dir, "product", { templates: T })
  const b = boardOf(dir)
  b.file({ kind: "epic", title: "E", domain: "projects", fields: { acceptance: "a" } }, "roadmapper")
  const result = viewsFromBoard(b, { now: new Date(), view: "domains" }) as { domains: { items: { name: string; title: string; owns: string[]; screens: unknown[]; default_new?: string; badge: number }[] } }
  assert.ok(result.domains.items.some((d) => d.name === "projects"))
  assert.equal(result.domains.items.find((d) => d.name === "engineering")?.default_new, "spec_row")
  const records = viewsFromBoard(b, { now: new Date(), view: "records", kind: "epic" }) as { records: { items: { id: string; kind: string; domain: string | null; refs: string[] }[] } }
  assert.ok(records.records.items.length >= 1)
  assert.equal(records.records.items[0]!.kind, "epic")
  assert.ok(NAME_LOCK.views.includes("domains"))
  assert.ok(NAME_LOCK.views.includes("records"))
  assert.ok(VIEW_NAMES.includes("domains" as typeof VIEW_NAMES[number]))
  b.close()
})

test("engineering + projects + product: every owned kind files without naming a workflow", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  installDomain(dir, "product", { templates: T })
  const b = boardOf(dir)
  const by = Object.fromEntries(availableDomains(T).map((d) => [d.name, d]))
  const kinds = ["engineering", "projects", "product"].flatMap((name) => by[name]!.owns ?? [])
  for (const kind of kinds) {
    const fields = kind === "epic" ? { acceptance: "ok" } : kind === "release" || kind === "milestone" || kind === "roadmap_phase" ? { date: "2026-06-01" } : undefined
    const rec = b.file({ kind, title: `file ${kind}`, ...(fields ? { fields } : {}) })
    assert.ok(rec.id, kind)
    assert.ok(rec.workflow, kind)
  }
  b.close()
  assert.ok(kinds.includes("idea"))
  assert.ok(kinds.includes("release"))
  assert.ok(kinds.includes("decision"))
})

test("failed handoff is derived pending, reported by doctor, and retried without duplicates", () => {
  const dir = project()
  installDomain(dir, "product", { templates: T })
  installDomain(dir, "projects", { templates: T })
  const cfg = loadConfig(join(dir, ".board"))
  delete cfg.workflows["roadmap-change"]
  const log = join(dir, ".board/log/events.ndjson")
  const broken = Board.open(log, cfg)
  const brief = broken.file({ kind: "brief", title: "Needs epic" }, "strategist")
  broken.claim("strategist", { session: "s1", model: "openai/gpt-6.2-sol", agent: "strategist" })
  broken.submit("s1", brief.id, { summary: "draft" })
  broken.claim("critic", { session: "s2", model: "anthropic/claude-opus-5-5", agent: "critic" })
  broken.verify("s2", brief.id, { verdict: "accept" })
  broken.decide(brief.id, "approve")
  assert.equal(broken.list().filter((r) => r.kind === "epic").length, 0)
  assert.deepEqual(broken.pendingHandoffs(), [{ id: brief.id, to: "epic" }])
  broken.close()
  const p = tmpProject()
  const doctor = p.cli(["doctor"], {}, dir)
  assert.match(doctor.out, /handoff/)
  assert.match(doctor.out, /pending/)
  const fixed = Board.open(log, loadConfig(join(dir, ".board")))
  fixed.sweep()
  assert.equal(fixed.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id)).length, 1)
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  fixed.sweep()
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.equal(fixed.pendingHandoffs().length, 0)
  fixed.close()
})
