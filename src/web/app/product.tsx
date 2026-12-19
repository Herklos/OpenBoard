import { useEffect, useRef, useState } from "preact/hooks"
import { domains, getJson, loadRecord, openId, panel, postAction, revision, routeKey, writeMode } from "./data.ts"
import { domainForKind, filePayload, inlineParts } from "./model.ts"
import { ago, readOnlyReason } from "../text.ts"
import { Button } from "./ui/button.tsx"
import { Card } from "./ui/card.tsx"
import { Dialog } from "./ui/dialog.tsx"
import { Field } from "./ui/field.tsx"
import { IdChip } from "./ui/id-chip.tsx"
import { Pill } from "./ui/pill.tsx"
import { Segmented } from "./ui/segmented.tsx"
import { toast } from "./ui/toast.tsx"

const TABS = [["new", "New"], ["progress", "In progress"], ["shipped", "Shipped"], ["closed", "Closed"]] as const
const FILTERS = [["", "All", "all"], ["needs", "Needs you", "needs"], ["decided", "Decided", "decided"], ["superseded", "Superseded", "superseded"]] as const
const REASONS = ["Not planned", "Out of scope", "Won't fix"]
const FACE: Record<string, string> = { new: "New", progress: "In progress", shipped: "Shipped", closed: "Not planned", needs: "Needs you", decided: "Decided", superseded: "Superseded", open: "Open" }

type SignalItem = { id: string; kind: string; title: string; domain: string | null; age: number; status: string; statusDrivenBy?: string; links: string[]; note?: string }
type DecisionItem = { id: string; title: string; status: string; from?: string; date: string }

function useNarrow(): boolean {
  const [on, setOn] = useState(() => window.matchMedia("(max-width: 819px)").matches)
  useEffect(() => {
    const media = window.matchMedia("(max-width: 819px)")
    const apply = () => setOn(media.matches)
    apply()
    media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [])
  return on
}

function KindIcon({ kind }: { kind: string }) {
  const d = kind === "feedback" ? "M4 3h8l3 3v9H4z" : kind === "risk" ? "M9 2 16 15H2z" : "M9 2a4 4 0 0 1 2 7v1H7V9a4 4 0 0 1 2-7z"
  return <svg width="16" height="16" viewBox="0 0 18 18" aria-label={kind}><path d={d} fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
}

function Rich({ text }: { text: string }) {
  return <div class="signal-body">{text.split("\n").map((row, index) => <p key={index}>{inlineParts(row).map((part, i) => part.kind === "code" ? <code key={i}>{part.text}</code> : part.kind === "strong" ? <strong key={i}>{part.text}</strong> : part.kind === "em" ? <em key={i}>{part.text}</em> : part.text)}</p>)}</div>
}

export function SignalsScreen() {
  const narrow = useNarrow()
  const write = writeMode.value
  const [status, setStatus] = useState("new")
  const [counts, setCounts] = useState<Record<string, number>>({ new: 0, progress: 0, shipped: 0, closed: 0 })
  const [items, setItems] = useState<SignalItem[]>([])
  const [selected, setSelected] = useState("")
  const [body, setBody] = useState("")
  const [mode, setMode] = useState<"" | "create" | "decline">("")
  const modeRef = useRef(mode)
  modeRef.current = mode
  const [kind, setKind] = useState("spec_row")
  const [title, setTitle] = useState("")
  const [reason, setReason] = useState(REASONS[0]!)
  const [note, setNote] = useState("")
  const live = `${revision.value}:${routeKey.value}:${write}:${status}`
  useEffect(() => {
    let stop = false
    void getJson(`/api/signals?status=${status}`).then((payload) => {
      if (stop) return
      const view = payload as { counts?: Record<string, number>; items?: SignalItem[] }
      setCounts(view.counts ?? { new: 0, progress: 0, shipped: 0, closed: 0 })
      setItems(view.items ?? [])
    }).catch(() => { if (!stop) setItems([]) })
    return () => { stop = true }
  }, [live])
  useEffect(() => {
    if (!items.length || narrow || items.some((row) => row.id === selected)) return
    setSelected(items[0]!.id)
  }, [narrow, items, selected])
  useEffect(() => {
    if (!selected) { setBody(""); return }
    let stop = false
    void loadRecord(selected).then((row) => { if (!stop) setBody(typeof row?.body === "string" ? row.body : "") }).catch(() => { if (!stop) setBody("") })
    return () => { stop = true }
  }, [selected, revision.value])
  const item = items.find((row) => row.id === selected)
  const blocked = !write || item?.status === "closed"
  const blockTitle = !write ? readOnlyReason : item?.status === "closed" ? "This signal is closed." : ""
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return
      if (event.metaKey || event.ctrlKey || event.altKey || panel.value || openId.value || modeRef.current) return
      const key = event.key.toLowerCase()
      if ((key !== "c" && key !== "d") || !item || blocked) return
      event.preventDefault()
      if (key === "c") { setKind("spec_row"); setTitle(item.title); setMode("create") }
      else { setReason(REASONS[0]!); setNote(""); setMode("decline") }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [item, blocked, mode])
  const openCreate = () => { if (!item) return; setKind("spec_row"); setTitle(item.title); setMode("create") }
  const file = () => {
    if (!item) return
    const next = title.trim()
    if (!next) return
    const filed = kind === "epic" ? "epic" : "spec_row"
    void postAction(filePayload({ kind: filed, title: next, body: "", domain: domainForKind(domains.value, filed), refs: [item.id] })).then((res) => toast(res.status === 202 ? (filed === "epic" ? "Epic filed" : "Spec filed") : "Could not file"))
    setMode("")
  }
  const decline = () => {
    if (!item) return
    const text = note.trim()
    void postAction({ action: "cancel", id: item.id, note: text ? `${reason}: ${text}` : reason }).then((res) => toast(res.status === 202 ? "Declined" : "Could not decline"))
    setMode("")
  }
  const detailOn = Boolean(item) && (!narrow || selected === item!.id)
  const driver = item?.statusDrivenBy
  const follow = item && driver && item.status !== "closed" && item.status !== "new"
    ? `Status follows ${driver}: ${driver} is ${item.status === "shipped" ? "done" : "running"}, so this signal is ${FACE[item.status]}.`
    : ""
  const tabLabel = TABS.find(([id]) => id === status)?.[1] ?? "New"
  return (
    <div class="signal-screen">
      <div class="status-tabs" role="group" aria-label="Signal status">
        {TABS.map(([id, label]) => <button type="button" key={id} aria-pressed={status === id ? "true" : "false"} onClick={() => { setStatus(id); setSelected("") }}>{label} {counts[id] ?? 0}</button>)}
      </div>
      <div class="signal-split" data-detail={detailOn && narrow ? "on" : undefined}>
        <div class="signal-list">
          {items.length ? (
            <ul class="rows">
              {items.map((row) => (
                <li key={row.id}>
                  <button type="button" class="row signal-row" data-id={row.id} aria-current={item && row.id === item.id ? "true" : undefined} onClick={(event) => { setSelected(row.id); if (event.detail === 0) openId.value = row.id }}>
                    <span class="signal-main"><KindIcon kind={row.kind} /><IdChip id={row.id} /><span class="row-title">{row.title}</span></span>
                    <span class="row-meta">{row.kind} · {row.domain ?? "board"} · {ago(row.age)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div class="empty-state">
              <p>{status === "new" ? "No new signals. Agents and people file ideas, feedback and risks here." : `No signals are ${tabLabel}.`}</p>
              {status === "new" ? <Button label="New signal" variant="accent" disabled={!write} title={write ? "New signal" : readOnlyReason} onClick={() => { panel.value = "new" }} /> : null}
            </div>
          )}
        </div>
        {detailOn && item ? (
          <div class="signal-detail">
            <Card>
              <article data-signal-detail>
                {narrow ? <button type="button" class="back-home" onClick={() => setSelected("")}>Back</button> : null}
                <header class="signal-head"><KindIcon kind={item.kind} /><IdChip id={item.id} /><Pill kind={item.status} /></header>
                <h2>{item.title}</h2>
                <p class="meta">{item.kind} · {item.domain ?? "board"} · {ago(item.age)}{item.note ? ` · ${item.note}` : ""}</p>
                {follow ? <div class="callout"><p>{follow}</p><button type="button" class="linkish" onClick={() => { openId.value = driver! }}>Open {driver}</button></div> : <p class="dash-box">No spec yet.</p>}
                {body ? <Rich text={body} /> : null}
                <div class="triage">
                  <Button label="Create spec C" variant="accent" disabled={blocked} title={blockTitle || "Create spec C"} onClick={openCreate} />
                  <span class="pop-anchor">
                    <Button label="Decline D" disabled={blocked} title={blockTitle || "Decline D"} onClick={() => { setReason(REASONS[0]!); setNote(""); setMode(mode === "decline" ? "" : "decline") }} />
                    {mode === "decline" && !blocked ? (
                      <form class="pop" onSubmit={(event) => { event.preventDefault(); decline() }}>
                        <fieldset><legend>Reason</legend>{REASONS.map((entry) => <label key={entry}><input type="radio" name="reason" value={entry} checked={reason === entry} onChange={() => setReason(entry)} /> {entry}</label>)}</fieldset>
                        <Field label="Note" value={note} onChange={setNote} />
                        <Button label="Decline" variant="accent" onClick={decline} />
                      </form>
                    ) : null}
                  </span>
                </div>
              </article>
            </Card>
          </div>
        ) : null}
      </div>
      {mode === "create" && item && !blocked ? (
        <Dialog title={`Create from ${item.id}`} onClose={() => setMode("")} bare>
          <form class="signal-file" onSubmit={(event) => { event.preventDefault(); file() }}>
            <Segmented label="Kind" value={kind} options={[{ id: "spec_row", label: "Spec" }, { id: "epic", label: "Epic" }]} onChange={setKind} />
            <Field label="Title" value={title} onChange={setTitle} />
            <div class="dialog-actions"><Button label="Cancel" onClick={() => setMode("")} /><Button label="Create" variant="accent" onClick={file} /></div>
          </form>
        </Dialog>
      ) : null}
    </div>
  )
}

export function DecisionsScreen() {
  const [status, setStatus] = useState("")
  const [counts, setCounts] = useState<Record<string, number>>({ all: 0, needs: 0, decided: 0, superseded: 0 })
  const [items, setItems] = useState<DecisionItem[]>([])
  const live = `${revision.value}:${routeKey.value}:${status}`
  useEffect(() => {
    let stop = false
    void getJson(`/api/product/decisions${status ? `?status=${status}` : ""}`).then((payload) => {
      if (stop) return
      const view = payload as { counts?: Record<string, number>; items?: DecisionItem[] }
      setCounts(view.counts ?? { all: 0, needs: 0, decided: 0, superseded: 0 })
      setItems(view.items ?? [])
    }).catch(() => { if (!stop) setItems([]) })
    return () => { stop = true }
  }, [live])
  return (
    <div data-decisions>
      <div class="chips" role="group" aria-label="Decision status">
        {FILTERS.map(([id, label, count]) => <button type="button" key={count} data-decision-filter aria-pressed={status === id ? "true" : "false"} onClick={() => setStatus(id)}>{label} {counts[count] ?? 0}</button>)}
      </div>
      {items.length ? (
        <table class="decisions">
          <colgroup><col style={{ width: "50%" }} /><col style={{ width: "18%" }} /><col style={{ width: "14%" }} /><col style={{ width: "18%" }} /></colgroup>
          <thead><tr><th>Decision</th><th>Status</th><th>From</th><th>Date</th></tr></thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.id} tabIndex={0} data-id={row.id} onClick={() => { openId.value = row.id }} onKeyDown={(event) => { if (event.key === "Enter") openId.value = row.id }}>
                <td>{row.title}</td><td><Pill kind={row.status} /></td><td>{row.from ?? ""}</td><td>{row.date}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p class="empty-state">No decisions yet.</p>}
      <p class="meta">Decided records never change: a new decision supersedes them.</p>
    </div>
  )
}
