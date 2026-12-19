import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { assert, choice, host, test, type Choice } from "@anomaly/tear/mbt"
import { foldQuestions } from "../../src/routing/questions.ts"
import { readyTask } from "../helpers.ts"
import { runTool, TOOLS } from "../../src/tools.ts"
import { clockBoard } from "./clock.ts"

type Act = { op: "product" } | { op: "technical" } | { op: "planner" } | { op: "owner" } | { op: "claim" } | { op: "unblock" }
type World = ReturnType<typeof clockBoard> & { id: string; other: string; acceptance: unknown; product?: number; technical?: number; routed?: boolean; toolsRefused: boolean }
type Snap = { phase: string; acceptanceSame: boolean; toolsRefused: boolean; questions: { topic?: string; state: string; answeredBy?: string }[] }

const PLANNER = { session: "s-p", model: "anthropic/claude", agent: "planner" }
const tool = (name: string) => TOOLS.find((item) => item.name === name)!

const routing = host<World, Act, Record<string, never>, Snap>({
  open: () => {
    const w = clockBoard()
    writeFileSync(join(w.dir, "config.yaml"), "routing:\n  questions: planner_first\n  timeout_minutes: 30\n")
    const id = readyTask(w, "Routed", { acceptance: [{ id: "a1", text: "Retries stay bounded" }] })
    const other = w.board.file({ kind: "spec_row", title: "Elsewhere" }, "owner").id
    const world = { ...w, id, other, acceptance: structuredClone(w.board.get(id).fields.acceptance), toolsRefused: true }
    w.board.claim("builder", { session: "s-b", model: "openai/gpt", agent: "builder" }, id)
    w.board.block("s-b", id, "question", "Which parser?", "technical")
    w.board.block("s-b", id, "question", "Ship it?", "product")
    const threads = foldQuestions(w.board.events, id)
    world.technical = threads.find((item) => item.topic === "technical")?.ref
    world.product = threads.find((item) => item.topic === "product")?.ref
    w.board.release("s-b", id)
    w.board.note("runner_started", { role: "planner", session: PLANNER.session, agent: "planner", cause: "question_open" })
    world.routed = true
    const claim = runTool(tool("board_claim"), w.board, PLANNER, { role: "planner", prefer: id })
    const link = runTool(tool("board_link"), w.board, PLANNER, { id, relation: "depends_on", target: other })
    if (claim.ok || link.ok) world.toolsRefused = false
    const answered = runTool(tool("board_answer"), w.board, PLANNER, { id, ref: world.technical, answer: "stdlib" })
    const escalated = runTool(tool("board_escalate"), w.board, PLANNER, { id, ref: world.product, why: "Product call." })
    if (!answered.ok || !escalated.ok) throw new Error(`${answered.text} ${escalated.text}`)
    return world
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
    if (a.op === "planner") {
      if (!w.routed) {
        board.note("runner_started", { role: "planner", session: PLANNER.session, agent: "planner", cause: "question_open" })
        w.routed = true
      }
      const claim = runTool(tool("board_claim"), board, PLANNER, { role: "planner", prefer: w.id })
      const link = runTool(tool("board_link"), board, PLANNER, { id: w.id, relation: "depends_on", target: w.other })
      if (claim.ok || link.ok) w.toolsRefused = false
      if (w.technical !== undefined) {
        const answered = runTool(tool("board_answer"), board, PLANNER, { id: w.id, ref: w.technical, answer: "stdlib" })
        if (!answered.ok && !answered.text.includes("already answered") && !answered.text.includes("escalat")) throw new Error(answered.text)
      }
      if (w.product !== undefined) {
        const escalated = runTool(tool("board_escalate"), board, PLANNER, { id: w.id, ref: w.product, why: "Product call." })
        if (!escalated.ok && !escalated.text.includes("already")) throw new Error(escalated.text)
      }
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
      const pending = foldQuestions(board.events, w.id)
      const ref = pending.find((item) => item.state === "escalated")?.ref
      if (ref !== undefined) board.answer(w.id, "No.", { ref, answeredBy: "owner" })
      return {}
    }
    try { board.claim("builder", { session: `s-${board.events.length}`, model: "openai/gpt", agent: "builder" }, w.id) } catch { /* question session or lease */ }
    return {}
  },
  observe: (w) => ({
    phase: w.board.get(w.id).run.phase,
    acceptanceSame: JSON.stringify(w.board.get(w.id).fields.acceptance) === JSON.stringify(w.acceptance),
    toolsRefused: w.toolsRefused,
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
    assert(snap.toolsRefused, "question-tools", "board_claim or board_link wrote")
    for (const q of snap.questions) {
      if (q.topic === "product") assert(q.state !== "answered" || q.answeredBy === "owner", "product-owner", "product question closed without the owner")
    }
    const open = snap.questions.some((q) => q.state === "open" || q.state === "escalated")
    if (open) assert(snap.phase !== "leased", "open-question-unclaimed", `phase ${snap.phase}`)
  },
})
