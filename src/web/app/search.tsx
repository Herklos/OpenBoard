import { useEffect, useState } from "preact/hooks"
import { agentHits, boardCards, composerSeed, eventHits, openId, panel } from "./data.ts"
import { matchCardId, cardIdQuery, hitRecordId, searchingLabel, searchHits, SEARCH_GROUPS } from "./model.ts"
import { Dialog } from "./ui/dialog.tsx"

export function Search({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState("")
  const [group, setGroup] = useState(0)
  const [cursor, setCursor] = useState(0)
  const cards = boardCards.value
  const agents = agentHits.value
  const events = eventHits.value
  const result = searchHits(q, cards, agents, events)
  const active = SEARCH_GROUPS[group]!
  const hits = q.trim() ? result.hits.filter((hit) => hit.group === active || result.hits.every((row) => row.group === result.hits[0]?.group)) : result.hits.filter((hit) => hit.group === active)
  const rows = result.create ? [...hits, { group: "cards" as const, id: "", title: result.create }] : hits
  const loaded = cards.length + agents.length + events.length
  useEffect(() => { setCursor(0) }, [q, group])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        event.preventDefault()
        setGroup((value) => (value + (event.shiftKey ? SEARCH_GROUPS.length - 1 : 1)) % SEARCH_GROUPS.length)
      } else if (event.key === "ArrowDown") { event.preventDefault(); setCursor((value) => Math.min(rows.length - 1, value + 1)) }
      else if (event.key === "ArrowUp") { event.preventDefault(); setCursor((value) => Math.max(0, value - 1)) }
      else if (event.key === "Enter") {
        event.preventDefault()
        const token = cardIdQuery(q)
        const direct = token ? matchCardId(cards, token) : null
        if (direct && (event.metaKey || event.ctrlKey)) { window.open(`${location.pathname}${location.search}#record=${encodeURIComponent(direct)}`, "_blank"); return }
        if (direct) { openId.value = direct; onClose(); return }
        const row = rows[cursor]
        if (!row) return
        if (!row.id && result.create) { composerSeed.value = q.trim(); panel.value = "new"; onClose(); return }
        const record = hitRecordId(row)
        if (record) { if (event.metaKey || event.ctrlKey) window.open(`${location.pathname}${location.search}#record=${encodeURIComponent(record)}`, "_blank"); else openId.value = record; onClose() }
      }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })
  return (
    <Dialog title="Search" bare onClose={onClose}>
      <div data-search>
        <input aria-label="Search" value={q} onInput={(event) => setQ(event.currentTarget.value)} />
        <div class="segmented" role="tablist" aria-label="Groups">
          {SEARCH_GROUPS.map((name, index) => (
            <button type="button" role="tab" aria-selected={index === group ? "true" : "false"} onClick={() => setGroup(index)}>{name[0]!.toUpperCase() + name.slice(1)}</button>
          ))}
        </div>
        <ul role="listbox" data-list>
          {rows.map((row, index) => (
            <li role="option" aria-selected={index === cursor ? "true" : "false"} data-row onClick={() => {
              if (!row.id) { composerSeed.value = q.trim(); panel.value = "new"; onClose(); return }
              const record = hitRecordId(row)
              if (record) { openId.value = record; onClose() }
            }}>{row.id ? `${row.id} ${row.title}` : row.title}</li>
          ))}
        </ul>
        <p class="meta">{searchingLabel(loaded)}</p>
      </div>
    </Dialog>
  )
}
