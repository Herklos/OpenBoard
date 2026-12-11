// A real server applies openboard file, approve and start. The CLI does not prompt a model.
// Reaching the approval gate is done in-process after the server stops, so no model is asked.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import { runDirFor, startMock, freshProject, startHost, log, result, REPO, sleep } from "../lib/h.mjs"
import { EventLog } from "../../src/events.ts"
import { Board } from "../../src/store.ts"
import { loadConfig } from "../../src/config.ts"
import { readLock } from "../../src/lock.ts"

const version = process.argv[2] || "2.5.0"
const name = "t26_inbox-" + version
const ocRoot = `${REPO}/spikes/oc/${version}`
const ready = fs.existsSync(`${ocRoot}/.ready`) || fs.existsSync(`${ocRoot}/node_modules/.bin/opencode`)
if (!ready) {
  result(name, "FAIL", `missing spikes/oc/${version}; opencode ${version} was not installed here`, {})
  process.exit(1)
}
const runDir = runDirFor("t26-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
fs.appendFileSync(proj + "/.board/config.yaml", "\nrunner:\n  enabled: false\n")
const mockLog = runDir + "/mockllm.ndjson"
const mockLines = () => { try { return fs.readFileSync(mockLog, "utf8").split("\n").filter(Boolean).length } catch { return 0 } }
let host = await startHost({ runDir, proj, version, mockUrl: mock.url })
const cli = (args) => spawnSync(process.execPath, [REPO + "/src/main.ts", ...args], { cwd: proj, encoding: "utf8", timeout: 30000 })
const before = mockLines()
const filed = cli(["file", "--kind", "spec_row", "--title", "Inbox file", "--wait", "15"])
host.stop()
const logDir = proj + "/.board/log"
const stopped = Date.now()
while (readLock(logDir) && Date.now() - stopped < 3000) await sleep(100)
// SIGKILL skips the lock release. A defunct pid still passes kill(0), so the journal looks held. The process cannot run.
if (readLock(logDir)) fs.writeFileSync(logDir + "/.lock", "")
const board = Board.open(proj + "/.board/log/events.ndjson", loadConfig(proj + "/.board"))
const id = board.records().find((record) => record.title === "Inbox file")?.id
if (id) {
  board.claim("planner", { session: "s-plan", model: "fakea/m1", agent: "planner" })
  board.submit("s-plan", id, { summary: "draft" })
  board.claim("reviewer", { session: "s-rev", model: "fakeb/m1", agent: "reviewer" })
  board.verify("s-rev", id, { verdict: "accept" })
}
board.close()
host = await startHost({ runDir, proj, version, mockUrl: mock.url })
const approved = id ? cli(["approve", id, "--yes", "--wait", "15"]) : { status: 1, stdout: "", stderr: "no id" }
const afterDecision = mockLines()
const cfgPath = proj + "/.board/config.yaml"
const cfgText = fs.readFileSync(cfgPath, "utf8").replace(/\nrunner:[\s\S]*$/, "\nrunner:\n  enabled: true\n  triggers: []\n")
fs.writeFileSync(cfgPath, cfgText)
const started = id && approved.status === 0 ? cli(["start", "planner", id, "--wait", "15"]) : { status: null, stdout: "", stderr: "" }
const chain = EventLog.verify(proj + "/.board/log/events.ndjson")
const verify = spawnSync(process.execPath, [REPO + "/src/main.ts", "verify"], { cwd: proj, encoding: "utf8" })
const events = log(proj)
const filedEvent = events.find((e) => e.type === "filed" && e.data?.title === "Inbox file")
const checks = {
  filed: filed.status === 0 && filedEvent?.data?.via === "cli" && filedEvent?.data?.by?.role === "owner" && filedEvent.data.by.model === undefined,
  approved: approved.status === 0 && events.some((e) => e.type === "inbox_applied" && e.data?.action === "approve" && e.data?.via === "cli"),
  started: started.status === 0 && events.some((e) => e.type === "runner_started" && e.data?.via === "cli"),
  noModelForFileOrApprove: afterDecision === before,
  journal: chain.ok === true && verify.status === 0,
}
const failed = Object.keys(checks).filter((key) => !checks[key])
const clip = (r) => `${r.stdout || ""}${r.stderr || ""}`.slice(0, 600)
result(name, failed.length ? "FAIL" : "PASS", failed.length ? failed.join(", ") : "file, approve and start applied; file and approve did not call the mock", {
  checks,
  filed: { status: filed.status, out: clip(filed) },
  approved: { status: approved.status, out: clip(approved) },
  started: { status: started.status, out: clip(started) },
  mockBefore: before, mockAfterDecision: afterDecision, chain, verify: verify.status,
})
host.stop()
process.exit(failed.length ? 1 : 0)
