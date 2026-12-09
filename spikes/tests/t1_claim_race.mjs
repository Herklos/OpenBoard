// Test 1: several agent sessions call board_claim at once; exactly one gets the record, the log chain stays intact.
import { runDirFor, startMock, freshProject, startHost, approvedTask, session, call, log, result } from "../lib/h.mjs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t1-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const { spec, builder: filer } = await approvedTask(h, "race 0")
const rounds = []
for (const n of [2, 2, 2, 8, 8]) {
  const task = (await call(h, filer, "board_file", { kind: "task", title: `race ${rounds.length}`, cites: [spec.id] })).json()
  const sids = await Promise.all(Array.from({ length: n }, () => session(h, "builder").then((s) => s.id)))
  const answers = await Promise.all(sids.map((sid) => call(h, sid, "board_claim", {}).then((r) => r.json())))
  const claims = log(proj).filter((e) => e.type === "claimed" && e.data.id === task.id)
  rounds.push({ n, task: task.id, claimEvents: claims.length, winners: answers.filter((a) => a?.id === task.id).length })
}
const ev = log(proj)
const chain = ev.every((e, i) => e.seq === i + 1 && e.prev === (i ? ev[i - 1].hash : "0".repeat(64)))
const pass = rounds.every((r) => r.claimEvents === 1 && r.winners === 1) && chain
result("t1_claim_race-" + version, pass ? "PASS" : "FAIL", `${rounds.length} rounds of 2-8 concurrent agent sessions: claim events per round ${rounds.map((r) => r.claimEvents).join(",")}, hash chain ${chain ? "intact" : "broken"}`, { rounds, events: ev.length, chain })
h.stop(); process.exit(0)
