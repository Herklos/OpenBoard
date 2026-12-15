export function needsCounts(
  items: { id?: unknown; ageSeconds?: unknown }[],
  overlay?: { items?: { state?: string; targetId?: string }[] } | null,
  ids?: string[],
): { active: number; queued: number; oldestAgeSeconds?: number } {
  const queuedIds = new Set(
    (overlay?.items ?? [])
      .filter((row) => row.state === "queued" && row.targetId)
      .map((row) => row.targetId!),
  )
  let active = 0
  let oldestAgeSeconds: number | undefined
  for (const item of items) {
    const id = String(item.id ?? "")
    if (queuedIds.has(id)) continue
    active++
    const age = typeof item.ageSeconds === "number" ? item.ageSeconds : undefined
    if (age !== undefined && (oldestAgeSeconds === undefined || age > oldestAgeSeconds)) oldestAgeSeconds = age
  }
  return { active: ids ? ids.filter((id) => !queuedIds.has(id)).length : active, queued: queuedIds.size, ...(oldestAgeSeconds !== undefined ? { oldestAgeSeconds } : {}) }
}
