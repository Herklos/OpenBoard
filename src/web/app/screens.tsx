import type { ComponentChildren } from "preact"
import { go, routeKey } from "./data.ts"
import { ActivityScreen } from "./activity.tsx"
import { BoardScreen } from "./board.tsx"
import { RecordList } from "./lists.tsx"
import { StatsScreen } from "./stats.tsx"
import { ContextScreen } from "./context.tsx"

function Surface(props: {
  title: string
  sub?: string
  label: string
  tabs: { href: string; label: string; on: boolean }[]
  children: ComponentChildren
}) {
  const selected = props.tabs.find((tab) => tab.on) ?? props.tabs[0]
  return (
    <section class="surface">
      <header class="page-head">
        <div>
          <h1 data-screen-name>{props.title}</h1>
          {props.sub ? <p class="sub">{props.sub}</p> : null}
        </div>
        <div class="surface-tabs" role="tablist" aria-label={props.label}>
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
        </div>
      </header>
      <div role="tabpanel" id="surface-panel" aria-labelledby={selected ? "surface-tab" : undefined}>{props.children}</div>
    </section>
  )
}

export function ScreenView() {
  const key = routeKey.value
  if (key === "activity") return <ActivityScreen />
  if (key === "stats") return <StatsScreen />
  if (key.startsWith("product:")) {
    return (
      <Surface
        title="Product"
        sub="Signals, decisions and context"
        label="Product"
        tabs={[
          { href: "#/product/signals", label: "Signals", on: key === "product:signals" },
          { href: "#/product/decisions", label: "Decisions", on: key === "product:decisions" },
          { href: "#/product/context", label: "Context", on: key === "product:context" },
        ]}
      >
        {key === "product:decisions" ? <RecordList title="Decisions" kinds={["decision"]} head={false} /> : null}
        {key === "product:context" ? <ContextScreen /> : null}
        {key === "product:signals" ? <RecordList title="Signals" kinds={["idea", "feedback", "risk"]} head={false} /> : null}
      </Surface>
    )
  }
  if (key === "board" || key === "board:roadmap") {
    return (
      <Surface
        title="Board"
        label="Board"
        tabs={[
          { href: "#/board", label: "Board", on: key === "board" },
          { href: "#/board/roadmap", label: "Roadmap", on: key === "board:roadmap" },
        ]}
      >
        {key === "board:roadmap" ? <RecordList title="Roadmap" kinds={["epic", "milestone"]} head={false} /> : <BoardScreen title="" />}
      </Surface>
    )
  }
  return null
}
