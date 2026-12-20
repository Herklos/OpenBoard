import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { Platform, useColorScheme } from "react-native"
import { parseSchemePreference, readStoredScheme, writeStoredScheme } from "./scheme-pref"
import { getTheme, resolveScheme, type Scheme, type SchemePreference, type Theme } from "./tokens"

export type ThemeContextValue = {
  theme: Theme
  scheme: Scheme
  preference: SchemePreference
  setPreference: (preference: SchemePreference) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({
  preference,
  initialPreference = "system",
  children,
}: {
  preference?: SchemePreference
  initialPreference?: SchemePreference
  children: ReactNode
}) {
  const system = useColorScheme()
  const [hydrated, setHydrated] = useState(Platform.OS !== "web")
  const [stored, setStored] = useState<SchemePreference>(initialPreference)
  useEffect(() => {
    setHydrated(true)
    if (preference || Platform.OS !== "web") {
      if (!preference) {
        const next = readStoredScheme()
        if (next) setStored(next)
      }
      return
    }
    const pull = (sync = false) => {
      const fromDom = parseSchemePreference(document.documentElement.dataset.theme)
      const next = readStoredScheme() || (fromDom === "light" || fromDom === "dark" ? fromDom : null)
      if (!next) return
      const apply = () => setStored((prev) => (prev === next ? prev : next))
      if (sync && Platform.OS === "web") flushSync(apply)
      else apply()
    }
    pull()
    const onStorage = () => pull()
    const id = window.setInterval(onStorage, 40)
    window.addEventListener("storage", onStorage)
    const obs = new MutationObserver(() => pull(true))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] })
    return () => {
      window.clearInterval(id)
      window.removeEventListener("storage", onStorage)
      obs.disconnect()
    }
  }, [preference])
  const setPreference = useCallback((next: SchemePreference) => {
    setStored(next)
    writeStoredScheme(next)
  }, [])
  const active = preference ?? stored
  const liveSystem = hydrated && (system === "light" || system === "dark") ? system : null
  const scheme = resolveScheme(active, liveSystem)
  const theme = getTheme(scheme)
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return
    const root = document.documentElement
    root.dataset.theme = scheme
    root.style.colorScheme = scheme
    root.style.backgroundColor = theme.colors.bg
    document.body.style.backgroundColor = theme.colors.bg
    document.body.style.color = theme.colors.ink
  }, [scheme, theme])
  const value = useMemo<ThemeContextValue>(
    () => ({ theme, scheme, preference: active, setPreference }),
    [theme, scheme, active, setPreference],
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext)
  if (!value) throw new Error("useTheme must be used within ThemeProvider")
  return value
}
