// OB11 on a live opencode with the scripted model: OPENBOARD_RUNNER=0 keeps the runner off; config alone starts it. A filed task is
// built by a builder session (family A) and accepted by a reviewer session (family B) with nobody driving; the daily
// limit read hot from config.yaml blocks the next record, and raising it lets the runner finish it.
import { REPO, runDirFor, startMock, freshProject, startHost, approvedTask, records, log, sleep, result } from "../lib/h.mjs"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
const runDir = runDirFor("t17-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const cfgPath = proj + "/.board/config.yaml"
const setRunner = (limits) => fs.writeFileSync(cfgPath, fs.readFileSync(cfgPath, "utf8").replace(/\nrunner:[\s\S]*?(?=\n\S|$)/, "") + `\nrunner:\n  enabled: true\n  max_concurrent: 2\n  max_per_role: 1\n  idle_stop_seconds: 60\n  ${limits}\n`)
const audit = () => log(proj).filter((e) => e.type.startsWith("runner_")).map((e) => `${e.type}:${e.data.role ?? ""}${e.data.outcome ? ":" + e.data.outcome : ""}`)
const phase = async (h, id) => (await records(h)).find((r) => r.id === id)
const until = async (h, id, want, ms = 90000) => { for (let t = 0; t < ms; t += 500) { if ((await phase(h, id))?.status === want) return true; await sleep(500) } return false }
const cli = (...a) => spawnSync(process.execPath, [`${REPO}/bin/openboard`, ...a], { cwd: proj, encoding: "utf8" })
const env = { OPENBOARD_SWEEP_MS: "1000" }
setRunner("max_sessions_per_day: 20")

let h = await startHost({ runDir, proj, version, mockUrl: mock.url, env: { ...env, OPENBOARD_RUNNER: "0" } })
const { task } = await approvedTask(h, "off by default")
await sleep(4000)
const offAudit = audit()
const stillQueued = (await phase(h, task.id))?.phase === "queued"
h.stop()

h = await startHost({ runDir, proj, version, mockUrl: mock.url, port: h.port, password: h.password, env })
const done = await until(h, task.id, "done")
await sleep(1500)
const first = audit()

setRunner("max_sessions_per_day: 2")
const second = await approvedTask(h, "blocked by the day limit")
await sleep(5000)
const blocked = (await phase(h, second.task.id))?.phase === "queued" && audit().length === first.length
setRunner("max_sessions_per_day: 20")
const lifted = await until(h, second.task.id, "done")
const last = audit()
const verify = cli("verify")
h.stop()
const board = fs.existsSync(proj + "/.board/BOARD.md")
const started = (a) => a.filter((x) => x.startsWith("runner_started")).map((x) => x.split(":")[1]).join()
const pass = offAudit.length === 0 && stillQueued && done && /builder/.test(started(first)) && /reviewer/.test(started(first)) && first.filter((x) => x.startsWith("runner_stopped")).every((x) => x.endsWith(":advanced") || x.endsWith(":failed")) && !last.some((x) => x.startsWith("runner_suspended")) && blocked && lifted && verify.status === 0 && /projections ok/.test(verify.stdout) && board
result("t17_runner-" + version, pass ? "PASS" : "FAIL", "with OPENBOARD_RUNNER=0 nothing started although the config enables the runner; with the variable unset, the runner started a builder (family alpha) and then a reviewer (family beta) and the filed task reached done with nobody driving; max_sessions_per_day read hot from config.yaml blocked the next record until it was raised, and verify reports no projection difference", { offAudit, stillQueued, done, first, blocked, lifted, last, verify: verify.stdout.trim() })
process.exit(0)
