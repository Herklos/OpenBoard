import type { SchemePreference } from "./tokens"

export const SCHEME_STORAGE_KEY = "openboard-scheme"

export function parseSchemePreference(raw: string | null | undefined): SchemePreference | null {
  if (raw === "system" || raw === "light" || raw === "dark") return raw
  return null
}

export function readStoredScheme(): SchemePreference | null {
  try {
    if (typeof window === "undefined") return null
    return parseSchemePreference(window.localStorage.getItem(SCHEME_STORAGE_KEY))
  } catch {
    return null
  }
}

export function writeStoredScheme(preference: SchemePreference): void {
  try {
    if (typeof window === "undefined") return
    window.localStorage.setItem(SCHEME_STORAGE_KEY, preference)
  } catch {
    /* private mode or blocked storage */
  }
}
