import * as SecureStore from "expo-secure-store"
import { createSecureTokenStore, type TokenStore } from "./token-store-core"

export const nativeSecureTokens = true

export const tokenStore: TokenStore = createSecureTokenStore(SecureStore)
