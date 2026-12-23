import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, codeOf, tmp, tmpProject } from "./helpers.ts"
import { init } from "../src/install.ts"
import { installDomain, availableDomains } from "../src/domain.ts"
import { loadConfig, parseRunner } from "../src/config.ts"
import { deposit, drainInbox } from "../src/inbox.ts"
import { Board, BoardError, KINDS } from "../src/store.ts"

const T = join(ROOT, "templates")
const project = () => {
  const dir = tmp()
  init(dir, { templates: T, plugin: join(built(), "plugin.js"), version: "0.0.1" })
  return dir
}
const boardOf = (dir: string) => Board.open(join(dir, ".board/log/events.ndjson"), loadConfig(join(dir, ".board")))
const journalFiled = (dir: string, kind: string, ref: string) =>
  readFileSync(join(dir, ".board/log/events.ndjson"), "utf8").trim().split("\n")
    .map((line) => JSON.parse(line) as { type: string; data: { kind?: string; refs?: string[] } })
    .filter((e) => e.type === "filed" && e.data.kind === kind && (e.data.refs ?? []).includes(ref)).length

const OBS = { session: "s-obs", model: "openai/gpt-6.2-sol", agent: "observer" }
const AUD = { session: "s-aud", model: "anthropic/claude-opus-5-5", agent: "auditor" }
const DEP = { session: "s-dep", model: "openai/gpt-6.2-sol", agent: "deployer" }

function approveIncident(b: Board, title = "API 500s") {
  const incident = b.file({ kind: "incident", title }, "observer")
  b.claim("observer", OBS, incident.id)
  b.submit(OBS.session, incident.id, { summary: "draft" })
  b.claim("auditor", AUD, incident.id)
  b.verify(AUD.session, incident.id, { verdict: "accept" })
  b.decide(incident.id, "approve")
  return incident
}

test("ops is full and installs beside engineering, projects, product and general with no ownership overlap", () => {
  const by = Object.fromEntries(availableDomains(T).map((d) => [d.name, d]))
  assert.equal(by.ops!.content, "full")
  assert.equal(by.ops!.version, 2)
  assert.deepEqual(by.ops!.owns, ["deployment", "incident", "audit", "report"])
  assert.deepEqual(by.ops!.grants.reads, ["release", "task", "spec_row", "deployment", "incident", "audit", "report"])
  assert.deepEqual(by.ops!.grants.writes, ["deployment", "incident", "audit", "report"])
  assert.deepEqual(by.ops!.roles!.deployer!.writes, ["deployment"])
  assert.equal(by.ops!.roles!.deployer!.class, "executor")
  assert.equal(by.ops!.roles!.deployer!.skill, "build")
  assert.deepEqual(by.ops!.roles!.observer!.writes, ["incident", "report"])
  assert.equal(by.ops!.roles!.observer!.class, "executor")
  assert.deepEqual(by.ops!.roles!.auditor!.writes, ["audit"])
  assert.equal(by.ops!.roles!.auditor!.class, "validator")
  assert.equal(by.ops!.roles!.auditor!.skill, "verify")
  assert.equal(by.ops!.roles!.auditor!.independent_of, "deployer")
  assert.equal(by.ops!.roles!.releaser, undefined)
  assert.equal(by.ops!.roles!.challenger, undefined)
  assert.deepEqual(by.ops!.workflows, ["deploy-release", "incident-triage", "audit-deployment"])
  assert.ok(by.ops!.screens!.some((s) => s.id === "deployments" && s.layout === "list" && s.kinds?.includes("deployment")))
  assert.ok(by.ops!.screens!.some((s) => s.id === "incidents" && s.layout === "board" && s.kinds?.includes("incident")))
  assert.ok(by.ops!.screens!.some((s) => s.id === "audits" && s.layout === "list" && s.kinds?.includes("audit")))
  assert.ok(by.ops!.screens!.some((s) => s.id === "reports" && s.layout === "timeline" && s.kinds?.includes("report")))
  assert.ok(by.ops!.handoffs!.some((h) => h.kind === "incident" && h.on === "approved" && h.to === "spec_row"))
  assert.ok(by.ops!.handoffs!.some((h) => h.kind === "incident" && h.on === "approved" && h.to === "feedback"))
  const owned = new Map<string, string>()
  for (const d of availableDomains(T)) for (const kind of d.owns ?? []) {
    assert.equal(owned.has(kind), false, `${kind} owned by ${owned.get(kind)} and ${d.name}`)
    owned.set(kind, d.name)
  }
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  for (const name of ["projects", "product", "ops"]) assert.equal(p.cli(["domain", "install", name]).code, 0)
  const doctor = p.cli(["doctor"])
  assert.equal(doctor.code, 0, doctor.out)
  assert.doesNotMatch(doctor.out, /FAIL\s+owns/)
  assert.match(doctor.out, /^ok\s+domains:/m)
  const cfg = loadConfig(join(p.dir, ".board"))
  assert.equal(cfg.roles.releaser!.writes.includes("release"), true)
  assert.equal(cfg.domains.projects!.owns!.includes("release"), true)
  assert.equal(cfg.domains.ops!.owns!.includes("release"), false)
})

test("runner triggers accept the new kinds because the list is the kind list", () => {
  for (const kind of ["deployment", "incident", "audit", "report"])
    assert.equal(parseRunner({ triggers: [{ kind }] }).error, undefined, kind)
  assert.ok((KINDS as readonly string[]).includes("deployment"))
})

test("filing each ops kind assigns Y, H, A and Q", () => {
  const dir = project()
  installDomain(dir, "ops", { templates: T })
  const b = boardOf(dir)
  assert.equal(b.file({ kind: "deployment", title: "ship" }, "deployer").id, "Y-1")
  assert.equal(b.file({ kind: "incident", title: "down" }, "observer").id, "H-1")
  assert.equal(b.file({ kind: "audit", title: "check" }, "auditor").id, "A-1")
  assert.equal(b.file({ kind: "report", title: "note" }, "observer").id, "Q-1")
  b.close()
})

test("an approved incident files one spec row and one feedback, and replay does not file again", () => {
  const dir = project()
  installDomain(dir, "projects", { templates: T })
  installDomain(dir, "product", { templates: T })
  installDomain(dir, "ops", { templates: T })
  const b = boardOf(dir)
  const incident = approveIncident(b)
  const specs = b.list().filter((r) => r.kind === "spec_row" && r.refs?.includes(incident.id))
  const feedback = b.list().filter((r) => r.kind === "feedback" && r.refs?.includes(incident.id))
  assert.equal(specs.length, 1)
  assert.equal(feedback.length, 1)
  assert.equal(specs[0]!.domain, "engineering")
  assert.equal(feedback[0]!.domain, "product")
  assert.deepEqual(specs[0]!.refs, [incident.id])
  assert.deepEqual(feedback[0]!.refs, [incident.id])
  assert.equal(journalFiled(dir, "spec_row", incident.id), 1)
  assert.equal(journalFiled(dir, "feedback", incident.id), 1)
  b.sweep()
  assert.equal(journalFiled(dir, "spec_row", incident.id), 1)
  b.close()
  const again = boardOf(dir)
  again.sweep()
  assert.equal(again.list().filter((r) => r.kind === "spec_row" && r.refs?.includes(incident.id)).length, 1)
  assert.equal(again.list().filter((r) => r.kind === "feedback" && r.refs?.includes(incident.id)).length, 1)
  assert.equal(journalFiled(dir, "spec_row", incident.id), 1)
  assert.equal(journalFiled(dir, "feedback", incident.id), 1)
  again.close()
})

test("with product absent an approved incident files only the spec row", () => {
  const dir = project()
  installDomain(dir, "ops", { templates: T })
  const b = boardOf(dir)
  const incident = approveIncident(b, "No product domain")
  assert.equal(b.list().filter((r) => r.kind === "spec_row" && r.refs?.includes(incident.id)).length, 1)
  assert.equal(b.list().filter((r) => r.kind === "feedback").length, 0)
  b.close()
})

test("an auditor in the deployer's family cannot accept the deployment", () => {
  const dir = project()
  installDomain(dir, "ops", { templates: T })
  const b = boardOf(dir)
  const deployment = b.file({ kind: "deployment", title: "prod" }, "deployer")
  b.claim("deployer", DEP, deployment.id)
  b.submit(DEP.session, deployment.id, { summary: "deployed" })
  b.claim("auditor", { session: "s-same", model: "openai/gpt-6.2-sol", agent: "auditor" }, deployment.id)
  assert.equal(codeOf(() => b.verify("s-same", deployment.id, { verdict: "accept" })), "same_family")
  assert.throws(() => b.verify("s-same", deployment.id, { verdict: "accept" }), (e: BoardError) => e.code === "same_family")
  b.close()
})

test("doctor reports runner signals and warns when incident has no owning domain", () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  assert.match(p.cli(["doctor"]).out, /^ok +signals: off \(external sources off\)$/m)
  const config = join(p.dir, ".board/config.yaml")
  const original = readFileSync(config, "utf8")
  writeFileSync(config, original.replace(/^runner:\n/m, "runner:\n  signals: { incident_after: 2, sources: [ci] }\n"))
  const enabled = p.cli(["doctor"]).out
  assert.match(enabled, /^ok +signals: runner failures file an incident after 2 \(external sources: ci\)$/m)
  assert.match(enabled, /^warn +signals: no installed domain owns incident$/m)
  assert.equal(p.cli(["domain", "install", "ops"]).code, 0)
  assert.doesNotMatch(p.cli(["doctor"]).out, /^warn +signals:/m)
})

test("external signals require an enabled source and incident owner, then deduplicate until closed", async () => {
  const dir = project()
  const boardDir = join(dir, ".board")
  const config = join(boardDir, "config.yaml")
  const args = { source: "ci", signature: "api", title: "CI failed", body: "Build log" }
  const enqueue = async (b: Board, bucket: "done" | "rejected", overrides = {}) => {
    const { name } = deposit(boardDir, "signal", { ...args, ...overrides })
    await drainInbox(b, boardDir)
    return JSON.parse(readFileSync(join(boardDir, "inbox", bucket, name), "utf8"))
  }
  let b = boardOf(dir)
  assert.equal((await enqueue(b, "rejected")).error.code, "signal_source_not_enabled")
  b.close()
  writeFileSync(config, readFileSync(config, "utf8").replace(/^runner:\n/m, "runner:\n  signals: { sources: [ci] }\n"))
  b = boardOf(dir)
  const { error } = await enqueue(b, "rejected")
  assert.equal(error.code, "signal_no_incident_owner")
  assert.equal(error.next, "openboard domain install ops")
  b.close()

  installDomain(dir, "ops", { templates: T })
  b = boardOf(dir)
  assert.equal((await enqueue(b, "rejected", { source: "other" })).error.code, "signal_source_not_enabled")
  assert.equal((await enqueue(b, "rejected", { signature: "bad\nvalue" })).error.code, "schema_invalid")
  const { id } = (await enqueue(b, "done")).result
  const incident = b.get(id)
  assert.equal(incident.domain, "ops")
  assert.equal(incident.title, args.title)
  assert.equal(incident.body, args.body)
  assert.deepEqual(incident.fields, { source: "ci", signature: "ci/api" })
  const filed = () => b.events.filter((e) => e.type === "filed" && e.data.kind === "incident")
  assert.deepEqual(filed()[0]!.data.signal, { source: "ci", signature: "api" })
  assert.equal(filed()[0]!.data.by, undefined)
  assert.deepEqual((await enqueue(b, "done")).result, { id, deduplicated: true })
  assert.equal(filed().length, 1)
  b.claim("observer", OBS, id)
  b.submit(OBS.session, id, { summary: "draft" })
  b.claim("auditor", AUD, id)
  b.verify(AUD.session, id, { verdict: "accept" })
  b.decide(id, "approve")
  assert.equal(b.get(id).run.phase, "done")
  assert.notEqual((await enqueue(b, "done")).result.id, id)
  assert.equal(filed().length, 2)
  b.close()
})
