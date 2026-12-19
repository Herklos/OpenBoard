import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt"
import { foldQuestions } from "../../src/routing/questions.ts"
import { plannerAnswerQuestion } from "../../src/routing/answer.ts"
import { readyTask } from "../helpers.ts"
import { clockBoard } from "./clock.ts"

type Act = { op: "product" } | { op: "technical" } | { op: "planner" } | { op: "owner" } | { op: "claim" } | { op: "unblock" }
type World = ReturnType<typeof clockBoard> & { id: string; acceptance: unknown; product?: number; technical?: number }
type Snap = { phase: string; acceptanceSame: boolean; questions: { topic?: string; state: string; answeredBy?: string }[] }

const routing = host<World, Act, Record<string, never>, Snap>({
  open: () => {
    const w = clockBoard()
    writeFileSync(join(w.dir, "b", "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n", { flag: "a" })
    const id = readyTask(w, "Routed")
    return { ...w, id, acceptance: structuredClone(w.board.get(id).fields.acceptance) }
  },
  act: async (w, a) => {
    const board = w.board
    const open = foldQuestions(board.events, w.id).filter((item) => item.state === "open")
    if (a.op === "product" || a.op === "technical") {
      if (board.get(w.id).run.phase !== "queued") return {}
      const claimed = board.claim("builder", { session: "s-b", model: "openai/gpt", agent: "builder" }, w.id)
      if (!("record" in claimed)) return {}
      board.block("s-b", w.id, "question", a.op === "product" ? "Ship it?" : "Which parser?", a.op)
      const ref = foldQuestions(board.events, w.id).find((item) => item.state === "open" && item.topic === a.op)?.ref
      board.release("s-b", w.id)
      if (a.op === "product") w.product = ref
      else w.technical = ref
      return {}
    }
    if (a.op === "planner" && w.technical !== undefined) {
      try { plannerAnswerQuestion(board, join(w.dir, "b"), w.id, w.technical, "stdlib", { agent: "planner", session: "s-p", model: "anthropic/claude" }) } catch { /* rules refuse */ }
      return {}
    }
    if (a.op === "unblock") {
      if (board.get(w.id).run.phase === "queued") {
        const claimed = board.claim("builder", { session: "s-b", model: "openai/gpt", agent: "builder" }, w.id)
        if (!("record" in claimed)) return {}
        board.block("s-b", w.id, "question", "Ship it?", "product")
        w.product = foldQuestions(board.events, w.id).find((item) => item.state === "open" && item.topic === "product")?.ref
      }
      if (board.get(w.id).run.phase === "leased") {
        try { board.unblock("s-b", w.id) } catch { /* a product question stays open */ }
        try { board.release("s-b", w.id) } catch { /* another session holds the lease */ }
      }
      return {}
    }
    if (a.op === "owner") {
      const ref = open.find((item) => item.topic === "product")?.ref ?? open[0]?.ref
      if (ref !== undefined) board.answer(w.id, "No.", { ref, answeredBy: "owner" })
      return {}
    }
    try { board.claim("builder", { session: `s-${board.events.length}`, model: "openai/gpt", agent: "builder" }, w.id) } catch { /* question session or lease */ }
    return {}
  },
  observe: (w) => ({
    phase: w.board.get(w.id).run.phase,
    acceptanceSame: JSON.stringify(w.board.get(w.id).fields.acceptance) === JSON.stringify(w.acceptance),
    questions: foldQuestions(w.board.events, w.id).map((item) => ({ topic: item.topic, state: item.state, answeredBy: item.answeredBy })),
  }),
  close: (w) => w.dispose(),
})

export default test<Act, {}, { routing: typeof routing }>({
  id: "routing-invariants",
  maxSteps: 8,
  concurrency: 2,
  hosts: { routing },
  state: () => ({}),
  choices: (): Choice<Act>[] => [
    choice<Act>({ op: "product" }),
    choice<Act>({ op: "technical" }),
    choice<Act>({ op: "planner" }),
    choice<Act>({ op: "owner" }),
    choice<Act>({ op: "claim" }),
    choice<Act>({ op: "unblock" }),
  ],
  act: (w, a) => { w.hosts.routing.send(a) },
  check: (w) => {
    const snap = w.snapshots.routing
    assert(snap.acceptanceSame, "acceptance-frozen", "acceptance changed")
    for (const q of snap.questions) {
      if (q.topic === "product") assert(q.state !== "answered" || q.answeredBy === "owner", "product-owner", "product question closed without the owner")
    }
    const open = snap.questions.some((q) => q.state === "open" || q.state === "escalated")
    if (open) assert(snap.phase !== "leased", "open-question-unclaimed", `phase ${snap.phase}`)
  },
})
