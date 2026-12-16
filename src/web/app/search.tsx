import { useEffect, useRef, useState } from "preact/hooks"
import { ArrowRightLeft, Bot, FileText, Search as SearchIcon, Square, X } from "lucide-preact"
import { agentHits, boardCards, composerSeed, domains, eventHits, getJson, go, home, openId, panel, writeMode } from "./data.ts"
import { contextHash, cycleSearchGroup, cardIdQuery, hitRecordId, matchCardId, searchingLabel, searchHits, searchTabs, snippetParts, type SearchHit, type SearchNote } from "./model.ts"
import { Button } from "./ui/button.tsx"
import { Dialog } from "./ui/dialog.tsx"

const READ_ONLY = "Read-only link: this page was opened with --read-only."
const GROUP_LABEL: Record<SearchHit["group"], string> = {
  cards: "Cards", agents: "Agents", events: "Events and handoffs", notes: "Notes",
}

function iconFor(hit: SearchHit) {
  if (hit.kind === "agent") return Bot
  if (hit.kind === "handoff") return ArrowRightLeft
  if (hit.kind === "note") return FileText
  return Square
}

function useNarrow(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const media = window.matchMedia("(max-width: 479px)")
    const apply = () => setOn(media.matches)
    apply()
    media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [])
  return on
}

export function Search({ onClose }: { onClose: () => void }) {
  const narrow = useNarrow()
  const [q, setQ] = useState("")
  const [picked, setPicked] = useState("all")
  const [cursor, setCursor] = useState(0)
  const [notes, setNotes] = useState<SearchNote[]>([])
  const [note, setNote] = useState<SearchHit | null>(null)
  const cards = boardCards.value
  const agents = agentHits.value
  const events = eventHits.value
  const handoff = home.value.latestHandoff
  const result = searchHits(q, cards, agents, events, notes, handoff ? [handoff] : [])
  const tabs = searchTabs(result.hits)
  const group = tabs.some((tab) => tab.id === picked) ? picked : (tabs[0]?.id ?? "all")
  const hits = group === "all" ? result.hits : result.hits.filter((hit) => hit.group === group)
  const rows = result.create ? [...hits, { group: "cards" as const, id: "", title: result.create }] : hits
  const loaded = cards.length + agents.length + events.length + notes.length + (handoff ? 1 : 0)
  useEffect(() => { setCursor(0) }, [q, group])
  useEffect(() => {
    let gone = false
    getJson("/api/context").then((body) => {
      const list = (body as { notes?: SearchNote[] }).notes
      if (!gone && Array.isArray(list)) setNotes(list.filter((row) => row && typeof row.title === "string" && typeof row.text === "string"))
    }).catch(() => {})
    return () => { gone = true }
  }, [])
  const onKey = (event: KeyboardEvent) => {
    if (note) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setNote(null) }
      return
    }
    if (event.key === "Tab") {
      setPicked(cycleSearchGroup(group, tabs, event.shiftKey))
      return
    }
    if (event.key === "ArrowDown") { event.preventDefault(); event.stopPropagation(); setCursor((value) => Math.min(rows.length - 1, value + 1)); return }
    if (event.key === "ArrowUp") { event.preventDefault(); event.stopPropagation(); setCursor((value) => Math.max(0, value - 1)); return }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      const field = document.getElementById("search-q")
      const current = field instanceof HTMLInputElement ? field.value : q
      if (current) setQ("")
      else onClose()
      return
    }
    if (event.key !== "Enter") return
    event.preventDefault()
    event.stopPropagation()
    const token = cardIdQuery(q)
    const direct = token ? matchCardId(cards, token) : null
    const newTab = event.metaKey || event.ctrlKey
    if (direct && newTab) { window.open(`${location.pathname}${location.search}#record=${encodeURIComponent(direct)}`, "_blank"); return }
    if (direct) { openId.value = direct; onClose(); return }
    const row = rows[cursor]
    if (!row) return
    if (!row.id && result.create) {
      if (!writeMode.value) return
      composerSeed.value = q.trim(); panel.value = "new"; onClose(); return
    }
    if (row.group === "notes") { setNote(row); return }
    const record = hitRecordId(row)
    if (!record) return
    if (newTab) window.open(`${location.pathname}${location.search}#record=${encodeURIComponent(record)}`, "_blank")
    else openId.value = record
    onClose()
  }
  const onKeyRef = useRef(onKey)
  onKeyRef.current = onKey
  useEffect(() => {
    const onDoc = (event: KeyboardEvent) => onKeyRef.current(event)
    document.addEventListener("keydown", onDoc, true)
    return () => document.removeEventListener("keydown", onDoc, true)
  }, [])
  const openRow = (row: SearchHit | { group: "cards"; id: string; title: string }) => {
    if (!row.id && result.create) {
      if (!writeMode.value) return
      composerSeed.value = q.trim(); panel.value = "new"; onClose(); return
    }
    if (row.group === "notes" && row.id) { setNote(row as SearchHit); return }
    const record = hitRecordId(row)
    if (record) { openId.value = record; onClose() }
  }
  let option = 0
  const grouped = (["cards", "agents", "events", "notes"] as const).flatMap((name) => {
    const list = hits.filter((hit) => hit.group === name)
    if (!list.length) return []
    return [
      <li role="presentation" class="search-group" key={name}><span>{GROUP_LABEL[name]}</span><span>{list.length}</span></li>,
      ...list.map((row) => {
        const index = option++
        const Icon = iconFor(row)
        const parts = row.text ? snippetParts(row.text, q) : []
        return (
          <li role="option" key={`${row.group}-${row.id}-${index}`} aria-selected={index === cursor ? "true" : "false"} onClick={() => openRow(row)}>
            <Icon size={16} aria-hidden="true" />
            <span>
              <span class="search-title">{row.title}</span>
              {row.meta ? <span class="search-meta">{row.meta}</span> : null}
              {parts.length ? <span class="search-snip">{parts.map((part) => part.mark ? <mark key={part.text}>{part.text}</mark> : part.text)}</span> : null}
            </span>
          </li>
        )
      }),
    ]
  })
  const createIndex = option
  const hash = contextHash(domains.value)
  return (
    <Dialog title="Search" bare titleId="search-title" onClose={onClose}>
      {narrow ? <Button class="search-close" label="Close" icon={X} iconOnly onClick={onClose} /> : null}
      <div data-search>
        <div class="search-field">
          <SearchIcon size={16} aria-hidden="true" />
          <label class="clip" for="search-q">Search</label>
          <input id="search-q" value={q} onInput={(event) => setQ(event.currentTarget.value)} />
          <span class="search-count">{searchingLabel(loaded)}</span>
        </div>
        {tabs.length ? (
          <div class="segmented" role="tablist" aria-label="Result groups">
            {tabs.map((tab) => (
              <button type="button" role="tab" id={`search-tab-${tab.id}`} tabindex={tab.id === group ? 0 : -1} aria-selected={tab.id === group ? "true" : "false"} aria-controls="search-panel" onClick={() => setPicked(tab.id)}>{tab.label}</button>
            ))}
          </div>
        ) : null}
        <div role="tabpanel" id="search-panel" aria-labelledby={`search-tab-${group}`}>
          <ul role="listbox" aria-label="Search results" tabindex={0}>
            {grouped}
            {result.create ? (
              <li role="option" aria-selected={createIndex === cursor ? "true" : "false"} aria-disabled={writeMode.value ? undefined : "true"} title={writeMode.value ? undefined : READ_ONLY} onClick={() => openRow({ group: "cards", id: "", title: result.create! })}>{result.create}</li>
            ) : null}
          </ul>
        </div>
        <p class="search-keys">↑↓ move · Tab next group · Enter open · ⌘Enter new tab · #12 opens a card · Esc close</p>
      </div>
      {note ? (
        <Dialog title={note.title} titleId="note-title" onClose={() => setNote(null)}>
          <p data-note>{note.text}</p>
          <a href={hash} onClick={(event) => { event.preventDefault(); go(hash); onClose() }}>Go to Context</a>
        </Dialog>
      ) : null}
    </Dialog>
  )
}
