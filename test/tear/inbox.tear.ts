import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt"
import { deposit, drainInbox, pendingHash } from "../../src/inbox.ts"
import { stepLabel } from "../../src/store.ts"
import { A, B } from "../helpers.ts"
import { clockBoard } from "./clock.ts"

type Act = { op: "file" | "approve" | "stale" | "drain" | "crash" }
type Snap = { filed: number; appliedMax: number; decided: number }

const inbox = host<ReturnType<typeof clockBoard>, Act, {}, Snap>({
  open: () => {
    const w = clockBoard()
    const { id } = w.board.file({ kind: "spec_row", title: "to approve" }, "planner")
    w.board.claim("planner", { ...A, session: "s-plan", agent: "planner" })
    w.board.submit("s-plan", id, { summary: "draft" })
    w.board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" })
    w.board.verify("s-rev", id, { verdict: "accept" })
    return w
  },
  act: async (w, a) => {
    const dir = `${w.dir}/b`
    w.tick(1)
    const at = new Date(w.now())
    if (a.op === "file") deposit(dir, "file", { kind: "spec_row", title: "filed" }, undefined, at)
    else if (a.op === "approve" || a.op === "stale") {
      const r = w.board.get("S-1")
      const seen = { phase: r.run.phase, step: stepLabel(r.flow[r.run.pos]) ?? "", pendingHash: a.op === "stale" ? "0".repeat(64) : pendingHash(r) }
      deposit(dir, "approve", { id: "S-1" }, seen, at)
    } else {
      let crashed = a.op !== "crash"
      await drainInbox(w.board, dir, { afterEffect: () => { if (!crashed) { crashed = true; throw new Error("crash") } } })
    }
    return {}
  },
  observe: (w) => {
    const items = new Map<string, number>()
    for (const e of w.board.events) if (e.type === "inbox_applied") items.set(String(e.data.item), (items.get(String(e.data.item)) ?? 0) + 1)
    return {
      filed: w.board.records().filter((r) => r.id !== "S-1").length,
      appliedMax: Math.max(0, ...items.values()),
      decided: w.board.events.filter((e) => e.type === "decided" && e.data.id === "S-1").length,
    }
  },
  close: (w) => w.dispose(),
})

export default test<Act, { files: number; approvals: number }, { inbox: typeof inbox }>({
  id: "inbox-exactly-once",
  maxSteps: 12,
  concurrency: 2,
  hosts: { inbox },
  state: () => ({ files: 0, approvals: 0 }),
  choices: (): Choice<Act>[] => (["file", "approve", "stale", "crash"] as const).map((op) => choice<Act>({ op })).concat(choice<Act>({ op: "drain" }, 3)),
  act: (w, a) => {
    if (a.op === "file") w.state.files += 1
    if (a.op === "approve") w.state.approvals += 1
    w.hosts.inbox.send(a)
  },
  check: (w) => {
    const s = w.snapshots.inbox
    assert(s.appliedMax <= 1, "item-applied-once", `an item was applied ${s.appliedMax} times`)
    assert(s.filed <= w.state.files, "filed-at-most-deposited", `${s.filed} records for ${w.state.files} deposits`)
    assert(s.decided <= Math.min(1, w.state.approvals), "decided-only-from-fresh-approval", `${s.decided} decisions for ${w.state.approvals} fresh approvals`)
  },
})
