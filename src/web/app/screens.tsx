import { domains, domainName, routeKey, routeName } from "./data.ts"
import { ActivityScreen } from "./activity.tsx"
import { BoardScreen } from "./board.tsx"
import { RecordList } from "./lists.tsx"
import { StatsScreen } from "./stats.tsx"
import { ContextScreen } from "./context.tsx"
import { Card } from "./ui/card.tsx"

export function ScreenView() {
  const key = routeKey.value
  if (key === "activity") return <ActivityScreen />
  if (key === "stats") return <StatsScreen />
  if (key.startsWith("domain:")) {
    const domain = domains.value.find((item) => item.name === domainName.value)
    const screen = domain?.screens.find((item) => key === `domain:${domain.name}:${item.id}`)
    const title = screen?.title ?? routeName.value
    if (screen?.builtin === "context" || screen?.id === "context") return <ContextScreen />
    if (screen?.id === "board" || screen?.builtin === "board") return <BoardScreen title={title} />
    if (screen?.id === "reviews") return <RecordList title={title} kinds={["task", "spec_row"]} statuses={screen.statuses} reviews />
    if (screen?.id === "tasks") return <RecordList title={title} kinds={["task"]} statuses={screen.statuses} />
    if (screen?.id === "specs") return <RecordList title={title} kinds={["spec_row", "spec"]} statuses={screen.statuses} />
  }
  return <Card><h1 data-screen-name>{routeName.value}</h1></Card>
}
