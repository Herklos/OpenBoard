import { useEffect, useState } from "preact/hooks"
import { connected, getJson, revision, routeKey } from "./data.ts"
import { criteriaCount, epicGroups, metaLine, moveRow, pillKind, progressBar, reviewRows, type BoardItem } from "./present.ts"
import { Drawer } from "./ui/drawer.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"

export function RecordList({ title, kinds, reviews }: { title: string; kinds: string[]; reviews?: boolean }) {
  const [items, setItems] = useState<BoardItem[]>([])
  const [titles, setTitles] = useState<Map<string, string>>(new Map())
  const [index, setIndex] = useState(0)
  const [open, setOpen] = useState<BoardItem | null>(null)
  const live = connected.value
  const tick = revision.value
  useEffect(() => {
    if (!live) return
    let stop = false
    const query = kinds.length ? `?kind=${encodeURIComponent(kinds.join(","))}` : ""
    void getJson(`/api/view/records${query}`).then((body) => {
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
  }, [routeKey.value, kinds.join(","), reviews, live, tick])
  const rows = reviews ? reviewRows(items) : items
  const groups = epicGroups(rows, titles)
  const flat = groups.flatMap((group) => group.items)
  useEffect(() => {
    if (!reviews) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return
      if (event.key !== "j" && event.key !== "k" && event.key !== "Enter") return
      event.preventDefault()
      if (event.key === "Enter") {
        const row = flat[index]
        if (row) setOpen(row)
        return
      }
      setIndex((current) => moveRow(current, flat.length, event.key))
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [reviews, flat, index])
  let cursor = -1
  return (
    <section>
      <header class="page-head"><h1 data-screen-name>{title}</h1></header>
      {groups.length === 0 ? <p class="empty">Nothing here</p> : groups.map((group) => (
        <section class="epic" key={group.id || "none"}>
          <header class="epic-head">
            <span>{group.id ? <IdChip id={group.id} /> : null} {group.title}</span>
            <span class="epic-progress"><span class="progress" {...progressBar(group.done, group.total)}><span style={{ width: `${group.total ? Math.round(group.done / group.total * 100) : 0}%` }} /></span><span>{group.done} of {group.total}</span></span>
          </header>
          <ul class="rows">
            {group.items.map((row) => {
              cursor += 1
              const on = cursor === index
              const criteria = criteriaCount(row)
              return (
                <li key={row.id}>
                  <button type="button" class="row" aria-current={on ? "true" : undefined} aria-label={`${row.id} ${row.title ?? ""}`} onClick={() => setOpen(row)}>
                    <IdChip id={row.id} />
                    <span class="row-title">{row.title}</span>
                    <Pill kind={pillKind(row)} />
                    <span class="row-meta">{metaLine(row)}</span>
                    <span class="row-criteria">{criteria === undefined ? "" : criteria}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
      {open ? <Drawer title={open.id} onClose={() => setOpen(null)}><p>{open.title}</p></Drawer> : null}
    </section>
  )
}
