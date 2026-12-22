import type { MinimalStorage } from "./registry"

export const platformStorage: MinimalStorage | null =
  typeof window !== "undefined" && window.localStorage ? window.localStorage : null

export const tokenStorage: MinimalStorage | null =
  typeof window !== "undefined" && window.sessionStorage ? window.sessionStorage : null
