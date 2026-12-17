import type { BoardEvent } from "../events.ts"
import { suggestionRows } from "../context-suggestions.ts"
import { suggestionSummary } from "../suggestions/store.ts"
import { contextDraftNeed } from "./draft.ts"

export function contextNeeds(events: readonly Pick<BoardEvent, "type" | "data" | "ts">[], boardDir: string | undefined, ids: string[] | undefined) {
  const contextDraft = contextDraftNeed(events)
  const suggestions = suggestionSummary(events)
  const withIds = ids ? [...ids] : undefined
  if (withIds && contextDraft) withIds.push(contextDraft.id)
  if (withIds && suggestions.count > 0) withIds.push("suggestions")
  return {
    contextSuggestions: suggestionRows(events, boardDir),
    suggestions,
    ...(contextDraft ? { contextDraft } : {}),
    ...(withIds ? { ids: withIds } : {}),
  }
}
