import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import { CLASS_LIMITS, type RunnerConfig } from "../../src/config.ts"
import { Runner } from "../../src/runner.ts"
import { readyTask } from "../helpers.ts"
import { clockBoard } from "./clock.ts"

const limits: RunnerConfig = {
  enabled: true, max_concurrent: 2, max_per_role: 2, max_sessions_per_day: 50, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
  global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
}
type Act = { op: "trigger" } | { op: "force"; role: "planner" | "builder"; id?: string } | { op: "end"; session: string } | { op: "tick" }
type Reply = { ok?: boolean; busy?: boolean }
type Snap = { live: { role: string; session: string }[]; leased: string[] }

const runner = host<{ w: ReturnType<typeof clockBoard>; runner: Runner; waits: Map<string, () => void>}, Act, Reply, Snap>({
  open: () => {
    const w = clockBoard()
    readyTask(w)
    for (let i = 0; i < 2; i++) w.board.file({ kind: "spec_row", title: `row ${i}` }, "planner")
    const waits = new Map<string, () => void>()
    let n = 0
    const client = {
      async create() { return `ses-${++n}` },
      async prompt() {},
      wait: (session: string) => new Promise<void>((resolve) => waits.set(session, resolve)),
      async interrupt(session: string) { waits.get(session)?.() },
    }
    const families = { builder: "openai", planner: "anthropic", reviewer: "anthropic" }
    return {
      w, waits,
      runner: new Runner({
        board: w.board, boardDir: `${w.dir}/b`, now: () => new Date(w.now()), client, sandbox: "on", env: {},
        familyOfAgent: async (agent) => families[agent as keyof typeof families], config: () => limits,
      }),
    }
  },
  act: async ({ w, runner, waits }, a) => {
    if (a.op === "trigger") { await runner.trigger(); return {} }
    if (a.op === "tick") { w.tick(61_000); await runner.sweep(); return {} }
    if (a.op === "end") { waits.get(a.session)?.(); await runner.trigger(); return {} }
    const held = new Set(w.board.records().filter((r) => r.run.phase === "leased").map((r) => r.id))
    const r = await runner.forceStart(a.role, a.id)
    return { ok: r.ok, busy: r.ok && a.id !== undefined && held.has(a.id) }
  },
  observe: ({ w, runner }) => ({
    live: runner.live().map(({ role, session }) => ({ role, session })),
    leased: w.board.records().filter((r) => r.run.phase === "leased").map((r) => r.id),
  }),
  close: ({ w }) => w.dispose(),
})

export default test<Act, {}, { runner: typeof runner }>({
  id: "runner-limits",
  maxSteps: 12,
  concurrency: 2,
  hosts: { runner },
  state: () => ({}),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "trigger" }, 3),
    choice<Act>({ op: "force", role: "planner" }),
    choice<Act>({ op: "force", role: "builder" }),
    choice<Act>({ op: "force", role: "planner", id: "S-1" }),
    choice<Act>({ op: "tick" }),
    ...w.snapshots.runner.live.map(({ session }) => choice<Act>({ op: "end", session })),
  ],
  act: (w, a) => { w.hosts.runner.send(a) },
  reply: (_w, sent, reply) => {
    if (sent.action.op === "force") assert(!(reply as Reply).busy, "no-card-started-twice", `${sent.action.id} was started while already leased`)
  },
  check: (w) => {
    const { live, leased } = w.snapshots.runner
    assert(live.length <= limits.max_concurrent, "max-concurrent", `${live.length} live sessions`)
    assert(live.filter((s) => s.role === "builder").length <= 1, "executor-one-session", "two builder sessions")
    expect(new Set(leased).size, "one-lease-per-card").toEqual(leased.length)
  },
})
