export type SecureStoreAdapter = {
  getItemAsync: (key: string) => Promise<string | null>
  setItemAsync: (key: string, value: string) => Promise<void>
  deleteItemAsync: (key: string) => Promise<void>
}

export type TokenLoadResult = {
  tokens: Record<string, string>
  failedIds: string[]
}

export type TokenStore = {
  get: (instanceId: string) => Promise<string | null>
  set: (instanceId: string, token: string) => Promise<void>
  remove: (instanceId: string) => Promise<void>
  loadAll: (instanceIds: string[]) => Promise<Record<string, string>>
  loadAllDetailed?: (instanceIds: string[]) => Promise<TokenLoadResult>
}

const KEY_PREFIX = "ob_tok_"

export function secureTokenKey(instanceId: string): string {
  const encoded = [...instanceId].map((ch) => {
    if (/^[A-Za-z0-9.-]$/.test(ch)) return ch
    return `_${ch.codePointAt(0)!.toString(16)}_`
  }).join("")
  return `${KEY_PREFIX}${encoded}`
}

export function createSecureTokenStore(adapter: SecureStoreAdapter): TokenStore {
  const loadAllDetailed = async (instanceIds: string[]): Promise<TokenLoadResult> => {
    const tokens: Record<string, string> = {}
    const failedIds: string[] = []
    await Promise.all(
      instanceIds.map(async (id) => {
        try {
          const token = await adapter.getItemAsync(secureTokenKey(id))
          if (token) tokens[id] = token
        } catch {
          failedIds.push(id)
        }
      }),
    )
    return { tokens, failedIds }
  }
  return {
    async get(instanceId) {
      return adapter.getItemAsync(secureTokenKey(instanceId))
    },
    async set(instanceId, token) {
      const key = secureTokenKey(instanceId)
      if (!token) await adapter.deleteItemAsync(key)
      else await adapter.setItemAsync(key, token)
    },
    async remove(instanceId) {
      await adapter.deleteItemAsync(secureTokenKey(instanceId))
    },
    async loadAll(instanceIds) {
      const { tokens } = await loadAllDetailed(instanceIds)
      return tokens
    },
    loadAllDetailed,
  }
}

export async function hydrateAndMigrateNativeTokens(
  loaded: { items: { id: string; kind: string }[]; tokens: Record<string, string> },
  store: TokenStore,
  scrubLegacyKv: () => void,
): Promise<{ tokens: Record<string, string>; migrated: boolean; failedIds: string[] }> {
  const remoteIds = loaded.items.filter((item) => item.kind === "remote").map((item) => item.id)
  const { tokens: existing, failedIds } = remoteIds.length > 0
    ? store.loadAllDetailed
      ? await store.loadAllDetailed(remoteIds)
      : { tokens: await store.loadAll(remoteIds), failedIds: [] }
    : { tokens: {}, failedIds: [] }
  const legacyEntries = Object.entries(loaded.tokens).filter(([, token]) => Boolean(token))
  if (legacyEntries.length === 0) {
    return { tokens: existing, migrated: failedIds.length === 0, failedIds }
  }
  const merged: Record<string, string> = { ...existing }
  let allMigrated = failedIds.length === 0
  for (const [id, token] of legacyEntries) {
    if (existing[id]) continue
    if (failedIds.includes(id)) {
      allMigrated = false
      continue
    }
    try {
      await store.set(id, token)
      merged[id] = token
    } catch {
      allMigrated = false
      failedIds.push(id)
    }
  }
  if (allMigrated) scrubLegacyKv()
  return { tokens: merged, migrated: allMigrated, failedIds }
}
