import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { clockBoard } from "./clock.ts"

type Act = { op: "claim" | "release" | "submit"; session: string } | { op: "tick" }
type Reply = { id?: string; stolen?: boolean; error?: string }

const lease = host<ReturnType<typeof clockBoard>, Act, Reply, { leases: [string, string][] }>({
  open: () => {
    const w = clockBoard()
    for (let i = 0; i < 2; i++) w.board.file({ kind: "spec_row", title: `row ${i}` }, "planner")
    return w
  },
  act: (w, a) => {
    if (a.op === "tick") { w.tick(41 * 60_000); return {} }
    try {
      if (a.op === "claim") {
        const live = new Set(w.board.records().filter((r) => r.run.phase === "leased" && Date.parse(r.run.lease!.expiresAt) > w.now()).map((r) => r.id))
        const c = w.board.claim("planner", { session: a.session, model: "anthropic/claude-opus-5-5", agent: "planner" })
        return "record" in c ? { id: c.record.id, stolen: live.has(c.record.id) } : {}
      }
      const held = w.board.records().find((r) => r.run.lease?.session === a.session)
      if (held) a.op === "release" ? w.board.release(a.session, held.id) : w.board.submit(a.session, held.id, { summary: "draft" })
      return {}
    } catch (e) { return { error: (e as { code?: string }).code ?? String(e) } }
  },
  observe: (w) => ({ leases: w.board.records().filter((r) => r.run.phase === "leased").map((r) => [r.id, r.run.lease!.session] as [string, string]) }),
  close: (w) => w.dispose(),
})

export default test<Act, {}, { lease: typeof lease }>({
  id: "one-lease-per-card",
  maxSteps: 14,
  hosts: { lease },
  state: () => ({}),
  choices: (): Choice<Act>[] => [
    ...["s1", "s2", "s3"].flatMap((session) => [choice<Act>({ op: "claim", session }, 3), choice<Act>({ op: "release", session }), choice<Act>({ op: "submit", session })]),
    choice<Act>({ op: "tick" }),
  ],
  act: (w, a) => { w.hosts.lease.send(a) },
  reply: (_w, sent, reply) => {
    if (sent.action.op === "claim") assert(!(reply as Reply).stolen, "claim-never-takes-a-live-lease", `claimed ${(reply as Reply).id} while its lease was live`)
  },
  check: (w) => {
    const { leases } = w.snapshots.lease
    expect(new Set(leases.map(([id]) => id)).size, "one-lease-per-card").toEqual(leases.length)
    expect(new Set(leases.map(([, s]) => s)).size, "one-card-per-session").toEqual(leases.length)
  },
})
