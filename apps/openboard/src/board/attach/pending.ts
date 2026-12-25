export type PendingDetach = { sha: string; timer: ReturnType<typeof setTimeout> }

export function clearPendingDetaches(pending: Map<string, PendingDetach>): void {
  for (const row of pending.values()) clearTimeout(row.timer)
  pending.clear()
}

export function flushPendingDetaches(
  pending: Map<string, PendingDetach>,
  run: (sha: string) => void,
): string[] {
  const shas = [...pending.keys()]
  for (const row of pending.values()) clearTimeout(row.timer)
  pending.clear()
  for (const sha of shas) run(sha)
  return shas
}

export function scheduleDetach(
  pending: Map<string, PendingDetach>,
  sha: string,
  delay: number,
  run: (sha: string) => void,
): Map<string, PendingDetach> {
  const prev = pending.get(sha)
  if (prev) clearTimeout(prev.timer)
  const next = new Map(pending)
  const timer = setTimeout(() => {
    next.delete(sha)
    pending.delete(sha)
    run(sha)
  }, delay)
  next.set(sha, { sha, timer })
  pending.set(sha, { sha, timer })
  return next
}

export function cancelDetach(pending: Map<string, PendingDetach>, sha: string): Map<string, PendingDetach> {
  const row = pending.get(sha)
  if (!row) return pending
  clearTimeout(row.timer)
  const next = new Map(pending)
  next.delete(sha)
  pending.delete(sha)
  return next
}
