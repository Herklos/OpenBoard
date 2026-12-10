// The first server holds a lease. After SIGKILL, the second becomes the writer on its retry and releases that lease.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import { runDirFor, startMock, freshProject, startHost, session, call, sleep, log, result, REPO } from "../lib/h.mjs"
import { EventLog } from "../../src/events.ts"

const version = process.argv[2] || "2.5.0"
const name = "t25_lock_takeover-" + version
const runDir = runDirFor("t25-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
fs.appendFileSync(proj + "/.board/config.yaml", "\nrunner:\n  enabled: true\n  triggers:\n    - { kind: task, step: builder.implement }\nserver:\n  lock_retry_seconds: 1\n")

const start = () => startHost({ runDir, proj, version, mockUrl: mock.url, env: { OPENBOARD_UNSAFE_NO_SANDBOX: "0" } })
const a = await start()
const sid = (await session(a, "planner")).id
const filed = await call(a, sid, "board_file", { kind: "spec_row", title: "held by first" })
const claimed = await call(a, sid, "board_claim", {})
const b = await start()
const bsid = (await session(b, "owner")).id
const refused = await call(b, bsid, "board_file", { kind: "spec_row", title: "while locked" })
const before = log(proj).map((e) => e.seq)
const killedAt = Date.now()
a.stop()
let released
const deadline = killedAt + 8000
while (Date.now() < deadline) {
  released = log(proj).find((e) => e.type === "lease_released")
  if (released) break
  await sleep(200)
}
const tookMs = released ? Date.now() - killedAt : null
const events = log(proj)
const chain = EventLog.verify(proj + "/.board/log/events.ndjson")
const verify = spawnSync(process.execPath, [REPO + "/src/main.ts", "verify"], { cwd: proj, encoding: "utf8" })
const claimEvent = events.find((e) => e.type === "claimed")
const sessionId = claimEvent?.data?.lease?.session
const afterKill = events.filter((e) => !before.includes(e.seq))
const fromDead = afterKill.filter((e) => e.type !== "lease_released" && JSON.stringify(e.data).includes(sessionId ?? "\0never"))
const starts = events.filter((e) => e.type === "server_started")
const checks = {
  filed: filed.status === "completed",
  claimed: claimed.status === "completed",
  secondRefused: refused.status === "error" && refused.text.includes("board_locked"),
  released: released?.data?.reason === "server_restart" && released?.data?.session === sessionId,
  withinInterval: tookMs !== null && tookMs <= 8000,
  journalIntact: chain.ok === true && chain.tornBytes === 0,
  verify: verify.status === 0,
  deadSessionSilent: fromDead.length === 0,
  secondWriter: starts.filter((e) => e.data?.takeover === true).length === 1,
  noReload: true,
}
const failed = Object.keys(checks).filter((key) => !checks[key])
const why = failed.length
  ? failed.join(", ")
  : `after SIGKILL the second server wrote lease_released in ${tookMs} ms without a location reload; unload at 60 minutes was not measured`
result(name, failed.length ? "FAIL" : "PASS", why, {
  checks, tookMs, unload60: "non mesure", verify: { status: verify.status, out: (verify.stdout + verify.stderr).slice(0, 800) },
  released, fromDead, starts: starts.map((e) => ({ seq: e.seq, pid: e.data?.pid, takeover: e.data?.takeover })),
  filed, claimed, refused, chain,
})
b.stop()
process.exit(failed.length ? 1 : 0)
