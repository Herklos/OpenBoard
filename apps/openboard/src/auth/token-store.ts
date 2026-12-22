import type { TokenStore } from "./token-store-core"

export const nativeSecureTokens = false

export const tokenStore: TokenStore = {
  get: async () => null,
  set: async () => {},
  remove: async () => {},
  loadAll: async () => ({}),
}
