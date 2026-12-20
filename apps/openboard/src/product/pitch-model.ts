export type PitchDraft = {
  version: number
  saved: string
  draft: string
  dirty: boolean
  error: string | null
}

export function reconcilePitchLive(state: PitchDraft, remote: { version?: number; pitch?: string | null }): PitchDraft {
  const next = remote.version ?? 0
  const pitch = remote.pitch ?? ""
  if (next < state.version) return state
  if (state.dirty) {
    if (next > state.version) return { ...state, error: "Context changed since you loaded it." }
    return state
  }
  return { version: next, saved: pitch, draft: pitch, dirty: false, error: null }
}

export type PitchSavePoll = {
  base: number
  nextPitch: string
  context: { version?: number; pitch?: string | null }
  inboxWaiting: boolean
  rejected?: { message?: string } | null
}

export type PitchSaveOutcome =
  | { kind: "success"; version: number; pitch: string }
  | { kind: "wait" }
  | { kind: "rejected"; message: string; version: number; pitch: string }
  | { kind: "stale"; version: number; pitch: string }
  | { kind: "pending"; version: number; pitch: string }

export function reconcilePitchSave(poll: PitchSavePoll): PitchSaveOutcome {
  const version = poll.context.version ?? 0
  const pitch = poll.context.pitch ?? ""
  if (pitch === poll.nextPitch && version > poll.base) {
    return { kind: "success", version, pitch }
  }
  if (poll.rejected) {
    return {
      kind: "rejected",
      message: poll.rejected.message || "Could not save",
      version,
      pitch,
    }
  }
  if (poll.inboxWaiting) return { kind: "wait" }
  if (version > poll.base && pitch !== poll.nextPitch) {
    return { kind: "stale", version, pitch }
  }
  return { kind: "pending", version, pitch }
}

export function contextNoteMode(writeMode: boolean): "edit" | "read" {
  return writeMode ? "edit" : "read"
}

export function applyPitchSaveOutcome(state: PitchDraft, outcome: PitchSaveOutcome): PitchDraft {
  if (outcome.kind === "success") {
    return { version: outcome.version, saved: outcome.pitch, draft: outcome.pitch, dirty: false, error: null }
  }
  if (outcome.kind === "wait") return state
  if (outcome.kind === "rejected") {
    return { ...state, version: outcome.version, error: outcome.message }
  }
  if (outcome.kind === "stale") {
    return {
      version: outcome.version,
      saved: outcome.pitch,
      draft: outcome.pitch,
      dirty: false,
      error: "Context changed since you loaded it.",
    }
  }
  return {
    ...state,
    version: outcome.version,
    error: "Save is still waiting on the server",
  }
}
