import type { BoardEvent } from "../events.ts"
import { suggestionRows } from "../context-suggestions.ts"
import { contextDraftNeed } from "./draft.ts"

export function contextNeeds(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[], boardDir: string | undefined, ids: string[] | undefined) {
  const contextDraft = contextDraftNeed(events)
  const withDraft = ids && contextDraft ? [...ids, contextDraft.id] : ids
  return {
    contextSuggestions: suggestionRows(events, boardDir),
    ...(contextDraft ? { contextDraft } : {}),
    ...(withDraft ? { ids: withDraft } : {}),
  }
}
