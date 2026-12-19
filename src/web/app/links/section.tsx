import { useState } from "preact/hooks"
import { IdChip } from "../ui/id-chip.tsx"
import { linkGroups } from "./groups.ts"
import { BT, Btn, Div, Spn } from "../log/dom.tsx"

export function LinkedSection(props: {
  relations: Record<string, unknown> | null | undefined
  rollup?: { done?: number; total?: number }
  selfDone: boolean
  onOpen: (id: string) => void
}) {
  const groups = linkGroups(props.relations, props.selfDone)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const total = groups.reduce((sum, group) => sum + group.rows.length, 0)
  void props.rollup
  return (
    <section class="drawer-section">
      <Div class="section-head"><h3>Linked</h3>{total > 0 ? <Spn>{total}</Spn> : null}</Div>
      {total === 0 ? <p class="hint">No links to or from this card.</p> : groups.map((group) => {
        const expanded = open[group.key] === true
        const listId = `lg-${group.key}-l`
        return (
          <Div key={group.key} class={expanded || !group.collapsed ? "lg open" : "lg"}>
            <h4 id={`lg-${group.key}`} class="lg-h">{group.label}{group.suffix ? <Spn>{" · "}{group.suffix}</Spn> : null}</h4>
            <ul id={listId} aria-labelledby={`lg-${group.key}`}>
              {group.rows.map((row) => (
                <li key={row.id}>
                  <Btn {...BT} class="lrow" data-done={row.done ? "true" : "false"} onClick={() => props.onOpen(row.id)}>
                    <IdChip id={row.id} />
                    <Spn class="lt">{row.title}</Spn>
                    <Spn class={`pill pill-${row.pill.tone}`}>{row.pill.text}</Spn>
                  </Btn>
                </li>
              ))}
            </ul>
            {group.collapsed ? (
              <Btn {...BT} class="more" aria-expanded={expanded ? "true" : "false"} aria-controls={listId} onClick={() => setOpen((current) => ({ ...current, [group.key]: !expanded }))}>
                {expanded ? "Show fewer" : `Show all ${group.rows.length}`}
              </Btn>
            ) : null}
          </Div>
        )
      })}
    </section>
  )
}
