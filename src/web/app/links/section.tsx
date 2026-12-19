import { useState } from "preact/hooks"
import { IdChip } from "../ui/id-chip.tsx"
import { linkGroups } from "./groups.ts"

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
      <div class="section-head"><h3>Linked</h3>{total > 0 ? <span>{total}</span> : null}</div>
      {total === 0 ? <p class="hint">No links to or from this card.</p> : groups.map((group) => {
        const expanded = open[group.key] === true
        const listId = `lg-${group.key}-l`
        return (
          <div key={group.key} class={expanded || !group.collapsed ? "lg open" : "lg"}>
            <h4 id={`lg-${group.key}`} class="lg-h">{group.label}{group.suffix ? <span>{" · "}{group.suffix}</span> : null}</h4>
            <ul id={listId} aria-labelledby={`lg-${group.key}`}>
              {group.rows.map((row) => (
                <li key={row.id}>
                  <button type="button" class="lrow" data-done={row.done ? "true" : "false"} onClick={() => props.onOpen(row.id)}>
                    <IdChip id={row.id} />
                    <span class="lt">{row.title}</span>
                    <span class={`pill pill-${row.pill.tone}`}>{row.pill.text}</span>
                  </button>
                </li>
              ))}
            </ul>
            {group.collapsed ? (
              <button type="button" class="more" aria-expanded={expanded ? "true" : "false"} aria-controls={listId} onClick={() => setOpen((current) => ({ ...current, [group.key]: !expanded }))}>
                {expanded ? "Show fewer" : `Show all ${group.rows.length}`}
              </button>
            ) : null}
          </div>
        )
      })}
    </section>
  )
}
