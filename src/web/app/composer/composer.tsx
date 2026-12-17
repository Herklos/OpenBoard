import { useEffect, useRef, useState } from "preact/hooks"
import { boardCards, composerParent, composerSeed, domainName, domains, getJson, panel, postAction, routeKey, writeMode } from "../data.ts"
import { afterFile } from "../model.ts"
import { readOnlyReason } from "../../text.ts"
import { Button } from "../ui/button.tsx"
import { Dialog } from "../ui/dialog.tsx"
import { toast } from "../ui/toast.tsx"
import { ComposerFields } from "./form.tsx"
import { keptNote, kindById, kindGroups, removedNote, resolveDomain, taskTypeFor, type FieldDef } from "./kinds.ts"
import { ParentPicker } from "./parent.tsx"
import { composerPayload } from "./payload.ts"
import { attachHint, fileBlocked, payloadAttachments } from "../attachments/state.ts"
import { AttachTray } from "../attachments/tray.tsx"
import { useUploads } from "../attachments/upload.ts"

const KIND_KEY = "openboard-kind"

function storedKind(): string {
  try { return sessionStorage.getItem(KIND_KEY) ?? "" } catch { return "" }
}

export function defaultKind(): string {
  const saved = storedKind()
  const listed = kindGroups(domains.value, domainName.value).flatMap((group) => group.rows.map((row) => row.id))
  if (saved === "spec_row" && listed.includes("spec")) return "spec"
  const key = routeKey.value
  const preset = key === "board" ? "task" : key === "board:roadmap" ? "epic" : key === "product:decisions" ? "decision" : (key === "product:signals" || key === "product:context") ? "idea" : ""
  if (preset && listed.includes(preset)) return preset
  if (saved && listed.includes(saved)) return saved
  if (listed.includes("spec")) return "spec"
  return listed[0] || "task"
}

function filled(field: FieldDef, values: Record<string, string>, lines: Record<string, string[]>, taskType: string): boolean {
  if (field.type === "segment") return taskType !== (field.def || "Chore")
  if (field.type === "lines") return (lines[field.id] ?? []).some((line) => line.trim())
  return Boolean((values[field.id] ?? "").trim())
}

export function Composer({ onClose }: { onClose: () => void }) {
  const [kindId, setKindId] = useState(defaultKind())
  const [values, setValues] = useState<Record<string, string>>({ title: composerSeed.value })
  const [lines, setLines] = useState<Record<string, string[]>>({})
  const valuesRef = useRef(values)
  const linesRef = useRef(lines)
  valuesRef.current = values
  linesRef.current = lines
  const [openLines, setOpenLines] = useState<Record<string, boolean>>({})
  const [taskType, setTaskType] = useState("Chore")
  const [parent, setParent] = useState(composerParent.value)
  const [notes, setNotes] = useState<string[]>([])
  const [titleError, setTitleError] = useState(false)
  const [server, setServer] = useState("")
  const [pending, setPending] = useState(false)
  const [picker, setPicker] = useState(false)
  const uploads = useUploads()
  const [known, setKnown] = useState<{ id: string; title: string; state?: string }[]>([])
  const row = kindById(kindId)
  const groups = kindGroups(domains.value, domainName.value)
  const cards = [...boardCards.value, ...known.filter((card) => !boardCards.value.some((row) => row.id === card.id))]
  const parentCard = cards.find((card) => card.id === parent)
  const shownType = taskTypeFor(taskType, parent)
  const approved = Boolean(parent && known.some((card) => card.id === parent && card.state === "Approved"))
  const installed = domains.value.map((domain) => domain.name)
  const domain = resolveDomain(row, installed) ?? row.domain
  const domainTitle = domains.value.find((item) => item.name === domain)?.title ?? domain
  const warn = row.id === "task" && shownType === "Feature" && !approved
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "")
  const write = writeMode.value
  const name = row.label.toLowerCase()
  useEffect(() => {
    let stop = false
    void Promise.all(["spec_row", "epic"].map((kind) => getJson(`/api/view/records?kind=${kind}`).catch(() => null))).then((pages) => {
      if (stop) return
      const rows: { id: string; title: string; state?: string }[] = []
      for (const page of pages) {
        const items = (page as { items?: { id?: string; title?: string; status?: string }[] } | null)?.items ?? []
        for (const item of items) if (item.id) rows.push({ id: item.id, title: item.title ?? "", ...(item.status === "approved" ? { state: "Approved" } : {}) })
      }
      setKnown(rows)
    })
    return () => { stop = true }
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void submit() }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })
  const choose = (next: string) => {
    if (next === kindId) return
    const prev = kindById(kindId)
    const upcoming = kindById(next)
    const nextNotes: string[] = []
    const held = parent.startsWith("E-") ? "epic" : parent.startsWith("S-") ? "spec" : ""
    if (parent && !upcoming.parents.includes(held)) {
      nextNotes.push(removedNote(parent, upcoming.label.toLowerCase(), held))
      setParent("")
    }
    const parked = prev.fields.filter((field) => field.id !== "title" && filled(field, valuesRef.current, linesRef.current, shownType) && !upcoming.fields.some((other) => other.id === field.id)).map((field) => field.short || field.label)
    if (parked.length) nextNotes.push(keptNote(parked))
    setNotes(nextNotes)
    setKindId(next)
    setPicker(false)
  }
  const takeParent = (id: string) => {
    setParent(id)
    if (row.id === "task") setTaskType(taskTypeFor(taskType, id))
    setPicker(false)
  }
  const submit = async () => {
    const title = (values.title ?? "").trim()
    if (!title) {
      setTitleError(true)
      document.getElementById("composer-title")?.focus()
      return
    }
    if (pending || !write) return
    if (fileBlocked(uploads.items)) {
      const live = document.getElementById("composer-live")
      if (live) live.textContent = document.getElementById("composer-hint")?.textContent ?? ""
      return
    }
    setPending(true)
    setServer("")
    const res = await postAction({ action: "file", ...composerPayload({ id: kindId, installed, values, lines, taskType: shownType, parent: parent || undefined, attachments: payloadAttachments(uploads.items) }) })
    setPending(false)
    if (res.status !== 202) { setServer(res.outcome); return }
    try { sessionStorage.setItem(KIND_KEY, kindId) } catch { /* ignore */ }
    composerSeed.value = ""
    composerParent.value = ""
    toast(`Filed ${row.label}`)
    afterFile(res, toast)
    panel.value = ""
    onClose()
  }
  const word = row.parents[0]
  return (
    <Dialog title={`New ${name}`} bare initialFocus="#composer-title" onClose={onClose}>
      <form data-composer aria-busy={pending ? "true" : undefined} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <div class="composer-top">
          <label class="clip" for="composer-kind">Kind</label>
          <select id="composer-kind" aria-label="Kind" value={kindId} onChange={(event) => choose(event.currentTarget.value)}>
            {groups.map((group) => (
              <optgroup label={group.title} key={group.title}>
                {group.rows.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}
              </optgroup>
            ))}
          </select>
          <div class="composer-notes" role="status">{notes.map((note) => <p key={note}>{note}</p>)}</div>
          <p class="meta">
            <span>in {domainTitle}</span>
            {parent ? (
              <span class="composer-chip">under {parent} {parentCard?.title ?? ""} <button type="button" aria-label={`Remove parent ${parent}`} onClick={() => setParent("")}>×</button></span>
            ) : word ? (
              <button type="button" id="composer-add" class="composer-add" aria-expanded={picker ? "true" : "false"} aria-controls="composer-pick" onClick={() => setPicker(true)}>+ Add {word}</button>
            ) : null}
          </p>
          {picker && word ? <ParentPicker word={word} prefix={word === "epic" ? "E-" : "S-"} cards={cards} onPick={takeParent} onClose={() => { setPicker(false); document.getElementById("composer-add")?.focus() }} /> : null}
        </div>
        <ComposerFields
          fields={row.fields}
          values={values}
          lines={lines}
          open={openLines}
          taskType={shownType}
          titleError={titleError}
          warn={warn}
          onValue={(id, value) => { const next = { ...valuesRef.current, [id]: value }; valuesRef.current = next; setValues(next); if (id === "title") setTitleError(false) }}
          onType={setTaskType}
          onLines={(id, next) => { const stored = { ...linesRef.current, [id]: next }; linesRef.current = stored; setLines(stored) }}
          onOpen={(id, open) => setOpenLines({ ...openLines, [id]: open })}
          onPick={() => setPicker(true)}
          onSpec={() => choose("spec")}
        />
        <AttachTray readOnly={!write} uploads={uploads} />
        <div class="composer-foot">
          <p class="hint" id="composer-hint">{attachHint(uploads.items) || row.hint}</p>
          {server ? <div class="composer-bar bad" role="alert"><p>Could not file: {server}</p></div> : null}
          {!write ? <p class="composer-bar ro" id="composer-ro">This link is read-only. Open the write link from openboard web to file.</p> : null}
          <div class="composer-actions">
            <span class="composer-keys">{mac ? "⌘↵" : "Ctrl+↵"} to file · Esc to cancel</span>
            <Button label="Cancel" onClick={onClose} />
            <button type="submit" class="btn btn-accent" disabled={pending || !write || fileBlocked(uploads.items)} aria-keyshortcuts="Meta+Enter Control+Enter" aria-describedby={fileBlocked(uploads.items) ? "composer-hint" : write ? "composer-hint" : "composer-hint composer-ro"}>{pending ? "Filing…" : `File ${name}`}</button>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
