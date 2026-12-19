import { useEffect, useRef } from "react"
import { Slot, useRouter } from "expo-router"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { AppShell } from "../components/shell"
import { InstanceProvider, useInstances } from "../instances/context"
import { ThemeProvider } from "../theme"

function BootRedirect() {
  const { redirectPath } = useInstances()
  const router = useRouter()
  const once = useRef(false)
  useEffect(() => {
    if (once.current || !redirectPath) return
    once.current = true
    router.replace(redirectPath)
  }, [redirectPath, router])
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
