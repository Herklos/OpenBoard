import { useEffect, useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import { ComposerFiles } from "../../board/attachments"
import { actionErrorMessage } from "../../board/card-model"
import { Button, Dialog } from "../ui"
import { useInstances } from "../../instances/context"
import { useTheme } from "../../theme"

const KINDS = ["task", "bug", "spec", "epic"] as const
type KindId = (typeof KINDS)[number]
const KIND_BODY: Record<KindId, string> = { task: "task", bug: "task", spec: "spec_row", epic: "epic" }
const FIELDS: Record<KindId, string[]> = { task: ["doneWhen"], bug: ["steps", "expected", "actual"], spec: ["why"], epic: ["whyNow"] }
const ACCEPT_KINDS = new Set<KindId>(["spec", "epic"])
const HEADINGS: Record<string, string> = { why: "Why", whyNow: "Why now", doneWhen: "Done when", steps: "Repro", expected: "Expected", actual: "Actual" }

let opener: (kind: KindId) => void = () => {}
let askOpen: () => void = () => {}
export function bindNewOpen(fn: () => void) { askOpen = fn; return () => { askOpen = () => {} } }
export function openComposer(kind: KindId = "task") { opener(kind); askOpen() }

export function NewCardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { theme } = useTheme()
  const { client, token } = useInstances()
  const [title, setTitle] = useState("")
  const [kind, setKind] = useState<KindId>("task")
  const [kept, setKept] = useState<Record<string, string>>({})
  const [parent, setParent] = useState("")
  const [parents, setParents] = useState<{ id: string; title: string; status?: string }[]>([])
  const [picking, setPicking] = useState(false)
  const [note, setNote] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [attachments, setAttachments] = useState<{ sha256: string; name: string }[]>([])
  const [acceptance, setAcceptance] = useState("")
  useEffect(() => { opener = (next) => { setKind(next); setError(null) }; return () => { opener = () => {} } }, [])
  useEffect(() => {
    if (!open) return
    setTitle("")
    setKept({})
    setParent("")
    setNote("")
    setError(null)
    setPicking(false)
    setAttachments([])
    setAcceptance("")
    const ctrl = new AbortController()
    fetch("/api/view/records?kind=spec_row", { signal: ctrl.signal, headers: token ? { Authorization: `Bearer ${token}` } : {} }).then((res) => res.json()).then((page: { items?: { id?: string; title?: string; status?: string }[] }) => {
      setParents((page.items ?? []).filter((row) => row.id).map((row) => ({ id: row.id!, title: row.title ?? "", status: row.status })))
    }).catch(() => {})
    return () => ctrl.abort()
  }, [open, client, token])
  if (!open) return null
  const value = (id: string) => kept[`${kind}:${id}`] ?? ""
  const setValue = (id: string, next: string) => setKept((prev) => ({ ...prev, [`${kind}:${id}`]: next }))
  const choose = (next: KindId) => {
    if (next === kind) return
    if (parent && next === "epic") { setNote(`Removed ${parent}: an epic can't be under a spec.`); setParent("") }
    else if (Object.values(kept).some((item) => item.trim())) setNote("Details are kept if you switch back.")
    else setNote("")
    setKind(next)
    setPicking(false)
  }
  const body = () => FIELDS[kind].map((id) => {
    const text = value(id).trim()
    if (!text) return ""
    const heading = HEADINGS[id]
    return heading ? `## ${heading}\n\n${text}` : text
  }).filter(Boolean).join("\n\n")
  const acceptanceLines = () => acceptance.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 12)
  const submit = async () => {
    const nextTitle = (Platform.OS === "web" ? (document.getElementById("composer-title") as HTMLInputElement | null)?.value : title)?.trim() ?? ""
    if (busy || !nextTitle) return
    setBusy(true)
    setError(null)
    try {
      const lines = ACCEPT_KINDS.has(kind) ? acceptanceLines() : []
      const result = await client.postAction({
        action: "file",
        kind: KIND_BODY[kind],
        title: nextTitle,
        ...(kind === "bug" ? { workflow: "bug-fix" } : {}),
        ...(body() ? { body: body() } : {}),
        ...(parent ? { parent } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(lines.length ? { fields: { acceptance: lines.map((text, index) => ({ id: `a${index + 1}`, text })) } } : {}),
      })
      const failed = actionErrorMessage(result)
      if (failed) setError(`Could not file: ${failed}`)
      else onClose()
    } catch (reason) {
      setError(`Could not file: ${reason instanceof Error ? reason.message : "request failed"}`)
    } finally {
      setBusy(false)
    }
  }
  const field = (id: string, label: string) => Platform.OS === "web" ? (
    <label key={id} style={{ display: "block", marginTop: 8 }}>{label}<textarea id={`composer-${id}`} value={value(id)} onChange={(event) => setValue(id, event.target.value)} /></label>
  ) : <TextInput key={id} value={value(id)} onChangeText={(next) => setValue(id, next)} accessibilityLabel={label} />
  return (
    <Dialog open={open} onClose={onClose} title="New card" testID="composer">
      <form data-composer onSubmit={(event) => { event.preventDefault(); void submit() }}>
        {Platform.OS === "web" ? (
          <input id="composer-title" autoFocus aria-label="Title" value={title} placeholder="Title" onChange={(event) => setTitle(event.target.value)} />
        ) : (
          <TextInput nativeID="composer-title" autoFocus value={title} onChangeText={setTitle} accessibilityLabel="Title" />
        )}
        {Platform.OS === "web" ? (
          <select id="composer-kind" aria-label="Kind" value={kind} onChange={(event) => choose(event.target.value as KindId)}>
            {KINDS.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        ) : (
          <View>{KINDS.map((id) => <Pressable key={id} accessibilityRole="button" onPress={() => choose(id)}><Text>{id}</Text></Pressable>)}</View>
        )}
        {FIELDS[kind].map((id) => field(id, id))}
        {ACCEPT_KINDS.has(kind) ? (
          Platform.OS === "web" ? (
            <label style={{ display: "block", marginTop: 8 }}>Must be true when done<textarea id="composer-acceptance" aria-label="Must be true when done" value={acceptance} onChange={(event) => setAcceptance(event.target.value)} /></label>
          ) : <TextInput value={acceptance} onChangeText={setAcceptance} accessibilityLabel="Must be true when done" multiline />
        ) : null}
        {kind === "task" || kind === "bug" ? (
          parent ? <button type="button" aria-label={`Remove parent ${parent}`} onClick={() => setParent("")}>{parent}</button> : (
            <button type="button" className="composer-add" onClick={() => setPicking(true)}>Add parent</button>
          )
        ) : null}
        {picking ? parents.map((row) => (
          <div key={row.id} role="option" onMouseDown={() => { setParent(row.id); setPicking(false); setNote("") }}>{`${row.id} ${row.title}`}</div>
        )) : null}
        {note ? <p>{note}</p> : null}
        {Platform.OS === "web" ? <ComposerFiles onChange={setAttachments} onBusy={setUploading} /> : null}
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit" className="btn btn-accent" disabled={busy || uploading}>Create</button>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </form>
      {Platform.OS === "web" ? null : <Button onPress={() => { void submit() }}>Create</Button>}
    </Dialog>
  )
}
