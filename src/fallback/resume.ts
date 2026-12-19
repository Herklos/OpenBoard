import { dirname } from "node:path"
import { readAgentModels } from "../agent-models.ts"
import { familyOf } from "../config.ts"
import { BoardError, type Board } from "../store.ts"

const MODEL = /^[^/\s]+\/\S+$/

function projectRoot(board: Board): string {
  return dirname(dirname(dirname(board.logPath)))
}

function boardNow(board: Board): number {
  const ms = board.nowMs()
  return Number.isFinite(ms) ? ms : Date.now()
}

function effectiveModel(board: Board, role: string): string | undefined {
  const over = board.runner.overrides?.[role]
  const at = boardNow(board)
  if (over?.model && (!over.until || Date.parse(over.until) > at)) return over.model
  return readAgentModels(projectRoot(board), [role])[role]
}

const CLEAR = {
  via: undefined, item: undefined, by: undefined, proposalId: undefined, click: undefined,
}

export function assertResumeModel(board: Board, role: string, model: unknown): void {
  if (typeof model !== "string" || !MODEL.test(model))
    throw new BoardError("schema_invalid", "model must be provider/model.", "Use provider/model, e.g. openai/gpt-5.")
  const target = board.config.roles[role]?.independent_of
  const targetModel = target ? effectiveModel(board, target) : undefined
  if (target && targetModel && familyOf(model, board.config.families) === familyOf(targetModel, board.config.families)) {
    const family = familyOf(model, board.config.families)
    throw new BoardError("independence", `${role} must use a different family than ${target} (${family}).`)
  }
}

function askedUntil(until: unknown): string | undefined {
  if (until === undefined) return
  if (typeof until !== "string" || (until !== "" && Number.isNaN(Date.parse(until))))
    throw new BoardError("schema_invalid", "until must be an ISO timestamp.", "Pass an ISO timestamp or omit until.")
  return until
}

export function resumeRole(board: Board, role: string, model: unknown, via: string, until?: unknown): void {
  const held = Object.hasOwn(board.runner.suspended, role)
  if (model !== undefined) {
    assertResumeModel(board, role, model)
    const configured = readAgentModels(projectRoot(board), [role])[role]
    const asked = askedUntil(until)
    const now = boardNow(board)
    const suspendedUntil = board.runner.suspended[role]?.until
    if (typeof asked === "string" && asked !== "" && Date.parse(asked) <= now)
      throw new BoardError("schema_invalid", "That deadline is already past.", "Pass a future until, or omit it.")
    if (held && typeof asked === "string" && suspendedUntil && asked !== suspendedUntil)
      throw new BoardError("schema_invalid", "That deadline does not match the current suspension.", "Retry with the current deadline.")
    const liveUntil = board.runner.overrides?.[role]?.until
    const live = !!liveUntil && Date.parse(liveUntil) > now
    if (model !== configured && !held && !(asked && asked !== "") && !live)
      throw new BoardError("schema_invalid", "A temporary switch needs a deadline.", "Pass until, or suspend the role first.")
    const deadline = model === configured
      ? new Date(now).toISOString()
      : held ? suspendedUntil || asked || "" : asked || liveUntil || ""
    board.note("runner_model_override", { role, model, until: deadline, ...CLEAR })
  }
  if (held || model === undefined) board.runnerResume(role, via)
}
