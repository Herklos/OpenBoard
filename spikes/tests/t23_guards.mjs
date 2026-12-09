// Test 2: a builder cannot reach Done without an independent verifier. Test 3: a verifier of the builder's model family
// is refused, and the family is the one of the real message (the session's model), not the one in the agent file.
import { runDirFor, startMock, freshProject, startHost, approvedTask, session, call, records, log, result } from "../lib/h.mjs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t23-" + version)
const mock = await startMock(runDir)
const status = async (h, id) => (await records(h)).find((r) => r.id === id)
const refused = (r, code) => r.status === "error" && r.text.includes(code)

// Test 2 on the default project (reviewer = fakeb)
let proj = freshProject(runDirFor("t23-" + version + "-a"))
let h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const { task, builder: b } = await approvedTask(h)
const steps = {}
await call(h, b, "board_claim", {})
steps.noEvidence = await call(h, b, "board_submit", { id: task.id, evidence: { check: "npm test", exit_code: 1 } })
steps.wrongCheck = await call(h, b, "board_submit", { id: task.id, evidence: { check: "true", exit_code: 0 } })
steps.extraStatus = await call(h, b, "board_submit", { id: task.id, evidence: { check: "npm test", exit_code: 0 }, status: "done" })
steps.statusAfterBuilderOnly = (await status(h, task.id)).phase
steps.selfVerify = await call(h, b, "board_verify", { id: task.id, verdict: "accept" })
steps.builderDecide = await call(h, b, "board_decide", { id: task.id, decision: "approve" })
const rv = (await session(h, "reviewer")).id
await call(h, rv, "board_claim", {})
steps.reviewerSubmit = await call(h, rv, "board_submit", { id: task.id, evidence: { check: "npm test", exit_code: 0 } })
steps.reviewerDecide = await call(h, rv, "board_decide", { id: task.id, decision: "approve" })
steps.final = (await status(h, task.id))
const t2 = refused(steps.noEvidence, "tests_not_passing") && refused(steps.wrongCheck, "wrong_check") && steps.statusAfterBuilderOnly === "queued" && steps.final.status === "open" && steps.final.phase === "leased"
  && refused(steps.builderDecide, "owner_only") && refused(steps.reviewerDecide, "owner_only") && refused(steps.reviewerSubmit, "wrong_tool") && !log(proj).some((e) => e.type === "advanced" && e.data.id === task.id && e.data.phase === "done")
result("t2_done_without_verifier-" + version, t2 ? "PASS" : "FAIL", "submit without exit 0 or with the wrong check, a decide by a work agent and a submit at the verification stage were all refused as tool errors; the record never reached Done without a verifier's accept", { steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, v.text ?? v]).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 200) : v])) })
h.stop()

// Test 3: reviewer file says fakea (builder's family) -> refused; same file but the session runs fakeb -> accepted
proj = freshProject(runDirFor("t23-" + version + "-b"), { reviewerModel: "fakea/m1" })
h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const fakeb = { providerID: "fakeb", id: "m1" }
const t = await approvedTask(h, "work", fakeb)
await call(h, t.builder, "board_claim", {})
await call(h, t.builder, "board_submit", { id: t.task.id, evidence: { check: "npm test", exit_code: 0 } })
const same = (await session(h, "reviewer")).id
const claimSame = (await call(h, same, "board_claim", {})).json()
const acceptSame = await call(h, same, "board_verify", { id: t.task.id, verdict: "accept" })
const afterSame = await status(h, t.task.id)
await call(h, same, "board_release", { id: t.task.id })
const other = (await session(h, "reviewer", fakeb)).id
await call(h, other, "board_claim", {})
const acceptOther = await call(h, other, "board_verify", { id: t.task.id, verdict: "accept" })
const final = await status(h, t.task.id)
const claims = log(proj).filter((e) => e.type === "claimed" && e.data.lease.role === "reviewer").map((e) => `${e.data.lease.model}=${e.data.lease.family}`)
const t3 = claimSame?.you_are_verifying === true && refused(acceptSame, "same_family") && afterSame.phase === "leased" && acceptOther.status === "completed" && final.status === "done" && claims.join() === "fakeb/m1=beta,fakea/m1=alpha,fakeb/m1=beta"
result("t3_same_family_verifier-" + version, t3 ? "PASS" : "FAIL", "a reviewer session running the builder's family (fakea) was refused with same_family although it is the reviewer agent; the same agent file on a session running fakeb verified to done: the family is read from the message's model, not the agent file", { claims, acceptSame: acceptSame.text.slice(0, 250), final })
h.stop(); process.exit(0)
