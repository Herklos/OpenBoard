// Test 5: kill -9 the server mid-step (model call in flight) and append a torn log line, then restart:
// state recovered, the lease held until it expires, then the record is claimable again.
import { runDirFor, startMock, freshProject, startHost, approvedTask, session, call, records, sleep, log, result } from "../lib/h.mjs"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t5-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir, { leaseMinutes: 3 }) // longer than one 120s start plus a fast restart
let h = await startHost({ runDir, proj, version, mockUrl: mock.url })
const { task, builder: b0 } = await approvedTask(h)
const t2 = (await call(h, b0, "board_file", { kind: "task", title: "second", cites: ["S-1"] })).json()
const s = (await session(h, "builder")).id
const claimed = (await call(h, s, "board_claim", {})).json()
const before = await records(h)
void h.client.session.prompt({ sessionID: s, text: "STALL 60000 keep working" }).catch(() => {})
await sleep(1500)
const { port, password } = h
h.stop()
await sleep(500)
const lines = log(proj).length
fs.appendFileSync(proj + "/.board/log/events.ndjson", '{"seq":99,"ts":"x","type":"claimed","data":{"id":"T-2","le') // torn write
h = await startHost({ runDir, proj, version, mockUrl: mock.url, port, password, env: { OPENBOARD_SWEEP_MS: "2000" } })
const after = await records(h)
const raw = fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8")
const ev = log(proj)
const chain = ev.every((e, i) => e.seq === i + 1 && e.prev === (i ? ev[i - 1].hash : "0".repeat(64)))
const early = (await call(h, (await session(h, "builder")).id, "board_claim", {})).json()
await sleep(185_000)
const swept = log(proj).some((e) => e.type === "lease_expired" && e.data.id === task.id) // by the timer: no board call since
const late = (await call(h, (await session(h, "builder")).id, "board_claim", {})).json()
const same = JSON.stringify(before) === JSON.stringify(after)
const pass = same && claimed?.id === task.id && !raw.includes('"seq":99') && ev.length >= lines && chain && early?.id === t2.id && swept && late?.id === task.id
result("t5_crash_restart-" + version, pass ? "PASS" : "FAIL", "kill -9 during an in-flight model step plus a torn log line: replay dropped the torn line, the projection was identical, the lease held until expiry (another task was handed out first), the timer sweep expired it with no board call, then the first task was reclaimed", { checks: { projectionEqual: same, tornLineGone: !raw.includes('"seq":99'), chain, early: early?.id, swept, late: late?.id }, events: ev.map((e) => `${e.seq} ${e.type}`) })
h.stop(); process.exit(0)
