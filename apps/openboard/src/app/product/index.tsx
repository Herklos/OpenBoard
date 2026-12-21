import { useEffect } from "react"
import { Platform } from "react-native"
import { Redirect, useLocalSearchParams, useRouter } from "expo-router"
import { useInstances } from "../../instances/context"

export default function ProductIndex() {
  const { redirectPath } = useInstances()
  const { "#": _hash, ...params } = useLocalSearchParams()
  const router = useRouter()
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return
    if (redirectPath && !/^\/product\/?(?:\?|$)/.test(redirectPath)) return
    const search = window.location.search
    router.replace(`/product/signals${search}` as never)
    if (!search) return
    const restore = () => {
      if (window.location.pathname === "/product/signals" && window.location.search !== search) {
        try { window.history.replaceState(window.history.state, "", `/product/signals${search}${window.location.hash}`) } catch { /* restricted */ }
      }
    }
    queueMicrotask(restore)
    window.setTimeout(restore, 0)
  }, [redirectPath, router])
  if (Platform.OS === "web") return null
  return <Redirect href={{ pathname: "/product/signals", params }} />
}
