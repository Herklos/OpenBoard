import type { ComponentChildren } from "preact"
import { domains, domainName, go, needs, routeKey, routeName } from "./data.ts"
import { BoardScreen } from "./board.tsx"
import { RecordList } from "./lists.tsx"
import { loadScreen } from "./states.tsx"
import { Card } from "./ui/card.tsx"
import { ViewMenu } from "./views-menu.tsx"
import { Div } from "./log/dom.tsx"

const ActivityScreen = loadScreen(() => import("./activity.tsx").then((mod) => ({ default: mod.ActivityScreen })))
const RoadmapScreen = loadScreen(() => import("./roadmap.tsx").then((mod) => ({ default: mod.RoadmapScreen })))
const StatsScreen = loadScreen(() => import("./stats.tsx").then((mod) => ({ default: mod.StatsScreen })))
const ContextScreen = loadScreen(() => import("./context.tsx").then((mod) => ({ default: mod.ContextScreen })))
const SignalsScreen = loadScreen(() => import("./product.tsx").then((mod) => ({ default: mod.SignalsScreen })))
const DecisionsScreen = loadScreen(() => import("./product.tsx").then((mod) => ({ default: mod.DecisionsScreen })))

function Surface(props: {
  title: string
  sub?: string
  label: string
  tabs: { href: string; label: string; on: boolean }[]
  tools?: ComponentChildren
  children: ComponentChildren
}) {
  const selected = props.tabs.find((tab) => tab.on) ?? props.tabs[0]
  return (
    <section class="surface">
      <header class="page-head">
        <Div>
          <h1 data-screen-name>{props.title}</h1>
          {props.sub ? <p class="sub">{props.sub}</p> : null}
        </Div>
        <Div class="surface-tabs" role="tablist" aria-label={props.label}>
          {props.tabs.map((tab) => (
            <a
              role="tab"
              key={tab.href}
              href={tab.href}
              id={tab.on ? "surface-tab" : undefined}
              aria-selected={tab.on ? "true" : "false"}
              onClick={(event) => { event.preventDefault(); go(tab.href) }}
            >{tab.label}</a>
          ))}
        </Div>
        {props.tools}
      </header>
      <Div role="tabpanel" id="surface-panel" aria-labelledby={selected ? "surface-tab" : undefined}>{props.children}</Div>
    </section>
  )
}

export function ScreenView() {
  const key = routeKey.value
  if (key === "activity") return <ActivityScreen />
  if (key === "stats") return <StatsScreen />
  if (key.startsWith("product:")) {
    const suggestionCount = needs.value.suggestions?.count ?? 0
    return (
      <Surface
        title="Product"
        sub="Signals, decisions and context"
        label="Product"
        tabs={[
          { href: "#/product/signals", label: "Signals", on: key === "product:signals" },
          { href: "#/product/decisions", label: "Decisions", on: key === "product:decisions" },
          { href: "#/product/context", label: suggestionCount ? `Context ${suggestionCount}` : "Context", on: key === "product:context" },
        ]}
      >
        {key === "product:decisions" ? <DecisionsScreen /> : null}
        {key === "product:context" ? <ContextScreen /> : null}
        {key === "product:signals" ? <SignalsScreen /> : null}
      </Surface>
    )
  }
  if (key.startsWith("domain:")) {
    const domain = domains.value.find((item) => item.name === domainName.value)
    const screen = domain?.screens.find((item) => key === `domain:${domain.name}:${item.id}`)
    const title = screen?.title ?? routeName.value
    if (screen?.builtin === "context" || screen?.id === "context") return <ContextScreen />
    if (screen?.id === "board" || screen?.builtin === "board") return <BoardScreen title={title} />
    if (screen?.id === "roadmap") return <section><header class="page-head"><h1 data-screen-name>{title}</h1><ViewMenu tab="roadmap" tabLabel={title} /></header><RoadmapScreen /></section>
    if (screen?.id === "reviews") return <RecordList title={title} kinds={["task", "spec_row"]} statuses={screen.statuses} reviews />
    if (screen?.id === "tasks") return <RecordList title={title} kinds={["task"]} statuses={screen.statuses} />
    if (screen?.id === "specs") return <RecordList title={title} kinds={["spec_row", "spec"]} statuses={screen.statuses} />
  }
  if (key === "board" || key === "board:roadmap") {
    const roadmap = key === "board:roadmap"
    return (
      <Surface
        title="Board"
        label="Board"
        tabs={[
          { href: "#/board", label: "Board", on: key === "board" },
          { href: "#/board/roadmap", label: "Roadmap", on: roadmap },
        ]}
        tools={<ViewMenu tab={roadmap ? "roadmap" : "board"} tabLabel={roadmap ? "Roadmap" : "Board"} />}
      >
        {roadmap ? <RoadmapScreen /> : <BoardScreen title="Board" menu={false} />}
      </Surface>
    )
  }
  return <Card><h1 data-screen-name>{routeName.value}</h1></Card>
}
