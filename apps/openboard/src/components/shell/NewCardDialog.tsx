import { useEffect, useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import { ComposerFiles } from "../../board/attachments"
import { actionErrorMessage } from "../../board/card-model"
import { Button, Dialog } from "../ui"
import { useInstances } from "../../instances/context"
import { useShellMeta } from "./shell-meta"
import { KIND_ROWS, composerPayload, kindById, type KindId, type TaskType } from "./composer-payload"

const HEADINGS: Record<string, string> = {
  why: "Why", whyNow: "Why now", doneWhen: "Done when", steps: "Repro",
  expected: "Expected", actual: "Actual", context: "Context", options: "Options", problem: "Problem",
}
const LINE_FIELDS = new Set(["options"])
const READ_ONLY = "Read-only link: filing needs a page opened without --read-only."

let opener: (kind: KindId) => void = () => {}
let askOpen: () => void = () => {}
let canWrite = false
export function bindNewOpen(fn: () => void) { askOpen = fn; return () => { askOpen = () => {} } }
export function openComposer(kind: KindId = "task") {
  if (!canWrite) return
  opener(kind)
  askOpen()
}

export function NewCardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { client, token } = useInstances()
  const { write } = useShellMeta()
  const [title, setTitle] = useState("")
  const [kind, setKind] = useState<KindId>("task")
  const [taskType, setTaskType] = useState<TaskType>("Chore")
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
  const [installed, setInstalled] = useState<string[]>(["engineering"])
  useEffect(() => { canWrite = write }, [write])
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
    setTaskType("Chore")
    const ctrl = new AbortController()
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
    fetch("/api/view/records?kind=spec_row", { signal: ctrl.signal, headers }).then((res) => res.json()).then((page: { items?: { id?: string; title?: string; status?: string }[] }) => {
      setParents((page.items ?? []).filter((row) => row.id).map((row) => ({ id: row.id!, title: row.title ?? "", status: row.status })))
    }).catch(() => {})
    fetch("/api/pulse", { signal: ctrl.signal, headers }).then((res) => res.json()).then((body: { domains?: { name?: string }[] }) => {
      const names = (body.domains ?? []).map((row) => row.name).filter((name): name is string => Boolean(name))
      if (names.length) setInstalled(names)
    }).catch(() => {})
    return () => ctrl.abort()
  }, [open, client, token])
  if (!open) return null
  const row = kindById(kind)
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
  const submit = async () => {
    const nextTitle = (Platform.OS === "web" ? (document.getElementById("composer-title") as HTMLInputElement | null)?.value : title)?.trim() ?? ""
    if (busy || !nextTitle || !write) return
    setBusy(true)
    setError(null)
    try {
      const values: Record<string, string> = { title: nextTitle }
      const lines: Record<string, string[]> = {}
      for (const field of row.fields) {
        if (LINE_FIELDS.has(field)) lines[field] = value(field).split("\n").map((line) => line.trim()).filter(Boolean)
        else values[field] = value(field)
      }
      if (row.accept) lines.done = acceptance.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 12)
      const result = await client.postAction({
        action: "file",
        ...composerPayload({
          id: kind,
          installed,
          values,
          lines,
          taskType: kind === "task" ? taskType : undefined,
          parent: parent || undefined,
          attachments: attachments.length ? attachments : undefined,
        }),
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
    <label key={id} style={{ display: "block", marginTop: 8 }}>{label}<textarea id={`composer-${id}`} value={value(id)} onChange={(event) => setValue(id, event.target.value)} disabled={!write} /></label>
  ) : <TextInput key={id} value={value(id)} onChangeText={(next) => setValue(id, next)} accessibilityLabel={label} editable={write} />
  return (
    <Dialog open={open} onClose={onClose} title="New card" testID="composer">
      <form data-composer onSubmit={(event) => { event.preventDefault(); void submit() }}>
        {Platform.OS === "web" ? (
          <input id="composer-title" autoFocus aria-label="Title" value={title} placeholder="Title" disabled={!write} onChange={(event) => setTitle(event.target.value)} />
        ) : (
          <TextInput nativeID="composer-title" autoFocus value={title} onChangeText={setTitle} accessibilityLabel="Title" editable={write} />
        )}
        {Platform.OS === "web" ? (
          <select id="composer-kind" aria-label="Kind" value={kind} disabled={!write} onChange={(event) => choose(event.target.value as KindId)}>
            {KIND_ROWS.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
          </select>
        ) : (
          <View>{KIND_ROWS.map((item) => <Pressable key={item.id} accessibilityRole="button" disabled={!write} onPress={() => choose(item.id)}><Text>{item.id}</Text></Pressable>)}</View>
        )}
        {kind === "task" && row.taskTypes ? (
          Platform.OS === "web" ? (
            <div className="segmented" role="group" aria-label="Type">
              {row.taskTypes.map((id) => (
                <button key={id} type="button" aria-pressed={taskType === id} disabled={!write} onClick={() => setTaskType(id)}>{id}</button>
              ))}
            </div>
          ) : (
            <View>{row.taskTypes.map((id) => <Pressable key={id} accessibilityRole="button" disabled={!write} onPress={() => setTaskType(id)}><Text>{id}</Text></Pressable>)}</View>
          )
        ) : null}
        {row.fields.map((id) => field(id, HEADINGS[id] ?? id))}
        {row.accept ? (
          Platform.OS === "web" ? (
            <label style={{ display: "block", marginTop: 8 }}>Must be true when done<textarea id="composer-acceptance" aria-label="Must be true when done" value={acceptance} disabled={!write} onChange={(event) => setAcceptance(event.target.value)} /></label>
          ) : <TextInput value={acceptance} onChangeText={setAcceptance} accessibilityLabel="Must be true when done" multiline editable={write} />
        ) : null}
        {kind === "task" || kind === "bug" ? (
          parent ? <button type="button" aria-label={`Remove parent ${parent}`} disabled={!write} onClick={() => setParent("")}>{parent}</button> : (
            <button type="button" className="composer-add" disabled={!write} onClick={() => setPicking(true)}>Add parent</button>
          )
        ) : null}
        {picking ? parents.map((item) => (
          <div key={item.id} role="option" onMouseDown={() => { if (!write) return; setParent(item.id); setPicking(false); setNote("") }}>{`${item.id} ${item.title}`}</div>
        )) : null}
        {note ? <p>{note}</p> : null}
        {write && Platform.OS === "web" ? <ComposerFiles onChange={setAttachments} onBusy={setUploading} /> : null}
        {!write ? <p role="status">{READ_ONLY}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit" className="btn btn-accent" disabled={busy || uploading || !write}>Create</button>
        <button type="button" className="btn" onClick={onClose}>Close</button>
      </form>
      {Platform.OS === "web" ? null : <Button disabled={!write} onPress={() => { void submit() }}>Create</Button>}
    </Dialog>
  )
}
