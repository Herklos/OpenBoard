import { useEffect, useRef, useState } from "preact/hooks"
import { editLabel, maxOf, type Sug } from "./model.ts"
import { ACCENT, BT, Btn, Div, GHOST, Spn } from "../log/dom.tsx"

export function SuggestForm(props: {
  row: Sug
  prefill?: string
  busy: boolean
  onSend: (text: string) => void
  onApprove: (text: string) => void
  onCancel: () => void
}) {
  const max = maxOf(props.row)
  const [note, setNote] = useState(props.prefill ?? "")
  const [edit, setEdit] = useState(props.row.to ?? "")
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const label = editLabel(props.row)
  const noteId = `${props.row.id}-note`
  const editId = `${props.row.id}-edit`
  const countId = `${props.row.id}-count`
  const over = edit.length > max
  const changed = edit.trim() !== (props.row.to ?? "").trim() && edit.trim().length > 0 && !over
  useEffect(() => { noteRef.current?.focus() }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); props.onCancel() } }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [props.onCancel])
  return (
    <form class="sug-form" id={`${props.row.id}-suggest`} aria-label={`Suggest ${props.row.target === "rule" ? "change" : "update"} for ${label}`} onSubmit={(event) => event.preventDefault()}>
      <label for={noteId}>Note for the agent <Spn class="hint">· it revises the suggestion and sends it back here</Spn></label>
      <textarea id={noteId} ref={noteRef} rows={2} placeholder="What should change?" value={note} onInput={(event) => setNote(event.currentTarget.value)} />
      <Div class="row"><Btn {...BT} class={GHOST} disabled={props.busy || !note.trim()} onClick={() => props.onSend(note.trim())}>{props.busy ? "Sending…" : "Send note"}</Btn></Div>
      <Div class="or">or edit it and approve it yourself</Div>
      <label for={editId}>{label}</label>
      <textarea id={editId} rows={2} aria-describedby={countId} value={edit} onInput={(event) => setEdit(event.currentTarget.value)} />
      <Div class="row">
        <Btn {...BT} class={ACCENT} disabled={props.busy || !changed} onClick={() => props.onApprove(edit.trim())}>Approve my version</Btn>
        <Spn class={`cnt ${over ? "hot" : ""}`} id={countId}>{edit.length} / {max}{over ? " · too long" : ""}</Spn>
      </Div>
      <Div class="foot"><Btn {...BT} class={GHOST} onClick={props.onCancel}>Cancel</Btn></Div>
    </form>
  )
}

export function RefuseForm(props: { row: Sug; busy: boolean; onRefuse: (note: string) => void; onCancel: () => void }) {
  const [note, setNote] = useState("")
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); props.onCancel() } }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [props.onCancel])
  return (
    <form class="sug-form" id={`${props.row.id}-refuse`} aria-label={`Refuse ${props.row.id}`} onSubmit={(event) => { event.preventDefault(); if (!props.busy) props.onRefuse(note.trim()) }}>
      <label for={`${props.row.id}-why`}>Why refuse? <Spn class="hint">· optional. The agent sees it, and this text can't be suggested again.</Spn></label>
      <input id={`${props.row.id}-why`} ref={input} placeholder="e.g. We squash on merge" value={note} onInput={(event) => setNote(event.currentTarget.value)} />
      <div class="row">
        <button type="submit" class="btn btn-danger" disabled={props.busy}>{props.busy ? "Refusing…" : "Refuse"}</button>
        <button type="button" class="btn btn-ghost" onClick={props.onCancel}>Cancel</button>
      </div>
    </form>
  )
}
