import { createContext, useContext, useMemo, useState, type ReactNode } from "react"
import { useColorScheme } from "react-native"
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
  const [stored, setPreference] = useState<SchemePreference>(initialPreference)
  const active = preference ?? stored
  const scheme = resolveScheme(active, system === "light" || system === "dark" ? system : null)
  const value = useMemo<ThemeContextValue>(
    () => ({ theme: getTheme(scheme), scheme, preference: active, setPreference }),
    [scheme, active],
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext)
  if (!value) throw new Error("useTheme must be used within ThemeProvider")
  return value
}
