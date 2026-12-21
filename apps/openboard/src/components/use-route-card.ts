import { useEffect, useState } from "react"
import { useLocalSearchParams, useRouter } from "expo-router"

const one = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] ?? "" : value ?? ""

export function useRouteCard(pathname: string, extraParams: Record<string, string> = {}) {
  const router = useRouter()
  const routeCard = one(useLocalSearchParams().card) || null
  const [cardId, setCardId] = useState<string | null>(routeCard)
  useEffect(() => { setCardId(routeCard) }, [routeCard])
  const openCard = (id: string | null) => {
    setCardId(id)
    if (!id) {
      router.setParams({ card: "" })
      return
    }
    router.push({ pathname, params: { ...extraParams, card: id } })
  }
  return { cardId, openCard }
}
