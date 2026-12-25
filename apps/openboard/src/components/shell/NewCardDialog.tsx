import { useEffect, useState } from "react"
import { Platform, Pressable, Text, TextInput, View } from "react-native"
import { ComposerFiles } from "../../board/composer-files"
import { attachmentSetBlocked, type PendingFile } from "../../board/attach/limits"
import { actionErrorMessage } from "../../board/card-model"
import { Button, Dialog, Field, SegmentedControl } from "../ui"
import { useInstances } from "../../instances/context"
import { useShellMeta } from "./shell-meta"
import {
  HEADINGS, KIND_ROWS, LINE_FIELDS, composerPayload, kindById, parentKindOf, removedParentNote, type KindId, type TaskType,
} from "./composer-payload"

const READ_ONLY = "Read-only: open without --read-only to file."
const web = Platform.OS === "web"
const nativeControl = web ? undefined : { minHeight: 44, minWidth: 44, justifyContent: "center" as const }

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
  const { client, token, active } = useInstances()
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
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([])
  const [installed, setInstalled] = useState<string[]>(["engineering"])
  useEffect(() => { canWrite = write }, [write])
  useEffect(() => { opener = (next) => { setKind(next); setError(null) }; return () => { opener = () => {} } }, [])
  useEffect(() => {
    if (!open) return
    setTitle(""); setKept({}); setParent(""); setNote(""); setError(null); setPicking(false); setPendingFiles([]); setTaskType("Chore")
    const ctrl = new AbortController()
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
    void Promise.all([
      ...["spec_row", "epic"].map((kindName) =>
        fetch(`${active.baseUrl}/api/view/records?kind=${kindName}`, { signal: ctrl.signal, headers }).then((res) => res.ok ? res.json() : null).catch(() => null),
      ),
      client.getBoard({ signal: ctrl.signal }).catch(() => null),
    ]).then((pages) => {
      if (ctrl.signal.aborted) return
      const rows: { id: string; title: string; status?: string }[] = [], seen = new Set<string>()
      const push = (id: string, title: string, status?: string) => {
        if (seen.has(id)) return
        seen.add(id)
        rows.push({ id, title, status })
      }
      for (const page of pages.slice(0, 2)) {
        const items = (page as { items?: { id?: string; title?: string; status?: string }[] } | null)?.items ?? []
        for (const item of items) if (item.id) push(item.id, item.title ?? "", item.status)
      }
      const board = pages[2] as { columns?: { cards?: { id?: string; title?: string; state?: string }[] }[]; offscreen?: { columns?: { cards?: { id?: string; title?: string; state?: string }[] }[] } } | null
      const cards = board ? [...(board.columns ?? []), ...(board.offscreen?.columns ?? [])].flatMap((column) => column.cards ?? []) : []
      for (const card of cards) {
        if (!card.id || !(card.id.startsWith("S-") || card.id.startsWith("E-"))) continue
        push(card.id, card.title ?? "", card.state)
      }
      setParents(rows)
    })
    fetch(`${active.baseUrl}/api/pulse`, { signal: ctrl.signal, headers }).then((res) => res.json()).then((body: { domains?: { name?: string }[] }) => {
      const names = (body.domains ?? []).map((row) => row.name).filter((name): name is string => Boolean(name))
      if (names.length) setInstalled(names)
    }).catch(() => {})
    return () => ctrl.abort()
  }, [open, client, token, active.baseUrl])
  if (!open) return null
  const row = kindById(kind)
  const value = (id: string) => kept[`${kind}:${id}`] ?? ""
  const setValue = (id: string, next: string) => setKept((prev) => ({ ...prev, [`${kind}:${id}`]: next }))
  const parentWord = row.parents[0]
  const choose = (next: KindId) => {
    if (next === kind) return
    const upcoming = kindById(next), held = parentKindOf(parent)
    if (parent && held && !upcoming.parents.includes(held)) {
      setNote(removedParentNote(parent, upcoming.id, held)); setParent("")
    } else setNote(Object.values(kept).some((item) => item.trim()) ? "Details are kept if you switch back." : "")
    setKind(next); setPicking(false)
  }
  const submit = async () => {
    const nextTitle = (web ? (document.getElementById("composer-title") as HTMLInputElement | null)?.value : title)?.trim() ?? ""
    if (busy || !nextTitle || !write) return
    const blocked = attachmentSetBlocked(pendingFiles)
    if (blocked) { setError(`Could not file: ${blocked}`); return }
    setBusy(true); setError(null)
    try {
      const values: Record<string, string> = { title: nextTitle }, lines: Record<string, string[]> = {}
      for (const field of row.fields) {
        if (LINE_FIELDS.has(field)) lines[field] = value(field).split("\n").map((line) => line.trim()).filter(Boolean)
        else values[field] = value(field)
      }
      if (row.accept) lines.done = value("acceptance").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 12)
      const attachments = pendingFiles.filter((item) => item.state === "done" && item.sha256).map((item) => ({ sha256: item.sha256!, name: item.name }))
      const result = await client.postAction({
        action: "file",
        ...composerPayload({
          id: kind, installed, values, lines,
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
  const field = (id: string, label: string) => web ? (
    <Field key={id} label={label}>
      <textarea id={`composer-${id}`} aria-label={label} value={value(id)} onChange={(event) => setValue(id, event.target.value)} disabled={!write} className="ob-field ob-area" />
    </Field>
  ) : <TextInput key={id} value={value(id)} onChangeText={(next) => setValue(id, next)} accessibilityLabel={label} editable={write} />
  const pickParent = (id: string) => { if (!write) return; setParent(id); setPicking(false); setNote("") }
  const parentOptions = parents.filter((item) => parentWord === "epic" ? item.id.startsWith("E-") : item.id.startsWith("S-"))
  const fields = (
    <div className="ob-stack ob-gap-12">
      {web ? (
        <Field label="Title">
          <input id="composer-title" aria-label="Title" value={title} placeholder="Card title" disabled={!write} onChange={(event) => setTitle(event.target.value)} className="ob-field" />
        </Field>
      ) : (
        <TextInput nativeID="composer-title" autoFocus value={title} onChangeText={setTitle} accessibilityLabel="Title" editable={write} />
      )}
      {web ? (
        <Field label="Kind">
          <select id="composer-kind" aria-label="Kind" value={kind} disabled={!write} onChange={(event) => choose(event.target.value as KindId)} className="ob-field">
            {KIND_ROWS.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
          </select>
        </Field>
      ) : (
        <View>{KIND_ROWS.map((item) => <Pressable key={item.id} accessibilityRole="button" disabled={!write} onPress={() => choose(item.id)} style={nativeControl}><Text>{item.id}</Text></Pressable>)}</View>
      )}
      {kind === "task" && row.taskTypes ? (web ? (
        <Field label="Type">
          <SegmentedControl
            accessibilityLabel="Type"
            value={taskType}
            disabled={!write}
            options={row.taskTypes.map((id) => ({ value: id, label: id }))}
            onChange={(next) => setTaskType(next as TaskType)}
          />
        </Field>
      ) : (
        <View>{row.taskTypes.map((id) => <Pressable key={id} accessibilityRole="button" disabled={!write} onPress={() => setTaskType(id)} style={nativeControl}><Text>{id}</Text></Pressable>)}</View>
      )) : null}
      {row.fields.map((id) => field(id, HEADINGS[id] ?? id))}
      {row.accept ? (web ? (
        <Field label="Must be true when done">
          <textarea id="composer-acceptance" aria-label="Must be true when done" value={value("acceptance")} disabled={!write} onChange={(event) => setValue("acceptance", event.target.value)} className="ob-field ob-area" />
        </Field>
      ) : (
        <TextInput value={value("acceptance")} onChangeText={(next) => setValue("acceptance", next)} accessibilityLabel="Must be true when done" multiline editable={write} />
      )) : null}
      {parentWord ? (parent ? (
        web ? (
          <button
            type="button"
            aria-label={`Remove parent ${parent}`}
            disabled={!write}
            onClick={() => setParent("")} className="ob-btn ob-btn-chip"
          >
            {parent} ×
          </button>
        ) : <Pressable accessibilityRole="button" disabled={!write} onPress={() => setParent("")}><Text>{parent}</Text></Pressable>
      ) : (
        web ? (
          <button
            type="button"
            disabled={!write}
            onClick={() => setPicking(true)} className="composer-add ob-btn ob-btn-chip"
          >
            {`+ Add ${parentWord}`}
          </button>
        ) : <Pressable accessibilityRole="button" disabled={!write} onPress={() => setPicking(true)}><Text>{`Add ${parentWord}`}</Text></Pressable>
      )) : null}
      {picking ? (web ? (
        <div
          role="listbox"
          aria-label={`${parentWord}s`} className="ob-list ob-list-sm"
        >
          {parentOptions.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={parent === item.id}
              onMouseDown={(event) => { event.preventDefault(); pickParent(item.id) }}
              onClick={() => pickParent(item.id)}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pickParent(item.id) } }} className="ob-parent-option"
            >
              {`${item.id} ${item.title}`}
            </button>
          ))}
        </div>
      ) : (
        <View>{parentOptions.map((item) => <Pressable key={item.id} accessibilityRole="button" onPress={() => pickParent(item.id)}><Text>{`${item.id} ${item.title}`}</Text></Pressable>)}</View>
      )) : null}
      {note ? (web ? <p className="ob-m0 ob-small ob-muted">{note}</p> : <Text>{note}</Text>) : null}
      {write && web ? <ComposerFiles onChange={setPendingFiles} onBusy={setUploading} /> : null}
      {!write ? (web ? <p role="status" className="ob-m0 ob-soft">{READ_ONLY}</p> : <Text>{READ_ONLY}</Text>) : null}
      {error ? (web ? <p role="alert" className="ob-m0 ob-danger">{error}</p> : <Text>{error}</Text>) : null}
      {web ? (
        <div className="ob-row ob-end ob-gap-8 ob-form-foot">
          <button type="submit" disabled={busy || uploading || !write} className="ob-btn ob-btn-accent ob-btn-lg">Create</button>
        </div>
      ) : (
        <>
          <Button disabled={busy || uploading || !write} onPress={() => { void submit() }}>Create</Button>
          <Button onPress={onClose}>Close</Button>
        </>
      )}
    </div>
  )
  return (
    <Dialog open={open} onClose={onClose} title="New card" testID="composer" focusSelector="#composer-title">
      {web
        ? <form data-composer onSubmit={(event) => { event.preventDefault(); void submit() }}>{fields}</form>
        : <View>{fields}</View>}
    </Dialog>
  )
}
