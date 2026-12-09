import { existsSync } from "node:fs"
import { join } from "node:path"
import { loadRunnerConfig, type RunnerConfig } from "./config.ts"
import type { Board } from "./store.ts"

export type SessionClient = {
  create(agent: string, title: string): Promise<string>
  prompt(session: string, text: string): Promise<void>
  wait(session: string): Promise<void>
  interrupt(session: string): Promise<void>
}

export type RunnerDeps = {
  board: Board
  boardDir: string
  now: () => Date
  client: SessionClient
  sandbox: "on" | "off" | "unavailable"
  env: Record<string, string | undefined>
  familyOfAgent: (agent: string) => Promise<string | undefined>
  config?: () => RunnerConfig
}

type ActiveSession = {
  role: string
  lastActivity: number
  steps: number
  noneInARow: number
  progress: boolean
  claimedAny?: boolean
  stopping?: boolean
}

export class Runner {
  readonly deps: RunnerDeps
  private active = new Map<string, ActiveSession>()
  private refused = new Set<string>()
  private chain = Promise.resolve()
  private maxSteps = Infinity

  constructor(deps: RunnerDeps) {
    this.deps = deps
  }

  private config(): RunnerConfig {
    return this.deps.config?.() ?? loadRunnerConfig(this.deps.boardDir)
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(work).catch(() => {})
    return this.chain
  }

  trigger(): Promise<void> {
    return this.enqueue(() => this.run(this.config()))
  }

  private refuse(reason: string) {
    if (this.refused.has(reason)) return
    this.deps.board.note("runner_refused", { reason })
    this.refused.add(reason)
  }

  private async allowed(cfg: RunnerConfig): Promise<boolean> {
    const { board, boardDir, env, sandbox } = this.deps
    this.maxSteps = cfg.max_steps_per_session
    if (!board.writable) return false
    if (cfg.error) {
      this.refuse(cfg.error)
      return false
    }
    const reason = existsSync(join(boardDir, "runner.stop")) ? "stop_file"
      : !cfg.enabled || env.OPENBOARD_RUNNER !== "1" ? "disabled" : undefined
    if (reason) {
      for (const [id, session] of this.active) await this.stop(id, session, reason)
      return false
    }
    // Unattended sessions run only under an enforced sandbox: `off` (the unsafe override) is refused too.
    if (sandbox !== "on") {
      this.refuse(sandbox === "off" ? "sandbox not enforced" : "sandbox unavailable")
      return false
    }
    return true
  }

  private async run(cfg: RunnerConfig) {
    if (!await this.allowed(cfg)) return
    const { board, now, familyOfAgent } = this.deps
    const families = new Map<string, string | undefined>()
    while (board.writable && this.active.size < cfg.max_concurrent
      && (board.runner.days[now().toISOString().slice(0, 10)] ?? 0) < cfg.max_sessions_per_day) {
      let next: { role: string; skill?: string; seq: number } | undefined
      for (const [role, def] of Object.entries(board.config.roles)) {
        if (role === "owner" || Object.hasOwn(board.runner.suspended, role)) continue
        const active = [...this.active.values()].filter((session) => session.role === role).length
        if (active >= cfg.max_per_role) continue
        let eligible = board.eligible(role)
        if (eligible.length <= active) continue
        if (def.independent_of) {
          if (!families.has(role)) families.set(role, await familyOfAgent(role).catch(() => undefined))
          const family = families.get(role)
          if (family === undefined) continue
          eligible = eligible.filter(({ run }) => run.last && run.last.family !== family)
        }
        const oldest = eligible[0]
        if (oldest && eligible.length > active && (!next || oldest.seq < next.seq))
          next = { role, skill: def.skill, seq: oldest.seq }
      }
      if (!next || !board.writable) return
      if (!await this.start(next.role, next.skill)) return
    }
  }

  private async start(role: string, skill?: string): Promise<boolean> {
    const { board, client, now } = this.deps
    const startedAt = now().getTime()
    const session: ActiveSession = { role, lastActivity: startedAt, steps: 0, noneInARow: 0, progress: false }
    let id: string | undefined
    try {
      id = await client.create(role, `OpenBoard runner: ${role}`)
      this.active.set(id, session)
      board.note("runner_started", { role, session: id, agent: role })
      const instruction = skill ? ` Follow the ${skill} skill.` : ""
      await client.prompt(id, `OpenBoard runner. You are the ${role} role.${instruction} Call board_claim, work the record it returns, finish it with board_submit or board_verify (or board_request_approval when a person must decide), then call board_claim again. Stop when board_claim returns none twice in a row.`)
      const sessionID = id
      void Promise.resolve().then(() => client.wait(sessionID)).then(
        () => this.ended(sessionID, session),
        () => this.ended(sessionID, session),
      )
      return true
    } catch {
      if (id === undefined) this.finish(null, session, "start_failed")
      else await this.stop(id, session, "start_failed")
      return false
    }
  }

  private ended(id: string, session: ActiveSession) {
    if (this.active.get(id) === session && !session.stopping) {
      void this.enqueue(async () => {
        if (this.active.get(id) === session && !session.stopping) this.finish(id, session, "ended")
      })
    }
  }

  toolCalled(id: string, tool: string, ok: boolean, none?: boolean): void {
    try {
      const session = this.active.get(id)
      if (!session || session.stopping) return
      session.lastActivity = this.deps.now().getTime()
      session.steps++
      if (ok && ["board_submit", "board_verify", "board_request_approval"].includes(tool)) session.progress = true
      if (ok && tool === "board_claim") {
        session.noneInARow = none ? session.noneInARow + 1 : 0
        if (!none) session.claimedAny = true
      }
      const reason = session.noneInARow >= 2 ? "claim_none"
        : session.steps >= this.maxSteps ? "max_steps" : undefined
      if (reason) {
        session.stopping = true
        void this.enqueue(() => this.stop(id, session, reason))
      }
    } catch {}
  }

  sweep(): Promise<void> {
    return this.enqueue(async () => {
      const cfg = this.config()
      if (!await this.allowed(cfg)) return
      const now = this.deps.now().getTime()
      for (const [id, session] of this.active)
        if (!session.stopping && now - session.lastActivity > cfg.idle_stop_seconds * 1000)
          await this.stop(id, session, "idle")
      await this.run(cfg)
    })
  }

  private async stop(id: string, session: ActiveSession, reason: string) {
    if (this.active.get(id) !== session) return
    session.stopping = true
    try { await this.deps.client.interrupt(id) } catch {}
    this.finish(id, session, reason)
  }

  private finish(id: string | null, session: ActiveSession, reason: string) {
    const { board } = this.deps
    const { role, steps, progress, claimedAny } = session
    if (id !== null) {
      this.active.delete(id)
      const held = board.heldBy(id)
      if (held) {
        try { board.release(id, held) } catch {}
      }
    }
    // Nothing to claim from the start is a race with another session, not a failed one.
    const outcome = reason === "disabled" || reason === "stop_file" || (reason === "claim_none" && !claimedAny && !progress) ? "neutral"
      : reason === "start_failed" || !progress ? "failed" : "advanced"
    board.note("runner_stopped", { role, session: id, reason, steps, outcome })
    if (outcome === "failed" && board.runner.failures[role]! >= 3 && !Object.hasOwn(board.runner.suspended, role))
      board.note("runner_suspended", { role, failures: 3, reason: "3 consecutive failures" })
    void this.trigger()
  }
}

export function attachRunner(runner: Runner) {
  const { board } = runner.deps
  const previous = board.onCommit
  board.onCommit = (event) => {
    try { previous?.(event) }
    finally { if (!event.type.startsWith("runner_")) void runner.trigger() }
  }
}
