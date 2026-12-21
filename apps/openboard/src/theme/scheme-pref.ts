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

export function writeStoredScheme(preference: SchemePreference): boolean {
  try {
    if (typeof window === "undefined") return false
    window.localStorage.setItem(SCHEME_STORAGE_KEY, preference)
    return true
  } catch {
    return false
  }
}
