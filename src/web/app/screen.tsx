import { routeKey, routeName } from "./data.ts"
import { loadScreen } from "./states.tsx"
import { Card } from "./ui/card.tsx"

const NeedsScreen = loadScreen(() => import("./needs.tsx").then((mod) => ({ default: mod.NeedsScreen })))

export function Screen() {
  if (routeKey.value === "needs") return <NeedsScreen />
  return <Card><h1 data-screen-name>{routeName.value}</h1></Card>
}
