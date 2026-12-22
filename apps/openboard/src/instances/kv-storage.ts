import type { MinimalStorage } from "./registry"

function safeStorage(kind: "localStorage" | "sessionStorage"): MinimalStorage | null {
  try {
    if (typeof window === "undefined") return null
    return window[kind] ?? null
  } catch {
    return null
  }
}

export const platformStorage: MinimalStorage | null = safeStorage("localStorage")
export const tokenStorage: MinimalStorage | null = safeStorage("sessionStorage")
export const isNative = false
