import type { DecisionItem } from "@openboard/api"
import { Button, Card, EmptyState, Pill } from "../components/ui"
import { decisionStatusLabel, decisionTone, type DecisionFilter } from "./model"
import { StatusPills } from "./SignalsSection"

const FILTERS: DecisionFilter[] = ["all", "needs", "decided", "superseded"]

export function DecisionsSection({ status, counts, items, error, onStatus, onOpen }: {
  status: DecisionFilter
  counts: Record<string, number>
  items: DecisionItem[]
  error?: string | null
  onStatus: (status: DecisionFilter) => void
  onOpen: (id: string) => void
}) {
  return (
    <div className="prod-stack" data-product="">
      <StatusPills label="Decision status" tabs={FILTERS} value={status} counts={counts} tabLabel={decisionStatusLabel} onChange={onStatus} />
      {items.length ? (
        <div className="prod-stack prod-ssm">
          {items.map((item) => (
            <Card key={item.id} padding="compact" onPress={() => onOpen(item.id)} accessibilityLabel={item.title}>
              <div className="prod-stack prod-sxs">
                <div className="prod-row">
                  <div className="prod-rs">
                    <span className="prod-id">{item.id}</span>
                    <span className="prod-title">{item.title}</span>
                  </div>
                  <Pill tone={decisionTone(item)}>{decisionStatusLabel(item.status)}</Pill>
                </div>
                {[item.from, item.date].filter(Boolean).length ? (
                  <div className="prod-muted">{[item.from, item.date].filter(Boolean).join(" · ")}</div>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      ) : error ? null : (
        <EmptyState
          title="No decisions yet"
          body="Product and architecture decisions recorded for this board appear here."
          action={status !== "all" ? <Button variant="secondary" size="sm" onPress={() => onStatus("all")}>Show all decisions</Button> : undefined}
        />
      )}
    </div>
  )
}
