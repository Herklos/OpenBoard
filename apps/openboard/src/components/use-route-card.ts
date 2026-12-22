import { useEffect, useRef, useState } from "react"
import { useLocalSearchParams, useRouter } from "expo-router"
import { useInstances } from "../instances/context"

const one = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] ?? "" : value ?? ""

export function useRouteCard(pathname: string, extraParams: Record<string, string> = {}) {
  const router = useRouter()
  const { generation } = useInstances()
  const routeCard = one(useLocalSearchParams().card) || null
  const [cardId, setCardId] = useState<string | null>(routeCard)
  const prevGenRef = useRef(generation)
  useEffect(() => { setCardId(routeCard) }, [routeCard])
  useEffect(() => {
    if (prevGenRef.current === generation) return
    prevGenRef.current = generation
    setCardId(null)
    if (typeof window !== "undefined" && typeof location !== "undefined") {
      const sp = new URLSearchParams(location.search)
      if (sp.has("card")) {
        sp.delete("card")
        const query = sp.toString()
        router.replace((query ? `${pathname}?${query}` : pathname) as never)
      }
    } else if (routeCard) {
      router.setParams({ card: "" })
    }
  }, [generation, pathname, routeCard, router])
  const openCard = (id: string | null) => {
    setCardId(id)
    if (typeof window !== "undefined" && typeof location !== "undefined") {
      const sp = new URLSearchParams(location.search)
      for (const [k, v] of Object.entries(extraParams)) if (!sp.has(k)) sp.set(k, v)
      if (id) sp.set("card", id)
      else sp.delete("card")
      const query = sp.toString()
      const next = query ? `${pathname}?${query}` : pathname
      if (id) router.push(next as never)
      else router.replace(next as never)
      if (query) {
        const restore = () => {
          if (location.pathname === pathname && location.search !== `?${query}`) {
            try { history.replaceState(history.state, "", `${next}${location.hash}`) } catch { /* restricted */ }
          }
        }
        queueMicrotask(restore)
        window.setTimeout(restore, 0)
      }
      return
    }
    if (!id) {
      router.setParams({ card: "" })
      return
    }
    router.push({ pathname, params: { ...extraParams, card: id } })
  }
  return { cardId, openCard }
}
