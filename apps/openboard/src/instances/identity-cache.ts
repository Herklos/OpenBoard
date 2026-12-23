export const IDENTITY_TTL_MS = 60_000

const cache = new Map<string, { key: string; until: number }>()

export function readIdentityCache(id: string, key: string, now = Date.now()): boolean {
  const seen = cache.get(id)
  if (!seen || seen.key !== key || seen.until < now) {
    cache.delete(id)
    return false
  }
  return true
}

export function writeIdentityCache(id: string, key: string, now = Date.now(), ttlMs = IDENTITY_TTL_MS): void {
  cache.set(id, { key, until: now + ttlMs })
}

export function clearIdentityCache(id?: string): void {
  if (id) cache.delete(id)
  else cache.clear()
}

export function invalidateActiveConnection(
  activeId: string,
  targetId: string,
  verifiedKey: string | null,
): { clear: boolean; bump: boolean } {
  if (activeId !== targetId) return { clear: false, bump: false }
  return { clear: true, bump: verifiedKey != null }
}

export const refuseUnverifiedActiveClient = (
  activeId: string,
  targetId: string,
  verifiedConnKey: string | null,
  targetKind?: "local" | "remote",
): boolean => targetKind !== "local" && activeId === targetId && verifiedConnKey == null
