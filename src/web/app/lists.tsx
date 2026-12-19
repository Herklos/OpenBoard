import { useEffect, useState } from "preact/hooks"
import { connected, getJson, openId, revision, routeKey } from "./data.ts"
import { criteriaCount, epicGroups, metaLine, pillKind, progressBar, recordsQuery, reviewRows, type BoardItem } from "./present.ts"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { BT, Btn, Spn } from "./log/dom.tsx"

export function RecordList({ title, kinds, statuses = [], reviews, head = true }: { title: string; kinds: string[]; statuses?: string[]; reviews?: boolean; head?: boolean }) {
  const [items, setItems] = useState<BoardItem[]>([])
  const [titles, setTitles] = useState<Map<string, string>>(new Map())
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    if (!live) return
    let stop = false
    void getJson(recordsQuery(kinds, statuses)).then((body) => {
      if (stop) return
      const rows = (body as { items?: BoardItem[] }).items ?? []
      setItems(rows)
      void getJson("/api/view/records?kind=epic").then((epics) => {
        if (stop) return
        const map = new Map<string, string>()
        for (const row of (epics as { items?: BoardItem[] }).items ?? []) map.set(row.id, row.title ?? row.id)
        setTitles(map)
      }).catch(() => {})
    }).catch(() => { if (!stop) setItems([]) })
    return () => { stop = true }
  }, [routeKey.value, kinds.join(","), statuses.join(","), reviews, live, tick])
  const rows = reviews ? reviewRows(items) : items
  const groups = epicGroups(rows, titles)
  return (
    <section>
      {head ? <header class="page-head"><h1 data-screen-name>{title}</h1></header> : null}
      {groups.length === 0 ? <p class="empty">Nothing here</p> : groups.map((group) => (
        <section class="epic" key={group.id || "none"}>
          <header class="epic-head">
            <Spn>{group.id ? <IdChip id={group.id} /> : null} {group.title}</Spn>
            <Spn class="epic-progress"><Spn class="progress" {...progressBar(group.done, group.total)}><Spn style={{ width: `${group.total ? Math.round(group.done / group.total * 100) : 0}%` }} /></Spn><Spn>{group.done} of {group.total}</Spn></Spn>
          </header>
          <ul class="rows">
            {group.items.map((row) => {
              const criteria = criteriaCount(row)
              return (
                <li key={row.id}>
                  <Btn {...BT} class="row" aria-label={`${row.id} ${row.title ?? ""}`} onClick={() => { openId.value = row.id }}>
                    <IdChip id={row.id} />
                    <Spn class="row-title">{row.title}</Spn>
                    <Pill kind={pillKind(row)} />
                    <Spn class="row-meta">{metaLine(row)}</Spn>
                    <Spn class="row-criteria">{criteria === undefined ? "" : criteria}</Spn>
                  </Btn>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </section>
  )
}
