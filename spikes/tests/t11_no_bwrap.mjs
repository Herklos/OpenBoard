// The sandbox is mandatory. Without a usable bwrap the work agents do not start (claims and shell are refused), unless
// OPENBOARD_UNSAFE_NO_SANDBOX=1, which runs unsandboxed and is written to the board log at every start.
import { runDirFor, startMock, freshProject, startHost, session, call, awaitingSpec, log, records, result, skipNeedsLinux } from "../lib/h.mjs"
import fs from "node:fs"
const version = process.argv[2] || "2.5.0"
if (skipNeedsLinux("t11_no_bwrap-" + version)) process.exit(0)
const runDir = runDirFor("t11-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
fs.mkdirSync(runDir + "/bin"); for (const c of ["cat", "ls", "git", "sh"]) fs.symlinkSync("/usr/bin/" + c, `${runDir}/bin/${c}`)
const env = { PATH: runDir + "/bin" } // no bwrap on PATH
const start = (extra = {}, prev) => startHost({ runDir, proj, version, mockUrl: mock.url, env: { ...env, ...extra }, ...(prev && { port: prev.port, password: prev.password }) })
const sid = async (h, agent) => (await session(h, agent)).id

let h = await start()
const p = await sid(h, "planner")
await call(h, p, "board_file", { kind: "spec_row", title: "x" })
const refusedClaim = await call(h, p, "board_claim", {})
const refusedShell = await call(h, await sid(h, "builder"), "shell", { command: "echo hi > f && cat f" })
const ownerStillReads = (await call(h, await sid(h, "owner"), "board_list", {})).status === "completed"
const noNote = log(proj).filter((e) => e.type === "sandbox_disabled").length
h.stop()

h = await start({ OPENBOARD_UNSAFE_NO_SANDBOX: "1" }, h)
const okClaim = await call(h, await sid(h, "planner"), "board_claim", {})
const okShell = await call(h, await sid(h, "builder"), "shell", { command: "echo hi > f && cat f" })
h.stop()
h = await start({ OPENBOARD_UNSAFE_NO_SANDBOX: "1" }, h)
const notes = log(proj).filter((e) => e.type === "sandbox_disabled").length
const pass = refusedClaim.status === "error" && refusedClaim.text.includes("sandbox_unavailable") && refusedShell.status === "error" && refusedShell.text.includes("sandbox_unavailable") && ownerStillReads && noNote === 0
  && okClaim.status === "completed" && okShell.status === "completed" && okShell.text.includes("hi") && notes >= 2
result("t11_no_bwrap-" + version, pass ? "PASS" : "FAIL", `without bwrap: claim and shell refused (sandbox_unavailable), owner reads still work; with OPENBOARD_UNSAFE_NO_SANDBOX=1: claim and shell work and sandbox_disabled was logged ${notes} times over 2 starts`, { refusedClaim: refusedClaim.text.slice(0, 200), refusedShell: refusedShell.text.slice(0, 200), okShell: okShell.text, notes })
h.stop(); process.exit(0)
