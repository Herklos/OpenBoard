import { dependencies } from "../guards.ts"
import type { RunnerConfig } from "../config.ts"
import { mergeWaits } from "../status.ts"
import { currentBranch, unmergedDependency, type Unmerged } from "../worktree.ts"
import { claimOrder, type Board, type BoardRecord } from "../store.ts"

export type RunnerNext = { role: string; skill?: string; seq: number; record: BoardRecord }

export type WorktreeNote =
  | { type: "worktree_waiting"; id: string; target: string; branch: string; base: string }
  | { type: "worktree_unblocked"; id: string }

/** Cards the runner would start, oldest first, plus wait notes the runner loop may journal. Suspended and retrying roles are out. Worktree dependency waits and a verifier's own family are out. */
export function runnerNextSessions(board: Board, now: Date, opts: {
  cfg?: RunnerConfig
  families?: Readonly<Record<string, string | undefined>>
  project?: string
  active?: ReadonlyArray<{ role: string; session: string; held?: boolean }>
} = {}): { next: RunnerNext[]; notes: WorktreeNote[] } {
  const cfg = opts.cfg ?? board.config.runner
  const active = opts.active ?? []
  const rows: RunnerNext[] = []
  const notes: WorktreeNote[] = []
  for (const [role, def] of Object.entries(board.config.roles)) {
    if (role === "owner" || def.mode === "interactive" || Object.hasOwn(board.runner.suspended, role)) continue
    const retryAt = board.runner.retryUntil[role]
    if (retryAt && Date.parse(retryAt) > now.getTime()) continue
    const sessions = active.filter((session) => session.role === role)
    const cap = def.class === "executor" && def.isolation !== "worktree" ? Math.min(cfg.max_per_role, 1) : cfg.max_per_role
    if (sessions.length >= cap) continue
    let eligible = claimOrder(board, role, cfg.triggers, { readonly: true })
    if (def.isolation === "worktree") {
      eligible = eligible.filter((record) => {
        if (!opts.project) return !mergeWaits(board).has(record.id)
        const found = cardDependencyWait(board, record, opts.project, cfg)
        if (found.note) notes.push(found.note)
        return !found.wait
      })
    }
    const unheld = sessions.filter((session) => !session.held).length
    if (eligible.length <= unheld) continue
    if (def.independent_of) {
      const family = opts.families?.[role]
      if (family === undefined) continue
      eligible = eligible.filter(({ run }) => run.last && run.last.family !== family)
    }
    if (eligible.length <= unheld) continue
    for (const record of eligible.slice(unheld)) rows.push({ role, skill: def.skill, seq: record.seq, record })
  }
  const seen = new Set<string>()
  const next = rows.filter((row) => {
    if (seen.has(row.record.id)) return false
    seen.add(row.record.id)
    return true
  }).sort((a, b) => a.seq - b.seq || (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0))
  return { next, notes }
}

/** Unmerged dependency work. `note` is set when a wait appears, changes, or clears. Callers journal it. */
export function cardDependencyWait(board: Board, record: BoardRecord, project: string | undefined, cfg: { base_branch?: string }): { wait?: Unmerged; note?: WorktreeNote } {
  const ids = dependencies(record)
  if (!project || !ids.length) return {}
  const existing = board.worktree(record.id)
  const base = cfg.base_branch || existing?.base || currentBranch(project)
  const wait = unmergedDependency(project, base, ids.map((id) => ({ id, tree: board.worktree(id), commit: board.get(id).run.last?.commit })))
  const current = mergeWaits(board).get(record.id)
  if (wait) {
    const note = !current || current.target !== wait.target || current.branch !== wait.branch || current.base !== wait.base
      ? { type: "worktree_waiting" as const, id: record.id, target: wait.target, branch: wait.branch, base: wait.base }
      : undefined
    return note ? { wait, note } : { wait }
  }
  if (current) return { note: { type: "worktree_unblocked", id: record.id } }
  return {}
}
