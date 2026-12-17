import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig } from "../../src/config.ts"
import { appendActivity } from "../../src/activity.ts"
import { applySaveView } from "../../src/saved-views.ts"
import { Board } from "../../src/store.ts"
import { COSTS, DEMO_MODELS, FEATURE, SEED_AT } from "./cards.mjs"

export { DEMO_MODELS }
const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const pass = { evidence: { check: "npm test", exit_code: 0 }, summary: "checks passed" }

function cli(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(root, "src/main.ts"), ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] })
    let err = ""
    child.stderr.on("data", (chunk) => { err += chunk })
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`${args.join(" ")} exited ${code}\n${err}`)))
  })
}

function clockFrom(start) {
  let ms = start.getTime()
  return { now: () => new Date(ms), step() { ms += 1000 }, date() { return new Date(ms) } }
}

function who(role, id) {
  return { session: `s-${role}-${id}`, model: DEMO_MODELS[role], agent: role }
}

function spend(board, dir, clock, id, role, cents) {
  const actor = who(role, id)
  board.note("runner_stopped", {
    role, session: actor.session, outcome: "done", record: id, model: actor.model,
    diag: { cost: cents / 100, card: id, model: actor.model, duration_ms: 60_000, tokens: { input: 800, output: 200 } },
  })
  appendActivity(join(dir, ".board"), { session: actor.session, role, type: "claim", card: id, model: actor.model }, clock.date())
  appendActivity(join(dir, ".board"), {
    session: actor.session, role, type: "end", card: id, model: actor.model, outcome: "done", cost: cents / 100,
    tokens: { input: 800, output: 200 }, duration_ms: 60_000,
  }, clock.date())
}

function doneChore(board, dir, clock, title, cents) {
  clock.step()
  const id = board.file({ kind: "task", title, workflow: "chore" }, "planner").id
  const builder = who("builder", id)
  board.claim("builder", builder, id)
  clock.step()
  board.submit(builder.session, id, pass)
  const reviewer = who("reviewer", id)
  board.claim("reviewer", reviewer, id)
  clock.step()
  board.verify(reviewer.session, id, { verdict: "accept" })
  if (cents) spend(board, dir, clock, id, "builder", cents)
  return id
}

function doneFeature(board, dir, clock, title, cites, cents) {
  clock.step()
  const id = board.file({ kind: "task", title, workflow: "coding-task", cites }, "planner").id
  const builder = who("builder", id)
  board.claim("builder", builder, id)
  clock.step()
  board.submit(builder.session, id, pass)
  const reviewer = who("reviewer", id)
  board.claim("reviewer", reviewer, id)
  clock.step()
  board.verify(reviewer.session, id, { verdict: "accept" })
  if (cents) spend(board, dir, clock, id, "builder", cents)
  return id
}

export function fileHero(board, dir, clock) {
  clock.step()
  const id = board.file({ kind: "task", title: "Rate-limit POST /api/action", workflow: "readme-feature" }, "owner").id
  board.tag(id, { add: ["API"] }, "owner")
  return id
}

export function claimHero(board, dir, clock, id) {
  const planner = who("planner", id)
  clock.step()
  board.claim("planner", planner, id)
  board.submit(planner.session, id, { summary: "scope the limit" })
  const builder = who("builder", id)
  clock.step()
  board.claim("builder", builder, id)
  board.note("worktree_created", { id, path: `board/${id}-rate-limit`, branch: `board/${id}-rate-limit`, base: "main", head: "main" })
  board.note("runner_started", { role: "builder", session: builder.session, record: id, model: DEMO_MODELS.builder })
  board.note("runner_tool", { session: builder.session, tool: "read src/web/server.ts" })
  spend(board, dir, clock, id, "builder", 12)
  return builder
}

export function tickHero(board, dir, clock, id) {
  clock.step()
  board.note("runner_tool", { session: who("builder", id).session, tool: "npm test" })
  spend(board, dir, clock, id, "builder", 19)
}

export function reviewHero(board, dir, clock, id) {
  const builder = who("builder", id)
  clock.step()
  board.submit(builder.session, id, pass)
  const reviewer = who("reviewer", id)
  board.claim("reviewer", reviewer, id)
  board.note("runner_started", { role: "reviewer", session: reviewer.session, record: id, model: DEMO_MODELS.reviewer })
  return reviewer
}

export function needsHero(board, dir, clock, id) {
  const reviewer = who("reviewer", id)
  clock.step()
  board.verify(reviewer.session, id, { verdict: "accept" })
  spend(board, dir, clock, id, "reviewer", 7)
}

export function approveHero(board, dir, clock, id) {
  clock.step()
  board.decide(id, "approve")
  spend(board, dir, clock, id, "builder", 4)
}

function tail(board, spec) {
  board.file({ kind: "task", title: "Export the board as Markdown", workflow: "chore" }, "planner")
  const keyboard = board.file({ kind: "task", title: "Keyboard: j and k move between cards", workflow: "coding-task", cites: [spec] }, "planner")
  board.tag(keyboard.id, { add: ["UI"] }, "owner")
}

async function layout(dir) {
  await cli(dir, ["init", "."])
  await cli(dir, ["domain", "install", "engineering"])
  const boardDir = join(dir, ".board")
  const configPath = join(boardDir, "config.yaml")
  writeFileSync(configPath, readFileSync(configPath, "utf8").replace("enabled: true", "enabled: false"))
  mkdirSync(join(boardDir, "workflows"), { recursive: true })
  writeFileSync(join(boardDir, "workflows/readme-feature.yaml"), FEATURE)
  for (const [role, model] of Object.entries(DEMO_MODELS)) {
    const path = join(dir, ".opencode/agents", `${role}.md`)
    writeFileSync(path, readFileSync(path, "utf8").replace(/^model:.*$/m, `model: ${model}`))
  }
  applySaveView(boardDir, { name: "Release 0.12.1", query: "done=7d" })
}

function fill(dir, clock, stage) {
  const boardDir = join(dir, ".board")
  let ms = clock.now().getTime() - 30 * 864e5
  const moving = { now: () => new Date(ms), step() { ms += 1000 }, date() { return new Date(ms) } }
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir), moving.now)
  for (let n = 1; n <= 15; n++) doneChore(board, dir, moving, `Earlier chore ${n}`, 0)
  ms = clock.now().getTime()
  clock = moving
  for (let n = 1; n <= 4; n++) {
    clock.step()
    const id = board.file({ kind: "decision", title: `Earlier decision ${n}`, workflow: "decision-record" }, "planner").id
    board.cancel(id, "not on this board")
  }
  clock.step()
  const spec = board.file({ kind: "spec_row", title: "Show the board in the README" }, "planner")
  const plan = who("planner", spec.id)
  board.claim("planner", plan, spec.id)
  clock.step()
  board.submit(plan.session, spec.id, { summary: "draft" })
  const critic = who("reviewer", spec.id)
  board.claim("reviewer", critic, spec.id)
  clock.step()
  board.verify(critic.session, spec.id, { verdict: "accept" })
  board.decide(spec.id, "approve")
  doneChore(board, dir, clock, "Compact numbers: 3 significant digits", COSTS["T-16"])
  doneFeature(board, dir, clock, "Saved views in .board/views.yaml", [spec.id], COSTS["T-17"])
  doneChore(board, dir, clock, "Fold identical runner events", COSTS["T-18"])
  clock.step()
  const spike = board.file({ kind: "task", title: "Compare SQLite FTS and a JSON index", workflow: "spike" }, "planner")
  const ask = who("planner", spike.id)
  board.claim("planner", ask, spike.id)
  clock.step()
  board.requestApproval(ask.session, spike.id, undefined, {
    summary: "Which search backend should we build on?",
    options: [
      { id: "fts", label: "SQLite FTS5", recommended: true },
      { id: "json", label: "JSON index in .board/" },
      { id: "none", label: "No search for now" },
    ],
  })
  spend(board, dir, clock, spike.id, "planner", COSTS["T-19"])
  doneChore(board, dir, clock, "Keep the token out of the query string", COSTS["T-20"])
  clock.step()
  const bug = board.file({ kind: "task", title: "Retry handoffs when the board opens", workflow: "bug-fix" }, "planner")
  const fixer = who("builder", bug.id)
  board.claim("builder", fixer, bug.id)
  clock.step()
  board.submit(fixer.session, bug.id, pass)
  board.claim("reviewer", who("reviewer", bug.id), bug.id)
  spend(board, dir, clock, bug.id, "builder", COSTS["T-21"])
  doneChore(board, dir, clock, "Show empty hours on the activity chart", COSTS["T-22"])
  doneChore(board, dir, clock, "Dismiss a context suggestion", COSTS["T-23"])
  let hero
  if (stage !== "rest") {
    hero = fileHero(board, dir, clock)
    const builder = claimHero(board, dir, clock, hero)
    tickHero(board, dir, clock, hero)
    reviewHero(board, dir, clock, hero)
    needsHero(board, dir, clock, hero)
    void builder
    tail(board, spec.id)
    clock.step()
    const decision = board.file({ kind: "decision", title: "Keep NDJSON as the journal format", workflow: "decision-record" }, "planner")
    const author = who("planner", decision.id)
    board.claim("planner", author, decision.id)
    clock.step()
    board.submit(author.session, decision.id, { summary: "keep the journal" })
    const checker = who("reviewer", decision.id)
    board.claim("reviewer", checker, decision.id)
    clock.step()
    board.verify(checker.session, decision.id, { verdict: "accept" })
  }
  board.close()
  return { at: moving.date().toISOString() }
}

export async function seedDemo(dir, opts = {}) {
  const start = new Date(opts.at ?? SEED_AT)
  await layout(dir)
  const clock = clockFrom(start)
  const filled = fill(dir, clock, opts.stage ?? "full")
  const journal = readFileSync(join(dir, ".board/log/events.ndjson"))
  return { hash: createHash("sha256").update(journal).digest("hex"), at: filled.at, dir }
}

export function reopen(dir, now) {
  const boardDir = join(dir, ".board")
  return Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir), now)
}
