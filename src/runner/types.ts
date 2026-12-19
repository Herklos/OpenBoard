import type { Cause } from "../cause.ts"
import type { RunnerConfig } from "../config.ts"
import type { Board } from "../store.ts"

export type ModelOverride = { providerID: string; id: string }

export type SessionClient = {
  create(agent: string, title: string, directory?: string, model?: ModelOverride): Promise<string>
  prompt(session: string, text: string): Promise<unknown>
  wait(session: string): Promise<unknown>
  interrupt(session: string): Promise<void>
  /** Session state after a stop, when wait has not returned. opencode 2.5 puts the provider error on context. */
  read?(session: string): Promise<unknown>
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
  fingerprint?: (role: string) => Promise<{ config: string; model: string }>
  /** Truncated fingerprint of provider P's stored connection ids, or undefined when the catalog cannot be read. */
  credentialFingerprint?: (provider: string) => Promise<string | undefined>
  providerOf?: (role: string) => Promise<string | undefined>
  /** Why the role's model cannot run, or undefined when it can or nothing is known. */
  modelProblem?: (role: string) => Promise<string | undefined>
  modelOf?: (role: string) => Promise<string | undefined>
  activityText?: boolean | (() => boolean)
  onSessionEnd?: (id: string) => void
  /** Main checkout. Required for isolation: worktree. */
  project?: string
}

export const SUSPEND_MS = [600_000, 1_800_000, 3_600_000, 10_800_000, 21_600_000]

export type RunnerGate = { runner: "on" | "off"; why: string; stop?: "disabled" | "stop_file"; refused?: string }

export function runnerAvailability(cfg: RunnerConfig, env: Record<string, string | undefined>, sandbox: "on" | "off" | "unavailable", stopFile: boolean): RunnerGate {
  if (cfg.error) return { runner: "off", why: `config error: ${cfg.error}`, refused: cfg.error }
  if (stopFile) return { runner: "off", why: "stop file", stop: "stop_file" }
  if (env.OPENBOARD_RUNNER === "0") return { runner: "off", why: "disabled by OPENBOARD_RUNNER=0", stop: "disabled" }
  if (!cfg.enabled) return { runner: "off", why: "disabled in config", stop: "disabled" }
  if (sandbox !== "on") return { runner: "off", why: "sandbox unavailable", refused: sandbox === "off" ? "sandbox not enforced" : "sandbox unavailable" }
  return { runner: "on", why: "on" }
}

export type Fallback = {
  models: (string | undefined)[]
  tried: string[]
  counted: boolean
  card?: string
  preferId?: string
  intend?: string
  skill?: string
  probe?: string
  pending?: { id: string; ref: number; title?: string; question?: string; askedBy?: string; topic?: string }[]
}

export const isProviderFailure = (cause?: Cause): cause is Cause =>
  cause !== undefined && ["auth", "quota", "provider_error", "model_unavailable"].includes(cause.kind)

export function modelOverride(model: string): ModelOverride {
  const slash = model.indexOf("/")
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) }
}

export type ActiveSession = {
  fallback?: Fallback
  override?: ModelOverride
  role: string
  cause?: "question_open"
  questionRefs?: { id: string; ref: number }[]
  lastActivity: number
  startedAt: number
  steps: number
  noneInARow: number
  progress: boolean
  claimedAny?: boolean
  lastClaimed?: string
  stopping?: boolean
  modelChecked?: boolean
  modelMismatch?: boolean
  claimMs?: number
  lastTool?: string
  stepLimit: number
  idleMs?: number
  denials: Map<string, number>
  lastDenial?: { action: string; resource: string }
  provider?: string
  model?: string
  card?: string
  intended?: string
  promptError?: string
  waited?: { value: unknown; at: number }
  lastTextAt?: number
}

export type StartResult = { ok: true; session: string } | { ok: false; code: string; message: string; next: string }
