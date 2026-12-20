import { useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import { useRouter } from "expo-router"
import { useInstances } from "../../instances/context"
import { useTheme } from "../../theme"

type Hit = { group: "cards" | "agents" | "events" | "notes"; id: string; title: string; meta: string; text: string; href: string }

const LABELS = { cards: "Cards", agents: "Agents", events: "Events and handoffs", notes: "Notes" } as const

function parts(text: string, query: string): { text: string; mark: boolean }[] {
  const q = query.trim()
  const source = text.replace(/\s+/g, " ").trim()
  if (!q || !source) return []
  const at = source.toLowerCase().indexOf(q.toLowerCase())
  if (at < 0) return []
  const start = Math.max(0, at - 24)
  const end = Math.min(source.length, at + q.length + 24)
  const out: { text: string; mark: boolean }[] = []
  const lead = source.slice(start, at)
  if (start > 0) out.push({ text: `…${lead}`, mark: false })
  else if (lead) out.push({ text: lead, mark: false })
  out.push({ text: source.slice(at, at + q.length), mark: true })
  const tail = source.slice(at + q.length, end)
  if (tail) out.push({ text: `${tail}${end < source.length ? "…" : ""}`, mark: false })
  return out
}

export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { theme } = useTheme()
  const { client } = useInstances()
  const router = useRouter()
  const [q, setQ] = useState("")
  const [hits, setHits] = useState<Hit[]>([])
  const [loaded, setLoaded] = useState(0)
  const [picked, setPicked] = useState("all")
  const [narrow, setNarrow] = useState(false)
  const [active, setActive] = useState(0)
  useEffect(() => {
    if (!open) { setQ(""); setPicked("all"); return }
    if (Platform.OS !== "web") return
    const media = window.matchMedia("(max-width: 479px)")
    const apply = () => setNarrow(media.matches)
    apply()
    media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [open])
  useEffect(() => {
    if (!open) return
    const ctrl = new AbortController()
    Promise.all([
      client.getBoard({ signal: ctrl.signal }).catch(() => null),
      client.getContext({ signal: ctrl.signal }).catch(() => null),
      client.getAgents({ signal: ctrl.signal }).catch(() => null),
      client.getActivity({ signal: ctrl.signal, range: "7d", filter: "all" }).catch(() => null),
      client.getSnapshot({ signal: ctrl.signal }).catch(() => null),
    ]).then(([board, context, agents, activity, snapshot]) => {
      if (ctrl.signal.aborted) return
      const cards = board ? [...board.columns, ...board.offscreen.columns].flatMap((column) => column.cards) : []
      const notes = context?.notes ?? []
      const agentRows = agents?.agents ?? []
      const events = activity?.rows ?? []
      const needs = snapshot?.views?.needs as { latestHandoff?: { id?: string; text?: string; role?: string; at?: string } } | undefined
      const handoff = needs?.latestHandoff
      const rows: Hit[] = [
        ...cards.map((card) => ({ group: "cards" as const, id: card.id, title: card.title, meta: card.type || "Task", text: card.title, href: `/board?card=${encodeURIComponent(card.id)}` })),
        ...agentRows.map((agent) => ({ group: "agents" as const, id: agent.role, title: agent.role, meta: agent.state || "Agent", text: agent.why || "", href: "/agents" })),
        ...events.map((row, index) => ({ group: "events" as const, id: row.card || String(index), title: row.summary || row.kind || "Event", meta: "Event", text: row.summary || "", href: row.card ? `/board?card=${encodeURIComponent(row.card)}` : "/activity" })),
        ...(handoff?.id ? [{ group: "events" as const, id: handoff.id, title: `Handoff on ${handoff.id}`, meta: `Handoff · ${handoff.role ?? ""} · `, text: handoff.text || "", href: `/board?card=${encodeURIComponent(handoff.id)}` }] : []),
        ...notes.map((note) => ({ group: "notes" as const, id: note.id, title: note.title, meta: `Note · ${note.author ?? ""} · ${note.date ?? ""}`.replace(/ · $/, ""), text: note.text, href: `/product/context?note=${encodeURIComponent(note.id)}` })),
      ]
      setHits(rows)
      setLoaded(cards.length + agentRows.length + events.length + notes.length + (handoff ? 1 : 0))
    }).catch(() => {})
    return () => ctrl.abort()
  }, [client, open])
  const needle = q.trim().toLowerCase()
  const matched = needle ? hits.filter((hit) => `${hit.id} ${hit.title} ${hit.meta} ${hit.text}`.toLowerCase().includes(needle)) : hits.slice(0, 24)
  const tabs = useMemo(() => {
    const counts = { cards: 0, agents: 0, events: 0, notes: 0 }
    for (const hit of matched) counts[hit.group] += 1
    const list = [{ id: "all", label: "All" }]
    for (const id of ["cards", "agents", "events", "notes"] as const) if (counts[id]) list.push({ id, label: `${LABELS[id]} ${counts[id]}` })
    return matched.length ? list : []
  }, [matched])
  const group = tabs.some((tab) => tab.id === picked) ? picked : (tabs[0]?.id ?? "all")
  const shown = group === "all" ? matched : matched.filter((hit) => hit.group === group)
  const go = (href: string) => { onClose(); router.push(href) }
  useEffect(() => { setActive(0) }, [group, needle])
  const onKey = (event: { key: string; shiftKey?: boolean; preventDefault: () => void; stopPropagation: () => void }) => {
    if (event.key === "Escape") {
      event.stopPropagation()
      event.preventDefault()
      if (q) setQ("")
      else onClose()
      return
    }
    if (event.key === "Tab" && tabs.length > 1) {
      event.preventDefault()
      const index = Math.max(0, tabs.findIndex((tab) => tab.id === group))
      const next = (index + (event.shiftKey ? tabs.length - 1 : 1)) % tabs.length
      setPicked(tabs[next]!.id)
      return
    }
    if (event.key === "ArrowDown" && shown.length) {
      event.preventDefault()
      setActive((index) => (index + 1) % shown.length)
      return
    }
    if (event.key === "ArrowUp" && shown.length) {
      event.preventDefault()
      setActive((index) => (index - 1 + shown.length) % shown.length)
      return
    }
    if (event.key === "Enter" && shown[active]) {
      event.preventDefault()
      go(shown[active]!.href)
    }
  }
  if (!open) return null
  const ink = theme.colors.ink
  const panel = (
    <div data-search className="search-panel" style={{ color: ink, fontFamily: theme.fonts.sans }}>
      <input id="search-q" aria-label="Search" placeholder="Search" autoFocus value={q} onInput={(event) => setQ((event.target as HTMLInputElement).value)} onKeyDown={onKey} style={{ width: "100%", color: ink, background: theme.colors.surface1, border: `1px solid ${theme.colors.border}`, borderRadius: 8, padding: 8 }} />
      <div role="tablist">{tabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={tab.id === group} onClick={() => setPicked(tab.id)} style={{ color: ink, background: tab.id === group ? theme.colors.accentSoft : "transparent", border: "none", font: "inherit", cursor: "pointer" }}>{tab.label}</button>)}</div>
      <div role="listbox" aria-label="Search results">
        {shown.map((hit, index) => {
          const snip = parts(hit.text, q)
          const on = index === active
          return (
            <button key={`${hit.group}:${hit.id}:${hit.title}`} type="button" role="option" aria-selected={on} tabIndex={0} onClick={() => go(hit.href)} style={{ display: "block", textAlign: "left", background: on ? theme.colors.accentSoft : "transparent", color: ink, border: 0, font: "inherit", cursor: "pointer", width: "100%" }}>
              <span style={{ color: ink }}>{`${hit.id} ${hit.title}`}</span>
              {hit.meta ? <span className="search-meta" style={{ color: theme.colors.ink2 }}>{` ${hit.meta}`}</span> : null}
              {snip.length ? <span style={{ color: ink }}> {snip.map((part, partIndex) => part.mark ? <mark key={partIndex} style={{ color: ink, background: theme.colors.accentSoft }}>{part.text}</mark> : <span key={partIndex} style={{ color: ink }}>{part.text}</span>)}</span> : null}
            </button>
          )
        })}
      </div>
      <p style={{ color: theme.colors.ink2 }}>{`Searching ${loaded} loaded items`}</p>
    </div>
  )
  if (Platform.OS !== "web") {
    return (
      <View>
        <TextInput nativeID="search-q" value={q} onChangeText={setQ} accessibilityLabel="Search cards" />
        {shown.map((hit) => <Pressable key={hit.id} onPress={() => go(hit.href)}><Text>{hit.title}</Text></Pressable>)}
      </View>
    )
  }
  return createPortal(
    <div className="dialog-back" style={{ position: "fixed", inset: 0, zIndex: 40, background: "rgba(0,0,0,0.45)" }} onClick={onClose}>
      <div className="dialog" role="dialog" aria-label="Search" data-testid="search" onClick={(event) => event.stopPropagation()} style={{ position: "fixed", top: narrow ? 0 : 80, left: narrow ? 0 : "50%", transform: narrow ? undefined : "translateX(-50%)", width: narrow ? "100%" : 600, maxWidth: "100%", boxSizing: "border-box", background: theme.colors.surface1, color: ink, padding: 16, borderRadius: narrow ? 0 : 12, zIndex: 41 }}>
        {narrow ? <button type="button" aria-label="Close" onClick={onClose} style={{ width: 44, height: 44, color: ink, background: "transparent", border: "none", font: "inherit", cursor: "pointer" }}>Close</button> : null}
        {narrow ? <h2 style={{ color: ink }}>Search</h2> : null}
        {panel}
      </div>
    </div>,
    document.body,
  )
}
