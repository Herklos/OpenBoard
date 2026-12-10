// Approved spec, planner files the task through live tools, builder and reviewer finish it. No owner-filed task.
import { runDirFor, startMock, freshProject, startHost, session, call, records, log, result } from "../lib/h.mjs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t24-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const planner = (await session(h, "planner")).id
const spec = (await call(h, planner, "board_file", { kind: "spec_row", title: "Retries are bounded" })).json()
await call(h, planner, "board_claim", {})
await call(h, planner, "board_submit", { id: spec.id, summary: "draft" })
const reviewer = (await session(h, "reviewer")).id
await call(h, reviewer, "board_claim", {})
await call(h, reviewer, "board_verify", { id: spec.id, verdict: "accept" })
const owner = (await session(h, "owner")).id
await call(h, owner, "board_decide", { id: spec.id, decision: "approve" })
const claimed = (await call(h, planner, "board_claim", {})).json()
const refusedCall = await call(h, planner, "board_submit", { id: spec.id, summary: "no task yet" })
const refused = refusedCall.json()
const task = (await call(h, planner, "board_file", { kind: "task", title: "Bound retries", body: "A test fails when retries exceed 3.", cites: [spec.id] })).json()
const split = await call(h, planner, "board_submit", { id: spec.id, summary: "one task" })
const builder = (await session(h, "builder")).id
const buildClaim = (await call(h, builder, "board_claim", {})).json()
const submit = await call(h, builder, "board_submit", { id: task.id, evidence: { check: "npm test", exit_code: 0 } })
const reviewer2 = (await session(h, "reviewer")).id
const verifyClaim = (await call(h, reviewer2, "board_claim", {})).json()
const verify = (await call(h, reviewer2, "board_verify", { id: task.id, verdict: "accept" })).json()
const recs = await records(h)
const specRow = recs.find((r) => r.id === spec.id)
const taskRow = recs.find((r) => r.id === task.id)
const pass = claimed?.id === spec.id && claimed?.step === "planner.split_tasks"
  && (refused?.error === "tasks_cite_spec" || String(refusedCall.text).includes("tasks_cite_spec")) && task?.id === "T-1"
  && split.status === "completed" && specRow?.status === "approved"
  && buildClaim?.id === task.id && submit.status === "completed"
  && verifyClaim?.you_are_verifying === true && verify?.status === "done" && taskRow?.status === "done"
result("t24_spec_to_tasks-" + version, pass ? "PASS" : "FAIL", "spec filed, approved, task filed by the planner, builder and reviewer to done, no hand-filed task", {
  claimed, refused, refusedText: refusedCall.text, task, split: split.status, buildClaim, submit: submit.status, verifyClaim, verify, recs: recs.map((r) => `${r.id} ${r.status} ${r.phase}`),
  events: log(proj).map((e) => `${e.seq} ${e.type}`),
})
h.stop()
process.exit(pass ? 0 : 1)
