import { useEffect, useState } from "preact/hooks"
import { connected, getJson, openId, revision, routeKey } from "./data.ts"
import { BOARD_COLUMNS, kindChips, metaLine, pillKind, placeColumn, type BoardItem } from "./present.ts"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { Segmented } from "./ui/segmented.tsx"
import { EmptyState } from "./states.tsx"

export function BoardScreen({ title }: { title: string }) {
  const [items, setItems] = useState<BoardItem[]>([])
  const [kind, setKind] = useState("all")
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    if (!live) return
    let stop = false
    void getJson("/api/view/records").then((body) => {
      if (stop) return
      const rows = (body as { items?: BoardItem[] }).items ?? []
      setItems(rows)
    }).catch(() => { if (!stop) setItems([]) })
    return () => { stop = true }
  }, [routeKey.value, live, tick])
  const chips = kindChips(items)
  const active = chips.some((chip) => chip.id === kind) ? kind : "all"
  const shown = items.filter((item) => active === "all" || item.kind === active)
  return (
    <section>
      {title || chips.length > 1 ? <header class="page-head">
        {title ? <h1 data-screen-name>{title}</h1> : null}
        {chips.length > 1 ? <Segmented label="Kind" value={active} options={chips.map((chip) => ({ id: chip.id, label: chip.label }))} onChange={setKind} /> : null}
      </header> : null}
      {items.length === 0 ? <EmptyState kind="board" /> : null}
      <div class="board-cols">
        {BOARD_COLUMNS.map((column) => {
          const cards = shown.filter((item) => placeColumn(item) === column.id)
          return (
            <section class="column" key={column.id} aria-label={column.label}>
              <h2>{column.label} <span class="count">{cards.length}</span></h2>
              {cards.length === 0 ? <p class="empty">Nothing here</p> : cards.map((card) => (
                <button type="button" class="bcard" key={card.id} aria-label={`${card.id} ${card.title ?? ""}`} onClick={() => { openId.value = card.id }}>
                  <span class="bcard-top"><IdChip id={card.id} /><Pill kind={pillKind(card)} /></span>
                  <span class="bcard-title">{card.title}</span>
                  <span class="bcard-meta">{metaLine(card)}</span>
                </button>
              ))}
            </section>
          )
        })}
      </div>
    </section>
  )
}
