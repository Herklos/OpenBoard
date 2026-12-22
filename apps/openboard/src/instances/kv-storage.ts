import type { MinimalStorage } from "./registry"

export const platformStorage: MinimalStorage | null =
  typeof window !== "undefined" && window.localStorage ? window.localStorage : null
