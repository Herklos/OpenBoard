import { useEffect } from "react"
import { Platform } from "react-native"
import { Slot, useRouter } from "expo-router"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { DROP_FILTERS, bareOverlayHash, consumeBootSearch, consumeRedirect, scrubBootHash, scrubLocationHash } from "../auth/hash-boot"
import { AppShell } from "../components/shell"
import { InstanceProvider, useInstances } from "../instances/context"
import { ThemeProvider } from "../theme"

function BootRedirect() {
  const { redirectPath } = useInstances()
  const router = useRouter()
  const navigate = (path: string, dropFilters: boolean) => {
    try {
      const url = new URL(path, location.origin)
      const drop = dropFilters ? new Set<string>(DROP_FILTERS) : null
      const existing = new Set(url.searchParams.keys())
      const kept = new URLSearchParams(`${location.search.replace(/^\?/, "")}&${consumeBootSearch()}`)
      kept.forEach((value, key) => {
        if (!key || existing.has(key) || drop?.has(key)) return
        url.searchParams.append(key, value)
      })
      const query = url.searchParams.toString()
      const next = query ? `${url.pathname}?${query}` : url.pathname
      router.replace(next)
      if (query) {
        const restore = () => {
          if (location.pathname !== url.pathname || location.search === `?${query}`) return
          const merged = new URLSearchParams(location.search)
          url.searchParams.forEach((value, key) => { if (!merged.has(key)) merged.set(key, value) })
          try { history.replaceState(history.state, "", `${url.pathname}?${merged}${location.hash}`) } catch { /* restricted */ }
        }
        queueMicrotask(restore)
        window.setTimeout(restore, 0)
      }
    } catch { router.replace(path) }
  }
  useEffect(() => {
    if (!redirectPath) return
    const path = consumeRedirect()
    if (!path) return
    navigate(path, false)
  }, [redirectPath, router])
  useEffect(() => {
    try { document.title = "OpenBoard" } catch { /* document */ }
    let timer = 0
    const pending = new Set<number>()
    const here = () => router.replace(`${location.pathname}${location.search}` || "/")
    const go = () => {
      const before = location.hash
      const path = scrubLocationHash()
      if (path) navigate(path, !bareOverlayHash(before))
      else if (before && !location.hash) here()
      for (const delay of [0, 50]) {
        const id = window.setTimeout(() => { pending.delete(id); scrub() }, delay)
        pending.add(id)
      }
    }
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof window.addEventListener !== "function") return
    const closeLight = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.code !== "Escape") return
      if (!document.querySelector("[data-lb-next]")) return
      event.preventDefault()
      event.stopImmediatePropagation()
      window.dispatchEvent(new Event("ob-close-light"))
    }
    window.addEventListener("keydown", closeLight, true)
    const scrub = () => { scrubBootHash() }
    scrub()
    timer = window.setInterval(scrub, 50)
    const stop = window.setTimeout(() => window.clearInterval(timer), 3000)
    window.addEventListener("hashchange", go)
    return () => { window.removeEventListener("keydown", closeLight, true); window.clearInterval(timer); window.clearTimeout(stop); for (const id of pending) window.clearTimeout(id); window.removeEventListener("hashchange", go) }
  }, [router])
  return null
}
export default function Layout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <InstanceProvider>
          <BootRedirect />
          <AppShell>
            <Slot />
          </AppShell>
        </InstanceProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  )
}
