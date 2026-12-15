import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, cpSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { init } from "../src/install.ts"
import { DomainError, availableDomains, installDomain } from "../src/domain.ts"
import { parse } from "yaml"
import { familyOf, loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { viewsFromBoard, NAME_LOCK, VIEW_NAMES } from "../src/views.ts"
import { renderApp } from "../src/web/render.ts"
import * as render from "../src/web/render.ts"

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

test("shipped agent models have the expected defaults and independent validator families", () => {
  const expected = {
    primary: "xai/grok-4.5", builder: "xai/grok-4.7", reviewer: "openai/gpt-6.2-sol", planner: "xai/grok-4.5",
    strategist: "xai/grok-4.5", analyst: "xai/grok-4.5", critic: "openai/gpt-6.2-sol",
    roadmapper: "xai/grok-4.5", releaser: "xai/grok-4.5", challenger: "openai/gpt-6.2-sol",
    deployer: "xai/grok-4.7", observer: "xai/grok-4.5", auditor: "openai/gpt-6.2-sol",
  }
  const models: Record<string, string> = {}
  for (const file of readdirSync(T, { recursive: true, encoding: "utf8" }).filter((f) => /(?:^|\/)agents\/[^/]+\.md$/.test(f))) {
    const { model } = parse(readFileSync(join(T, file), "utf8").split("---")[1]!)
    const agent = file.split("/").at(-1)!.slice(0, -3)
    if (agent === "owner") assert.equal(model, undefined)
    if (model === undefined) continue
    assert.doesNotMatch(model, /anthropic\/claude|grok-4\.3/i, file)
    models[agent] = model
  }
  assert.deepEqual(models, expected)
  const dir = project()
  for (const domain of ["projects", "product", "ops"]) installDomain(dir, domain, { templates: T })
  const { roles, families } = loadConfig(join(dir, ".board"))
  for (const [name, role] of Object.entries(roles)) {
    if (!role.independent_of) continue
    assert.notEqual(familyOf(models[name]!, families), familyOf(models[role.independent_of]!, families), name)
  }
})

test("templates ship engineering, projects and product as full domains with owns, screens and handoffs", () => {
  const all = availableDomains(T)
  assert.deepEqual(all.map((d) => d.name), ["engineering", "general", "growth", "ops", "product", "projects", "security"])
  const by = Object.fromEntries(all.map((d) => [d.name, d]))
  assert.equal(by.engineering!.content, "full")
  assert.equal(by.projects!.content, "full")
  assert.equal(by.product!.content, "full")
  assert.equal(by.ops!.content, "full")
  assert.deepEqual(by.engineering!.owns, ["spec_row", "task", "decision"])
  assert.deepEqual(by.engineering!.screens!.map((screen) => screen.id), ["board", "tasks", "specs", "reviews", "agents"])
  const specs = by.engineering!.screens!.find((screen) => screen.id === "specs")
  assert.equal(specs?.title, "Specs")
  assert.equal(specs?.layout, "list")
  assert.deepEqual(specs?.kinds, ["spec"])
  assert.deepEqual(by.projects!.owns, ["roadmap_phase", "epic", "milestone", "risk", "release"])
  assert.deepEqual(by.product!.owns, ["idea", "feedback", "persona", "vision", "experience", "goal", "brief"])
  assert.ok(by.projects!.screens!.some((s) => s.id === "roadmap" && s.layout === "timeline"))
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
  assert.doesNotMatch(cfg, /^ {2}releaser:/m)
  assert.doesNotMatch(cfg, /^ {2}challenger:/m)
  assert.ok(!existsSync(join(dir, ".opencode/agents/roadmapper.md")))
  const loaded = loadConfig(join(dir, ".board"))
  assert.ok(loaded.roles.planner)
  assert.equal(loaded.roles.roadmapper, undefined)
})

test("installing projects, product and engineering lists owns, screens and handoffs on show", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.equal(p.cli(["domain", "install", "projects"]).code, 0, p.cli(["domain", "install", "projects"]).out)
  assert.equal(p.cli(["domain", "install", "product"]).code, 0)
  const list = p.cli(["domain", "list"])
  assert.match(list.out, /projects\s+full\s+installed/)
  assert.match(list.out, /product\s+full\s+installed/)
  assert.match(list.out, /roles:\s*roadmapper,\s*releaser,\s*challenger/)
  assert.match(list.out, /owns:\s*roadmap_phase,\s*epic/)
  assert.match(list.out, /screens:\s*Roadmap/)
  assert.match(list.out, /handoffs:\s*epic on approved/)
  assert.match(list.out, /roles:\s*strategist,\s*analyst,\s*critic/)
  assert.match(list.out, /owns:\s*idea,\s*feedback/)
  const pm = p.cli(["domain", "show", "projects"])
  assert.match(pm.out, /Owns:/)
  assert.match(pm.out, /epic/)
  assert.match(pm.out, /Screens:/)
  assert.match(pm.out, /Roadmap/)
  assert.match(pm.out, /Handoffs:/)
  const product = p.cli(["domain", "show", "product"])
  assert.match(product.out, /brief/)
  assert.match(product.out, /Ideas/)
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
  assert.equal(epics[0]!.title, brief.title)
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.deepEqual(b.events.find((e) => e.type === "filed" && e.data.id === epics[0]!.id)?.data.handoff, { from: brief.id })
  assert.equal(b.events.some((e) => e.type === "handoff_failed"), false)
  const epic = epics[0]!
  assert.equal(epic.domain, "projects")
  assert.equal(epic.body, `From ${brief.id} (brief): ${brief.title}\n\n${brief.body}\n\nAcceptance criteria:\n${fields.acceptance}`)
  assert.deepEqual(epic.fields, fields)
  assert.deepEqual(epic.refs, [brief.id])
  assert.deepEqual(epic.tags, [])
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
  const spec = specs[0]!
  assert.equal(spec.title, epic.title)
  assert.equal(spec.domain, "engineering")
  assert.equal(spec.body, `From ${epic.id} (epic): ${epic.title}\n\n${epic.body}\n\nAcceptance criteria:\n${fields.acceptance}`)
  assert.deepEqual(spec.fields, fields)
  assert.deepEqual(spec.refs, [epic.id])
  assert.equal(journalFiled(dir, "spec_row", epic.id), 1)
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.equal(b.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id)).length, 1)
  assert.deepEqual(b.events.map((e) => e.type), [
    "filed", "tagged", "claimed", "advanced", "claimed", "advanced", "advanced", "filed",
    "claimed", "advanced", "claimed", "advanced", "claimed", "advanced", "advanced", "filed",
  ])
  b.close()
  const journal = readFileSync(join(dir, ".board/log/events.ndjson"), "utf8")
  const reopened = boardOf(dir)
  assert.equal(reopened.get(epic.id).body, epic.body)
  assert.deepEqual(reopened.get(epic.id).fields, epic.fields)
  assert.deepEqual(reopened.get(spec.id), spec)
  assert.equal(reopened.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id)).length, 1)
  assert.equal(reopened.list().filter((r) => r.kind === "spec_row" && r.refs?.includes(epic.id)).length, 1)
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.equal(journalFiled(dir, "spec_row", epic.id), 1)
  reopened.sweep()
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.equal(journalFiled(dir, "spec_row", epic.id), 1)
  assert.equal(readFileSync(join(dir, ".board/log/events.ndjson"), "utf8"), journal)
  const brief2 = reopened.file({ kind: "brief", title: "Second brief" }, "strategist")
  reopened.claim("strategist", { session: "s3", model: "openai/gpt-6.2-sol", agent: "strategist" })
  reopened.submit("s3", brief2.id, { summary: "draft" })
  reopened.claim("critic", { session: "s4", model: "anthropic/claude-opus-5-5", agent: "critic" })
  reopened.verify("s4", brief2.id, { verdict: "accept" })
  reopened.decide(brief2.id, "approve")
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.equal(journalFiled(dir, "epic", brief2.id), 1)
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
  const doctor = p.cli(["doctor"])
  assert.match(doctor.out, /warn\s+roles:.*(roadmapper|pm|embedded|project-management)/i)
  const b = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  assert.ok(b.config.roles.roadmapper)
  b.close()
  const fixed = p.cli(["doctor", "--fix"])
  assert.equal(fixed.code, 0, fixed.out)
  assert.match(fixed.out, /pm|fix/i)
  const cfg = readFileSync(join(p.dir, ".board/config.yaml"), "utf8")
  assert.doesNotMatch(cfg, /^ {2}roadmapper:/m)
  const installed = JSON.parse(readFileSync(join(p.dir, ".board/domains/installed.json"), "utf8"))
  assert.ok(installed.domains.projects)
  assert.ok(loadConfig(join(p.dir, ".board")).roles.roadmapper)
})

test("doctor --fix reports customised embedded PM roles instead of overwriting them", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  let v034 = readFileSync(join(ROOT, "test/fixtures/config-v034.yaml"), "utf8")
  v034 = v034.replace('description: "Drafts and revises phases, epics, milestones, risks and ideas."', 'description: "My custom roadmapper."')
  writeFileSync(join(p.dir, ".board/config.yaml"), v034)
  const fixed = p.cli(["doctor", "--fix"])
  assert.match(fixed.out, /custom|kept|hand/i)
  assert.match(readFileSync(join(p.dir, ".board/config.yaml"), "utf8"), /My custom roadmapper/)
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
  assert.ok(VIEW_NAMES.includes("records" as typeof VIEW_NAMES[number]))
  b.close()
})

test("default web snapshot keeps domains and omits records; /api/view/records still works", async () => {
  const { startWeb } = await import("../src/web/server.ts")
  const http = await import("node:http")
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  const web = await startWeb({ root: dir, host: "127.0.0.1", port: 0 })
  const get = (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    http.get({ hostname: "127.0.0.1", port: web.port, path, headers: { host: `127.0.0.1:${web.port}`, authorization: `Bearer ${web.token}` } }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => { body += chunk })
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
    }).on("error", reject)
  })
  try {
    const snap = JSON.parse((await get("/api/snapshot")).body) as { views: Record<string, unknown> }
    assert.ok(snap.views.domains)
    assert.equal(snap.views.records, undefined)
    assert.ok(snap.views.needs)
    assert.ok(snap.views.board)
    const records = await get("/api/view/records?kind=epic")
    assert.equal(records.status, 200)
    assert.ok("items" in JSON.parse(records.body))
  } finally {
    await web.close()
  }
})

test("web helpers: multi-domain switcher, single-domain header chip and per-item chips", () => {
  const switcher = (render as { renderDomainSwitcher?: Function }).renderDomainSwitcher
  const chip = (render as { renderDomainChip?: Function }).renderDomainChip
  const { domainLabel } = render
  assert.equal(typeof switcher, "function")
  assert.equal(typeof chip, "function")
  assert.equal(domainLabel("pm"), "Projects")
  assert.equal(domainLabel("engineering", " Engineering "), "Engineering")
  const domains = [
    { name: "engineering", title: "Engineering", icon: "code", owns: ["task"], screens: [{ id: "board", title: "Board", layout: "board", builtin: "board" }], badge: 1 },
    { name: "projects", title: "Projects", icon: "board", owns: ["epic"], screens: [{ id: "roadmap", title: "Roadmap", layout: "timeline", kinds: ["epic"] }], badge: 2 },
  ]
  const pmSwitch = switcher!(domains, "projects")
  assert.match(pmSwitch, /data-domain-switch|domain-switch/)
  assert.match(pmSwitch, /domain-switch-label">Projects</)
  assert.match(pmSwitch, /aria-label="Projects"/)
  assert.match(pmSwitch, /menuitemradio[^>]*>Projects/)
  assert.match(pmSwitch, /class="caret"/)
  assert.match(switcher!([domains[0]], "engineering"), /data-domain-chip="engineering"/)
  const pmChip = chip!("projects", "Projects")
  assert.match(pmChip, /domain-chip/)
  assert.match(pmChip, />Projects</)
  assert.doesNotMatch(pmChip, /title=/)
  const list = render.renderDomainScreen({ id: "epics", title: "Epics", layout: "list", kinds: ["epic"] }, [
    { id: "E-1", title: "One", kind: "epic", status: "open", column: "queued", role: "roadmapper", step: "draft" },
  ])
  assert.match(list, /class="record-head"[\s\S]*href="#record=E-1"/)
  assert.match(list, /class="record-status"[\s\S]*Planning[\s\S]*class="meta"><span class="bit">roadmapper</)
  const timeline = render.renderDomainScreen({ id: "roadmap", title: "Roadmap", layout: "timeline", kinds: ["epic"] }, [
    { id: "E-1", title: "One", kind: "epic", status: "open", column: "queued", fields: { date: "2026-01-01" } },
  ])
  assert.match(timeline, /timeline-body[\s\S]*record-body[\s\S]*class="meta"/)
  const one = renderApp({ views: { needs: { items: [{ id: "T-1", title: "Wait", kind: "task", domain: null, reply: "x", summary: "s" }] } } }, "needs")
  assert.doesNotMatch(one, /domain-chip|data-domain-switch/)
  const many = renderApp({
    views: {
      needs: { items: [{ id: "T-1", title: "Wait", kind: "task", domain: "engineering", reply: "x", summary: "s" }] },
      domains: { items: domains },
    },
  }, "needs", 0, false, null, {}, new Set(), "all", "7d", "all", 0, { multiDomain: true })
  assert.match(many, /data-domain-chip="engineering">Engineering</)
})

test("product install creates strategist, analyst and critic agent files", () => {
  const dir = project()
  installDomain(dir, "product", { templates: T })
  for (const name of ["strategist", "analyst", "critic"]) {
    assert.ok(existsSync(join(dir, `.opencode/agents/${name}.md`)), name)
  }
})

test("ops install creates deployer, observer and auditor agent files", () => {
  const dir = project()
  installDomain(dir, "ops", { templates: T })
  for (const name of ["deployer", "observer", "auditor"]) {
    assert.ok(existsSync(join(dir, `.opencode/agents/${name}.md`)), name)
  }
})

function fileOwnedKinds(dir: string, domains: string[]) {
  const b = boardOf(dir)
  const by = Object.fromEntries(availableDomains(T).map((d) => [d.name, d]))
  const kinds = domains.flatMap((name) => by[name]!.owns ?? [])
  for (const kind of kinds) {
    const fields = kind === "epic" ? { acceptance: "ok" } : kind === "release" || kind === "milestone" || kind === "roadmap_phase" ? { date: "2026-06-01" } : undefined
    const rec = b.file({ kind, title: `file ${kind}`, ...(fields ? { fields } : {}) })
    assert.ok(rec.id, kind)
    assert.ok(rec.workflow, kind)
  }
  b.close()
  return kinds
}

test("engineering + projects + product: every owned kind files without naming a workflow", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  installDomain(dir, "product", { templates: T })
  const kinds = fileOwnedKinds(dir, ["engineering", "projects", "product"])
  assert.ok(kinds.includes("idea"))
  assert.ok(kinds.includes("release"))
  assert.ok(kinds.includes("decision"))
})

test("engineering + projects: every owned kind files without naming a workflow", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  const kinds = fileOwnedKinds(dir, ["engineering", "projects"])
  assert.ok(kinds.includes("roadmap_phase"))
  assert.ok(kinds.includes("task"))
  assert.ok(!kinds.includes("brief"))
})

test("manifest screens: three layouts render, Projects Roadmap/Releases leave More, timeline orders by date", () => {
  const rows = [
    { id: "M-1", title: "Late", kind: "milestone", status: "open", column: "queued", fields: { date: "2026-09-01" } },
    { id: "P-1", title: "Early", kind: "roadmap_phase", status: "open", column: "queued", fields: { date: "2026-01-01" } },
    { id: "E-1", title: "Mid", kind: "epic", status: "open", column: "queued", fields: { date: "2026-03-01" } },
  ]
  const list = render.renderDomainScreen({ id: "epics", title: "Epics", layout: "list", kinds: ["epic"] }, rows)
  assert.match(list, /record-list|record-row/)
  const board = render.renderDomainScreen({ id: "briefs", title: "Briefs", layout: "board", kinds: ["brief"] }, rows)
  assert.match(board, /domain-board|cols/)
  const timeline = render.renderDomainScreen({ id: "roadmap", title: "Roadmap", layout: "timeline", kinds: ["roadmap_phase", "epic", "milestone"] }, rows)
  assert.match(timeline, /timeline/)
  const early = timeline.indexOf("Early")
  const mid = timeline.indexOf("Mid")
  const late = timeline.indexOf("Late")
  assert.ok(early >= 0 && mid > early && late > mid)
  assert.match(timeline, /2026-01-01/)
  const pmScreens = [
    { id: "roadmap", title: "Roadmap" },
    { id: "epics", title: "Epics" },
    { id: "releases", title: "Releases" },
  ]
  const nav = render.renderNav("roadmap", { domainScreens: pmScreens, domain: "projects" })
  assert.match(nav, /data-domain-screen="projects:roadmap" aria-current="page">Roadmap/)
  assert.match(nav, /data-domain-screen="projects:releases">Releases/)
  const more = nav.match(/<div class="more-panel">([\s\S]*?)<\/div>/)?.[1] ?? ""
  assert.doesNotMatch(more, /data-screen="failures"/)
  assert.doesNotMatch(more, /data-screen="release"/)
  assert.ok([...more.matchAll(/<button\b[^>]*data-screen="roadmap"[^>]*>/g)].every((m) => m[0].includes("data-domain-screen")))
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  const b = boardOf(dir)
  b.file({ kind: "roadmap_phase", title: "Later", fields: { date: "2026-12-01" } }, "roadmapper")
  b.file({ kind: "roadmap_phase", title: "Sooner", fields: { date: "2026-02-01" } }, "roadmapper")
  const records = viewsFromBoard(b, { now: new Date(), view: "records", kind: "roadmap_phase" }) as {
    records: { items: { id: string; title: string; fields?: { date?: string } }[] }
  }
  assert.equal(records.records.items.length, 2)
  for (const item of records.records.items) assert.ok(item.fields?.date)
  const html = render.renderDomainScreen(
    { id: "roadmap", title: "Roadmap", layout: "timeline", kinds: ["roadmap_phase"] },
    records.records.items.map((item) => ({ ...item, kind: "roadmap_phase", status: "open", column: "queued" })),
  )
  assert.ok(html.indexOf("Sooner") < html.indexOf("Later"))
  b.close()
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
  assert.equal(broken.events.some((e) => e.type === "handoff_failed"), false)
  assert.equal(journalFiled(dir, "epic", brief.id), 0)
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
  assert.equal(fixed.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id)).length, 1)
  assert.equal(journalFiled(dir, "epic", brief.id), 1)
  assert.equal(fixed.pendingHandoffs().length, 0)
  fixed.close()
})
