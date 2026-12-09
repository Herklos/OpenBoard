// The repository's own board, plugin and agents end to end on a live opencode: spec, critique by the other family,
// owner approval, build, independent verify. The project is prepared by `openboard init`; the plugin is the built bundle.
import { SP, runDirFor, startMock, freshProject, startHost, approvedTask, session, call, records, log, result } from "../lib/h.mjs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t0-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const { spec, task, builder: b } = await approvedTask(h)
const claim = (await call(h, b, "board_claim", {})).json()
const submit = await call(h, b, "board_submit", { id: task.id, commit: "abc123", evidence: { check: "npm test", exit_code: 0 } })
const r = (await session(h, "reviewer")).id
const vclaim = (await call(h, r, "board_claim", {})).json()
const verify = (await call(h, r, "board_verify", { id: task.id, verdict: "accept" })).json()
const recs = await records(h)
const pass = claim?.id === task.id && submit.status === "completed" && vclaim?.you_are_verifying === true && verify?.status === "done" && recs.find((x) => x.id === spec.id)?.status === "approved"
result("t0_e2e-" + version, pass ? "PASS" : "FAIL", "spec row, other-family critique, owner approval, task claim, submit with evidence, other-family verify to done, all through live opencode tools", { claim, submit, vclaim, verify, recs: recs.map((x) => `${x.id} ${x.status} ${x.phase}`), events: log(proj).map((e) => `${e.seq} ${e.type}`) })
h.stop(); process.exit(0)
