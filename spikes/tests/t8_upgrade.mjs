// Test 8: update opencode by one release (default 2.4.6 -> 2.5.0) on the same HOME and project: the plugin loads, the
// board, sessions and an in-progress claim carry over, and the approval form is re-issued.
import { runDirFor, startMock, freshProject, startHost, approvedTask, awaitingSpec, session, call, records, log, result, sleep, OpenCode, skipNeedsLinux } from "../lib/h.mjs"
const [from, to] = [process.argv[2] || "2.4.6", process.argv[3] || "2.5.0"]
if (skipNeedsLinux(`t8_upgrade-${from}-to-${to}`)) process.exit(0)
const runDir = runDirFor(`t8-${from}-to-${to}`)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
let h = await startHost({ runDir, proj, version: from, mockUrl: mock.url })
const info1 = await (await fetch(h.url + "/api/info", { headers: h.headers })).json()
const { task, builder } = await approvedTask(h)
const waiting = await awaitingSpec(h, "waiting across the upgrade")
await call(h, builder, "board_claim", {})
const before = await records(h)
process.kill(-h.proc.pid, "SIGTERM"); await sleep(3000); h.stop()
h = await startHost({ runDir, proj, version: to, mockUrl: mock.url, port: h.port, password: h.password })
const info2 = await (await fetch(h.url + "/api/info", { headers: h.headers })).json()
const after = await records(h)
const sess = await h.client.session.get({ sessionID: builder }).then((x) => x.id, (e) => String(e))
const forms = (await OpenCode.make({ baseUrl: h.url, headers: h.headers }).form.list({ location: { directory: proj } })).data.filter((f) => String(f.title).includes(waiting.id))
const submit = await call(h, builder, "board_submit", { id: task.id, evidence: { check: "npm test", exit_code: 0 } })
const r = (await session(h, "reviewer")).id
await call(h, r, "board_claim", {})
const verify = (await call(h, r, "board_verify", { id: task.id, verdict: "accept" })).json()
const checks = { versions: [info1.version ?? info1, info2.version ?? info2], boardCarriedOver: JSON.stringify(before) === JSON.stringify(after), sessionCarriedOver: sess === builder, formReissued: forms.length === 1, claimHeldByOldSessionCompleted: submit.status === "completed" && verify?.status === "done" }
const pass = checks.boardCarriedOver && checks.sessionCarriedOver && checks.formReissued && checks.claimHeldByOldSessionCompleted
result(`t8_upgrade-${from}-to-${to}`, pass ? "PASS" : "FAIL", `same plugin source loaded on ${from} and ${to}; board, session and the in-progress claim carried over; the waiting approval got its form again; the pre-upgrade session submitted and a verifier finished it`, { checks })
h.stop(); process.exit(0)
