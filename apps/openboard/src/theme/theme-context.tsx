import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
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

function webSystemScheme(): Scheme | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  } catch {
    return null
  }
}

function domScheme(): Scheme | null {
  if (typeof document === "undefined") return null
  const value = parseSchemePreference(document.documentElement.dataset.theme)
  return value === "light" || value === "dark" ? value : null
}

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
  // Keep the first client render on the SSR default so RNW text styles hydrate cleanly.
  // Storage / data-theme are applied in layout before paint.
  const [hydrated, setHydrated] = useState(Platform.OS !== "web")
  const [stored, setStored] = useState<SchemePreference>(initialPreference)
  const [webSystem, setWebSystem] = useState<Scheme | null>(null)
  const painting = useRef(false)
  useLayoutEffect(() => {
    if (preference || Platform.OS !== "web" || typeof document === "undefined") {
      setHydrated(true)
      if (!preference && Platform.OS !== "web") {
        const next = readStoredScheme()
        if (next) setStored(next)
      }
      return
    }
    const pull = (fromDom = false) => {
      const dom = domScheme()
      const saved = readStoredScheme()
      // External data-theme writes (browser tests) win immediately; ignore our own paints.
      if (fromDom) {
        if (painting.current) return
        if (!dom) return
        if (dom === saved) {
          setStored((prev) => (prev === dom ? prev : dom))
          return
        }
        writeStoredScheme(dom)
        flushSync(() => setStored(dom))
        return
      }
      const next = saved ?? initialPreference
      setStored((prev) => (prev === next ? prev : next))
    }
    // Prefer an explicit data-theme the page already has (tests set it before React).
    const boot = domScheme() ?? readStoredScheme()
    if (boot && boot !== stored) {
      if (domScheme()) writeStoredScheme(boot)
      flushSync(() => setStored(boot))
    }
    setHydrated(true)
    setWebSystem(webSystemScheme())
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
  }, [preference, initialPreference])
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const apply = () => setWebSystem(media.matches ? "dark" : "light")
    apply()
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", apply)
      return () => media.removeEventListener("change", apply)
    }
    media.addListener(apply)
    return () => media.removeListener(apply)
  }, [])
  const setPreference = useCallback((next: SchemePreference) => {
    setStored(next)
    writeStoredScheme(next)
  }, [])
  const active = preference ?? stored
  const liveSystem = hydrated
    ? (Platform.OS === "web" ? webSystem ?? webSystemScheme() : null)
      ?? ((system === "light" || system === "dark") ? system : null)
    : null
  const scheme = resolveScheme(active, liveSystem)
  const theme = getTheme(scheme)
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return
    const root = document.documentElement
    painting.current = true
    root.dataset.theme = scheme
    root.style.colorScheme = scheme
    root.style.backgroundColor = theme.colors.bg
    document.body.style.backgroundColor = theme.colors.bg
    document.body.style.color = theme.colors.ink
    painting.current = false
  }, [scheme, theme])
  useEffect(() => {
    // CSP style-src is hash-only; style-src-attr allows focus outlines via the style attribute.
    if (Platform.OS !== "web" || typeof document === "undefined") return
    const sel = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1']), [role='button']"
    const accent = theme.colors.accent
    const paint = (node: EventTarget | null, on: boolean) => {
      if (!(node instanceof HTMLElement) || !node.matches(sel)) return
      if (on) {
        node.style.outline = `2px solid ${accent}`
        node.style.outlineOffset = "2px"
      } else {
        node.style.outline = ""
        node.style.outlineOffset = ""
      }
    }
    const onIn = (event: FocusEvent) => paint(event.target, true)
    const onOut = (event: FocusEvent) => paint(event.target, false)
    document.addEventListener("focusin", onIn)
    document.addEventListener("focusout", onOut)
    paint(document.activeElement, true)
    return () => {
      document.removeEventListener("focusin", onIn)
      document.removeEventListener("focusout", onOut)
    }
  }, [theme.colors.accent])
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
