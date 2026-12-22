export type SecureStoreAdapter = {
  getItemAsync: (key: string) => Promise<string | null>
  setItemAsync: (key: string, value: string) => Promise<void>
  deleteItemAsync: (key: string) => Promise<void>
}

export type TokenStore = {
  get: (instanceId: string) => Promise<string | null>
  set: (instanceId: string, token: string) => Promise<void>
  remove: (instanceId: string) => Promise<void>
  loadAll: (instanceIds: string[]) => Promise<Record<string, string>>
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
  return {
    async get(instanceId) {
      try {
        return await adapter.getItemAsync(secureTokenKey(instanceId))
      } catch {
        return null
      }
    },
    async set(instanceId, token) {
      const key = secureTokenKey(instanceId)
      try {
        if (!token) await adapter.deleteItemAsync(key)
        else await adapter.setItemAsync(key, token)
      } catch { /* ignore unavailable keystore */ }
    },
    async remove(instanceId) {
      try {
        await adapter.deleteItemAsync(secureTokenKey(instanceId))
      } catch { /* ignore unavailable keystore */ }
    },
    async loadAll(instanceIds) {
      const entries = await Promise.all(
        instanceIds.map(async (id) => [id, await this.get(id)] as const),
      )
      const tokens: Record<string, string> = {}
      for (const [id, token] of entries) {
        if (token) tokens[id] = token
      }
      return tokens
    },
  }
}
