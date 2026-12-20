import { useLocalSearchParams } from "expo-router"
import { normalizeProductScreen } from "../../product/model"
import { ProductView } from "../../product/ProductView"

export function generateStaticParams() {
  return [{ screen: "signals" }, { screen: "decisions" }, { screen: "context" }]
}

export default function ProductScreen() {
  const params = useLocalSearchParams<{ screen?: string }>()
  const raw = typeof params.screen === "string" ? params.screen : "signals"
  return <ProductView screen={normalizeProductScreen(raw)} />
}
