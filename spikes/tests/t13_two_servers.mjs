// A second server reads while the writer is alive. After SIGKILL, a new server takes over the stale lock.
import { runDirFor, startMock, freshProject, startHost, session, call, sleep, log, result } from "../lib/h.mjs"
import { EventLog } from "../../src/events.ts"

const version = process.argv[2] || "2.5.0"
const name = "t13_two_servers-" + version
const runDir = runDirFor("t13-" + version)
const mock = await startMock(runDir)
const proj = freshProject(runDir)
const start = () => startHost({ runDir, proj, version, mockUrl: mock.url, env: { OPENBOARD_UNSAFE_NO_SANDBOX: "0" } })
const tool = async (h, name, args) => call(h, (await session(h, "planner")).id, name, args)
const file = (h, title) => tool(h, "board_file", { kind: "spec_row", title })

const a = await start()
const first = await file(a, "first row")
const b = await start()
const refused = await file(b, "read-only server")
const listed = await tool(b, "board_list", {})
const stillWritable = await file(a, "writer still active")
a.stop()
await sleep(1000)
const c = await start()
const takeover = await file(c, "writer after SIGKILL")

const chain = EventLog.verify(proj + "/.board/log/events.ndjson")
const notes = log(proj).filter((e) => e.type === "sandbox_disabled").length
const rows = listed.json()
const checks = {
  firstRow: first.status === "completed" && first.json()?.id === "S-1",
  refused: refused.status === "error" && refused.text.includes("board_locked"),
  listed: listed.status === "completed" && Array.isArray(rows) && rows.some((r) => r.id === "S-1"),
  writerStillActive: stillWritable.status === "completed",
  takeover: takeover.status === "completed",
  journalIntact: chain.ok && chain.tornBytes === 0,
  noSandboxDisabled: notes === 0,
}
const failed = Object.keys(checks).filter((key) => !checks[key])
result(name, failed.length ? "FAIL" : "PASS", failed.length ? failed.join(", ") : "B read S-1 and was refused a write, A kept writing, and C took over after SIGKILL with an intact journal", { checks, first, refused, listed, stillWritable, takeover, chain, notes })
b.stop(); c.stop(); process.exit(failed.length ? 1 : 0)
