// OB4 on a live opencode: board_link, board_tag (owner only), tag filter, a guard refusal with its next field and a
// project-management flow (roadmapper, other-family challenger, owner gate) through the real tools and schemas.
import { REPO, runDirFor, startMock, freshProject, startHost, session, call, records, log, result } from "../lib/h.mjs"
import { execSync } from "node:child_process"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t14-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
execSync(`node ${REPO}/bin/openboard domain install growth`, { cwd: proj })
const h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const fakea = { providerID: "fakea", id: "m1" }, fakeb = { providerID: "fakeb", id: "m1" }
const refused = (r, code) => r.status === "error" && r.text.includes(code)
const rm = (await session(h, "roadmapper", fakea)).id
const owner = (await session(h, "owner")).id
const steps = {}
// a roadmap-change record through the real tools: the check step refuses an epic with no acceptance, with a next hint
const epic = (await call(h, rm, "board_file", { kind: "epic", title: "an epic" })).json()
await call(h, rm, "board_claim", {})
steps.draft = (await call(h, rm, "board_submit", { id: epic.id, summary: "draft" })).json()
await call(h, rm, "board_claim", {})
steps.noAcceptance = await call(h, rm, "board_submit", { id: epic.id, summary: "check" })
steps.check = (await call(h, rm, "board_submit", { id: epic.id, summary: "check", fields: { acceptance: "All tests pass" } })).json()
const ch = (await session(h, "challenger", fakeb)).id
steps.chClaim = (await call(h, ch, "board_claim", {})).json()
steps.verify = (await call(h, ch, "board_verify", { id: epic.id, verdict: "accept" })).json()
steps.tagByChallenger = await call(h, ch, "board_tag", { id: epic.id, add: ["x"] })
steps.decide = (await call(h, owner, "board_decide", { id: epic.id, decision: "approve" })).json()
const i1 = (await call(h, rm, "board_file", { kind: "idea", title: "first" })).json()
const i2 = (await call(h, rm, "board_file", { kind: "idea", title: "second", links: [{ type: "related_to", target: i1.id }] })).json()
steps.link = (await call(h, rm, "board_link", { id: i1.id, type: "depends_on", target: epic.id })).json()
steps.missing = await call(h, rm, "board_link", { id: i1.id, type: "related_to", target: "I-99" })
steps.self = await call(h, rm, "board_link", { id: i1.id, type: "depends_on", target: i1.id })
steps.other = (await call(h, owner, "board_get", { id: i1.id })).json()
steps.tagByRole = await call(h, rm, "board_tag", { id: i1.id, add: ["alpha"] })
steps.tagByOwner = (await call(h, owner, "board_tag", { id: i1.id, add: [" Alpha ", "v1.2"] })).json()
steps.badTag = await call(h, owner, "board_tag", { id: i1.id, add: ["has space"] })
steps.filtered = (await call(h, owner, "board_list", { tag: "ALPHA" })).json()
const t = log(proj)
const ok =
  epic?.id === "E-1" && refused(steps.noAcceptance, "epic_acceptance_missing") && steps.noAcceptance.text.includes("next") && steps.check?.step === "challenger.review"
  && steps.chClaim?.you_are_verifying === true && steps.verify?.phase === "awaiting_approval" && steps.decide?.status === "approved"
  && refused(steps.tagByChallenger, "owner_only")
  && steps.link?.links?.some((l) => l.target === epic.id && l.direction === "out") && refused(steps.missing, "link_target_missing") && refused(steps.self, "link_self")
  && steps.other?.links?.some((l) => l.type === "related_to" && l.direction === "in" && l.target === i2.id) && steps.other?.related_count === 1 && steps.other?.blocked_by?.length === 0
  && refused(steps.tagByRole, "owner_only") && JSON.stringify(steps.tagByOwner?.tags) === JSON.stringify(["alpha", "v1.2"]) && refused(steps.badTag, "invalid_tag")
  && steps.filtered?.map((r) => r.id).join() === i1.id
  && t.filter((e) => e.type === "linked").length === 1 && t.filter((e) => e.type === "tagged").length === 1
result("t14_pm_tools-" + version, ok ? "PASS" : "FAIL", "board_link (add, missing target, self link, incoming view), owner-only board_tag, tag filter and links on board_file through live opencode tools", { steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, v?.text ? v.text.slice(0, 200) : v])), events: t.map((e) => `${e.seq} ${e.type}`), recs: (await records(h)).map((x) => `${x.id} ${x.status} ${x.phase}`) })
h.stop(); process.exit(0)
