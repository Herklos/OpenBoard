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

test("templates ship code, pm and product as full domains with owns, screens and handoffs", () => {
  const all = availableDomains(T)
  assert.deepEqual(all.map((d) => d.name), ["code", "growth", "ops", "pm", "product", "security"])
  const by = Object.fromEntries(all.map((d) => [d.name, d]))
  assert.equal(by.code!.content, "full")
  assert.equal(by.pm!.content, "full")
  assert.equal(by.product!.content, "full")
  assert.deepEqual(by.code!.owns, ["spec_row", "task", "decision"])
  assert.deepEqual(by.pm!.owns, ["roadmap_phase", "epic", "milestone", "risk", "release"])
  assert.deepEqual(by.product!.owns, ["idea", "feedback", "persona", "vision", "experience", "goal", "brief"])
  assert.ok(by.pm!.screens!.some((s) => s.id === "roadmap" && s.layout === "timeline"))
  assert.ok(by.product!.handoffs!.some((h) => h.kind === "brief" && h.on === "approved" && h.to === "epic"))
  assert.ok(by.pm!.handoffs!.some((h) => h.kind === "epic" && h.to === "spec_row"))
  for (const name of ["growth", "ops", "security"] as const) assert.equal((by[name]!.owns ?? []).length, 0)
})

test("fresh init installs only code; config.yaml has no embedded PM roles", () => {
  const dir = project()
  const m = JSON.parse(readFileSync(join(dir, ".board/domains/installed.json"), "utf8"))
  assert.deepEqual(Object.keys(m.domains).sort(), ["code"])
  const cfg = readFileSync(join(dir, ".board/config.yaml"), "utf8")
  assert.doesNotMatch(cfg, /^ {2}roadmapper:/m)
  assert.doesNotMatch(cfg, /^ {2}releaser:/m)
  assert.doesNotMatch(cfg, /^ {2}challenger:/m)
  assert.ok(!existsSync(join(dir, ".opencode/agents/roadmapper.md")))
  const loaded = loadConfig(join(dir, ".board"))
  assert.ok(loaded.roles.planner)
  assert.equal(loaded.roles.roadmapper, undefined)
})

test("installing pm + product + code lists owns, screens and handoffs on show", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.equal(p.cli(["domain", "install", "pm"]).code, 0, p.cli(["domain", "install", "pm"]).out)
  assert.equal(p.cli(["domain", "install", "product"]).code, 0)
  const list = p.cli(["domain", "list"])
  assert.match(list.out, /pm\s+full\s+installed/)
  assert.match(list.out, /product\s+full\s+installed/)
  const pm = p.cli(["domain", "show", "pm"])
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
  installDomain(dir, "pm", { templates: T })
  const conflict = customOverlap()
  assert.equal(code(() => installDomain(dir, "overlap", { templates: conflict })), "owns_conflict")
  const msg = errMsg(() => installDomain(dir, "overlap", { templates: conflict }))
  assert.match(msg, /epic/)
  assert.match(msg, /pm/)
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
  cpSync(join(T, "domains/pm/workflows/roadmap-change.yaml"), join(t, "domains/overlap/workflows/roadmap-change.yaml"))
  return t
}

test("refs round-trip through file, journal and reopen; invalid refs are refused", () => {
  const dir = project()
  installDomain(dir, "pm", { templates: T })
  const b = boardOf(dir)
  const epic = b.file({ kind: "epic", title: "Ship domains", fields: { acceptance: "done" } }, "roadmapper")
  const row = b.file({ kind: "spec_row", title: epic.title, refs: [epic.id] }, "planner")
  assert.deepEqual(row.refs, [epic.id])
  assert.equal(code(() => b.file({ kind: "task", title: "x", refs: ["T-missing"] }, "planner")), "ref_missing")
  b.close()
  assert.deepEqual(boardOf(dir).get(row.id).refs, [epic.id])
})

test("approving a brief files an epic with refs when pm is installed; approving an epic files a spec_row", () => {
  const dir = project()
  installDomain(dir, "pm", { templates: T })
  installDomain(dir, "product", { templates: T })
  const b = boardOf(dir)
  const brief = b.file({ kind: "brief", title: "Domain switcher brief" }, "strategist")
  b.claim("strategist", { session: "s1", model: "openai/gpt-6.2-sol", agent: "strategist" })
  b.submit("s1", brief.id, { summary: "draft" })
  b.claim("critic", { session: "s2", model: "anthropic/claude-opus-5-5", agent: "critic" })
  b.verify("s2", brief.id, { verdict: "accept" })
  b.decide(brief.id, "approve")
  const epics = b.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id))
  assert.equal(epics.length, 1)
  assert.equal(epics[0]!.title, brief.title)
  const epic = epics[0]!
  for (let i = 0; i < 2; i++) {
    b.claim("roadmapper", { session: `rm${i}`, model: "openai/gpt-6.2-sol", agent: "roadmapper" })
    b.submit(`rm${i}`, epic.id, { summary: i ? "checked" : "draft", ...(i ? { fields: { acceptance: "shipped" } } : {}) })
  }
  b.claim("challenger", { session: "ch", model: "anthropic/claude-opus-5-5", agent: "challenger" })
  b.verify("ch", epic.id, { verdict: "accept" })
  b.decide(epic.id, "approve")
  const specs = b.list().filter((r) => r.kind === "spec_row" && r.refs?.includes(epic.id))
  assert.equal(specs.length, 1)
  assert.equal(specs[0]!.title, epic.title)
  assert.equal(b.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id)).length, 1)
  b.close()
  const reopened = boardOf(dir)
  assert.equal(reopened.list().filter((r) => r.kind === "epic" && r.refs?.includes(brief.id)).length, 1)
  assert.equal(reopened.list().filter((r) => r.kind === "spec_row" && r.refs?.includes(epic.id)).length, 1)
  reopened.close()
})

test("handoff is skipped when the target domain is not installed", () => {
  const dir = project()
  installDomain(dir, "product", { templates: T })
  const b = boardOf(dir)
  const brief = b.file({ kind: "brief", title: "No pm yet" }, "strategist")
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
  assert.ok(installed.domains.pm)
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
  installDomain(dir, "pm", { templates: T })
  installDomain(dir, "product", { templates: T })
  const b = boardOf(dir)
  b.file({ kind: "epic", title: "E", domain: "pm", fields: { acceptance: "a" } }, "roadmapper")
  const result = viewsFromBoard(b, { now: new Date(), view: "domains" }) as { domains: { items: { name: string; title: string; owns: string[]; screens: unknown[]; badge: number }[] } }
  assert.ok(result.domains.items.some((d) => d.name === "pm"))
  assert.ok(result.domains.items.some((d) => d.name === "code"))
  const records = viewsFromBoard(b, { now: new Date(), view: "records", kind: "epic" }) as { records: { items: { id: string; kind: string; domain: string | null; refs: string[] }[] } }
  assert.ok(records.records.items.length >= 1)
  assert.equal(records.records.items[0]!.kind, "epic")
  assert.ok(NAME_LOCK.views.includes("domains"))
  assert.ok(NAME_LOCK.views.includes("records"))
  assert.ok(VIEW_NAMES.includes("domains" as typeof VIEW_NAMES[number]))
  assert.ok(VIEW_NAMES.includes("records" as typeof VIEW_NAMES[number]))
  b.close()
})

test("web helpers: multi-domain switcher and chips; single-domain render stays without them", () => {
  const switcher = (render as { renderDomainSwitcher?: Function }).renderDomainSwitcher
  const chip = (render as { renderDomainChip?: Function }).renderDomainChip
  assert.equal(typeof switcher, "function")
  assert.equal(typeof chip, "function")
  const domains = [
    { name: "code", title: "Code", icon: "code", owns: ["task"], screens: [{ id: "board", title: "Board", layout: "board", builtin: "board" }], badge: 1 },
    { name: "pm", title: "Project Management", icon: "board", owns: ["epic"], screens: [{ id: "roadmap", title: "Roadmap", layout: "timeline", kinds: ["epic"] }], badge: 2 },
  ]
  assert.match(switcher!(domains, "pm"), /data-domain-switch|domain-switch/)
  assert.match(switcher!(domains, "pm"), /Project Management|pm/)
  assert.match(chip!("pm", "Project Management"), /domain-chip/)
  const one = renderApp({ views: { needs: { items: [{ id: "T-1", title: "Wait", kind: "task", domain: null, reply: "x", summary: "s" }] } } }, "needs")
  assert.doesNotMatch(one, /domain-chip|data-domain-switch/)
  const many = renderApp({
    views: {
      needs: { items: [{ id: "T-1", title: "Wait", kind: "task", domain: "code", reply: "x", summary: "s" }] },
      domains: { items: domains },
    },
  }, "needs", 0, false, null, {}, new Set(), "all", "7d", "all", 0, { multiDomain: true })
  assert.match(many, /domain-chip/)
})
