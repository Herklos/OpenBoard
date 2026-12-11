// Test 5: kill -9 the server mid-step and append a torn log line, then restart.
// A reader ignores the torn tail. Truncation happens when the writer opens. The orphan lease is released then.
import { runDirFor, startMock, freshProject, startHost, approvedTask, session, call, records, sleep, log, result } from "../lib/h.mjs"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t5-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir, { leaseMinutes: 3 })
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
const lines = log(proj).filter((e) => !e.torn).length
fs.appendFileSync(proj + "/.board/log/events.ndjson", '{"seq":99,"ts":"x","type":"claimed","data":{"id":"T-2","le')
const tornWhileReader = fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8").includes('"seq":99')
h = await startHost({ runDir, proj, version, mockUrl: mock.url, port, password })
const readerStillTorn = fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8").includes('"seq":99')
const listed = await records(h)
const listedIds = listed.map((r) => r.id).sort()
const beforeIds = before.map((r) => r.id).sort()
const wake = (await call(h, (await session(h, "builder")).id, "board_claim", {})).json()
const t0 = Date.now()
let released
while (Date.now() - t0 < 15000) {
  released = log(proj).find((e) => e.type === "lease_released" && e.data?.id === task.id)
  if (released && !fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8").includes('"seq":99')) break
  await sleep(200)
}
const raw = fs.readFileSync(proj + "/.board/log/events.ndjson", "utf8")
const ev = log(proj).filter((e) => !e.torn)
const chain = ev.every((e, i) => e.seq === i + 1 && e.prev === (i ? ev[i - 1].hash : "0".repeat(64)))
const checks = {
  claimed: claimed?.id === task.id,
  secondFiled: t2?.id != null,
  readerIgnoredTornLine: tornWhileReader && readerStillTorn && listedIds.join() === beforeIds.join(),
  writerTruncatedTornLine: !raw.includes('"seq":99'),
  chain,
  orphanLeaseReleased: released?.data?.reason === "server_restart",
  reclaimedAfterRelease: wake?.id === task.id,
  replayKeptPriorLines: ev.length >= lines,
}
const pass = Object.values(checks).every(Boolean)
result("t5_crash_restart-" + version, pass ? "PASS" : "FAIL", pass
  ? "kill -9 plus a torn tail: the reader left the torn line, the writer truncated it, and the orphan lease was released on restart"
  : "see checks", { checks, wake: wake?.id, released, events: ev.map((e) => `${e.seq} ${e.type}`) })
h.stop(); process.exit(pass ? 0 : 1)
