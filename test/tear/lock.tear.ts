import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt"
import { spawnSync } from "node:child_process"
import { rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { EventLog } from "../../src/events.ts"
import { Board, BoardError } from "../../src/store.ts"
import { clockBoard } from "./clock.ts"

type Act = { op: "open" | "write" | "close" | "die" | "pid_reuse" }
type Reply = { opened: boolean; wasHeld: boolean }
type App = { w: ReturnType<typeof clockBoard>; held: Board[]; deadPid: number }

const journal = host<App, Act, Reply, { writers: number; intact: boolean }>({
  open: () => {
    const w = clockBoard()
    w.board.close()
    return { w, held: [], deadPid: spawnSync(process.execPath, ["-e", ""]).pid! }
  },
  act: (app, a) => {
    const wasHeld = app.held.length > 0
    if (a.op === "open") {
      try { app.held.push(app.w.reopen()); return { opened: true, wasHeld } }
      catch (e) { if (e instanceof BoardError && e.code === "board_locked") return { opened: false, wasHeld }; throw e }
    }
    if (a.op === "write") app.held[0]?.file({ kind: "spec_row", title: "row" }, "planner")
    else if (a.op === "close") app.held.pop()?.close()
    else {
      const owner = a.op === "die" ? { pid: app.deadPid, start: "1", id: "dead" } : { pid: process.pid, start: "not-the-start", id: "reused" }
      writeFileSync(join(dirname(app.w.logPath), ".lock"), JSON.stringify(owner))
      app.held.length = 0
    }
    return { opened: false, wasHeld }
  },
  observe: (app) => ({ writers: app.held.filter((b) => b.writable).length, intact: EventLog.verify(app.w.logPath).ok }),
  close: (app) => { app.held.forEach((b) => b.close()); rmSync(app.w.dir, { recursive: true, force: true }) },
})

export default test<Act, {}, { journal: typeof journal }>({
  id: "one-journal-writer",
  maxSteps: 14,
  hosts: { journal },
  state: () => ({}),
  choices: (): Choice<Act>[] => [choice<Act>({ op: "open" }, 4), ...(["write", "close", "die", "pid_reuse"] as const).map((op) => choice<Act>({ op }))],
  act: (w, a) => { w.hosts.journal.send(a) },
  reply: (_w, sent, reply) => {
    const { opened, wasHeld } = reply as Reply
    if (sent.action.op === "open") assert(opened === !wasHeld, "live-writer-excludes", wasHeld ? "a second writer opened the journal" : "a free journal refused its writer")
  },
  check: (w) => {
    const { writers, intact } = w.snapshots.journal
    assert(writers <= 1, "one-writer", `${writers} writers`)
    assert(intact, "journal-chain-intact", "the hash chain broke")
  },
})
