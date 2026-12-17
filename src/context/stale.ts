const DAY = 86_400_000

export function contextStale(input: { empty: boolean; draft: boolean; savedAt: string | null; doneAt: string[]; now: Date }): null | { reason: string } {
  if (input.empty || input.draft || !input.savedAt) return null
  const saved = Date.parse(input.savedAt)
  if (!Number.isFinite(saved)) return null
  const age = input.now.getTime() - saved
  if (age < 7 * DAY) return null
  const n = input.doneAt.filter((at) => {
    const time = Date.parse(at)
    return Number.isFinite(time) && time > saved
  }).length
  if (n >= 10) return { reason: `${n} cards done since the last save.` }
  if (age >= 30 * DAY && n >= 1) return { reason: `Saved ${Math.floor(age / DAY)} days ago, and work has moved since.` }
  return null
}
