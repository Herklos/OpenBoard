import assert from "node:assert/strict"
import { test } from "node:test"
import { makeCause } from "../../src/cause.ts"
import { CLASS_LIMITS, type RunnerConfig } from "../../src/config.ts"
import { Runner } from "../../src/runner.ts"
import { cardFailureSignature, consecutiveCardFailures, isCardScopedFailure } from "../../src/runner/card-guard.ts"
import { readyTask, tmpBoard } from "../helpers.ts"

const limits: RunnerConfig = {
  enabled: true, max_concurrent: 2, max_per_role: 1, max_sessions_per_day: 20, breaker: { max_failures_per_day: 10 }, max_steps_per_session: 30, idle_stop_seconds: 120,
  global_steps: true, global_idle: true, class_limits: CLASS_LIMITS, triggers: [], require_configured_model: true,
}

function rig() {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const waits = new Map<string, (value?: unknown) => void>()
  let n = 0
  const created: string[] = []
  const client = {
    async create() { const id = `ses-${++n}`; created.push(id); return id },
    async prompt() {},
    wait: (session: string) => new Promise((resolve) => waits.set(session, resolve)),
    async interrupt(session: string) { waits.get(session)?.() },
  }
  const runner = new Runner({
    board: t.board, boardDir: t.dir, now: () => now, client, sandbox: "on", env: { OPENBOARD_RUNNER: "1" },
    familyOfAgent: async () => "openai", config: () => limits,
  })
  return {
    t, runner, created,
    setNow(d: Date) { now = d },
    clock: () => now,
    end: (session: string, value?: unknown) => waits.get(session)?.(value),
  }
}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)) }

async function failClaimed(r: ReturnType<typeof rig>, card: string, deny = { action: "shell", resource: "git push origin main" }) {
  await r.runner.trigger()
  const sid = r.created.at(-1)!
  r.t.board.claim("builder", { session: sid, model: "openai/gpt-6.2-sol", agent: "builder" }, card)
  r.runner.toolCalled(sid, "board_claim", true)
  r.runner.noteDenial(sid, deny)
  r.runner.noteDenial(sid, deny)
  r.runner.noteDenial(sid, deny)
  await settle()
  r.setNow(new Date(r.clock().getTime() + 130_000))
}

test("card failure signatures ignore provider stops and count a streak until requeue", () => {
  const denied = makeCause("permission_denied", "git push origin main")
  denied.action = "shell"
  denied.resource = "git push origin main"
  assert.equal(isCardScopedFailure(denied, "permission_denied"), true)
  assert.equal(isCardScopedFailure(makeCause("auth", "login"), "idle"), false)
  assert.equal(isCardScopedFailure(makeCause("quota", "slow"), "idle"), false)
  assert.equal(isCardScopedFailure(makeCause("model_unavailable", "missing"), "idle"), false)
  assert.equal(isCardScopedFailure(makeCause("no_progress", "no"), "start_failed"), false)
  assert.equal(cardFailureSignature(denied, "permission_denied"), "permission_denied:shell:git push origin main")
  const events = [1, 2, 3].map((n) => ({
    type: "runner_stopped",
    data: { record: "T-1", outcome: "failed", reason: "permission_denied", cause: denied, retrying: n === 2 },
  }))
  assert.equal(consecutiveCardFailures(events, "T-1", cardFailureSignature(denied, "permission_denied")), 2)
  events.push({ type: "requeued", data: { id: "T-1" } } as typeof events[number])
  events.push(events[0]!)
  assert.equal(consecutiveCardFailures(events, "T-1", cardFailureSignature(denied, "permission_denied")), 1)
})

test("three identical card failures park the card and leave the role free for other work", async () => {
  const r = rig()
  const first = readyTask(r.t, "loop")
  const second = readyTask(r.t, "other")
  await failClaimed(r, first)
  await failClaimed(r, first)
  const before = r.created.length
  await failClaimed(r, first)
  const held = r.t.board.get(first)
  assert.equal(held.run.phase, "held")
  assert.match(held.run.reason ?? "", /^repeated_failure:/)
  assert.equal(held.run.pending?.gate, false)
  assert.equal(r.t.board.runner.suspended.builder, undefined)
  assert.equal(r.t.board.runner.failures.builder ?? 0, 0)
  assert.ok(r.created.length > before, "another ready card starts")
  assert.equal(r.t.board.runner.suspended.builder, undefined)
  void second
  r.t.board.requeue(first, "try again")
  assert.equal(r.t.board.get(first).run.phase, "queued")
  await failClaimed(r, first)
  await failClaimed(r, first)
  assert.equal(r.t.board.get(first).run.phase, "queued")
  await failClaimed(r, first)
  assert.equal(r.t.board.get(first).run.phase, "held")
  r.t.board.close()
})

test("provider auth and quota failures do not park the card", async () => {
  for (const error of [
    { name: "ProviderAuthError", message: "xAI request failed (400): invalid_grant" },
    { name: "QuotaError", message: "slow down" },
  ]) {
    const r = rig()
    const card = readyTask(r.t, error.name)
    await r.runner.trigger()
    const sid = r.created.at(-1)!
    r.t.board.claim("builder", { session: sid, model: "openai/gpt-6.2-sol", agent: "builder" }, card)
    r.runner.toolCalled(sid, "board_claim", true)
    r.end(sid, { context: [{ type: "idle", outcome: "failed", error }], get: { outcome: "failed" } })
    await settle()
    assert.notEqual(r.t.board.get(card).run.phase, "held", error.name)
    assert.doesNotMatch(r.t.board.get(card).run.reason ?? "", /repeated_failure/)
    r.t.board.close()
  }
})
