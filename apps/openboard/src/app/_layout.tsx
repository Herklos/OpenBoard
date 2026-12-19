import { useEffect } from "react"
import { Slot, useRouter } from "expo-router"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { consumeRedirect } from "../auth/hash-boot"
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
