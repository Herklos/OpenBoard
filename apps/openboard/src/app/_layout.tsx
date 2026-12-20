import { useEffect } from "react"
import { Slot, useRouter } from "expo-router"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { consumeRedirect, scrubLocationHash } from "../auth/hash-boot"
import { AppShell } from "../components/shell"
import { InstanceProvider, useInstances } from "../instances/context"
import { ThemeProvider } from "../theme"

function BootRedirect() {
  const { redirectPath } = useInstances()
  const router = useRouter()
  useEffect(() => {
    if (!redirectPath) return
    const path = consumeRedirect()
    if (!path) return
    router.replace(path)
  }, [redirectPath, router])
  useEffect(() => {
    try { document.title = "OpenBoard" } catch { /* document */ }
    const go = () => {
      const hash = window.location.hash
      window.setTimeout(() => {
        if (window.location.hash !== hash) return
        const path = scrubLocationHash()
        if (path) router.replace(path)
      }, 0)
    }
    window.addEventListener("hashchange", go)
    return () => window.removeEventListener("hashchange", go)
  }, [router])
  return null
}

export default function Layout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <InstanceProvider>
          <AppShell>
            <BootRedirect />
            <Slot />
          </AppShell>
        </InstanceProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  )
}
