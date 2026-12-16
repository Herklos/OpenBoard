import { useEffect, useState } from "preact/hooks"
import { composerParent, composerSeed, domainName, domains, panel, postAction, routeKey } from "./data.ts"
import { afterFile, fileKindLabel, filePayload } from "./model.ts"
import { toast } from "./ui/toast.tsx"
import { composerKindLabel } from "../text.ts"
import { Button } from "./ui/button.tsx"
import { Dialog } from "./ui/dialog.tsx"
import { Field } from "./ui/field.tsx"

const KINDS = ["task", "spec_row", "epic", "decision", "bug", "idea"]
const KIND_KEY = "openboard-kind"

function storedKind(): string {
  try { return sessionStorage.getItem(KIND_KEY) ?? "" } catch { return "" }
}

export function defaultKind(): string {
  const key = routeKey.value
  if (key === "board") return "task"
  if (key === "board:roadmap") return "epic"
  if (key === "product:decisions") return "decision"
  if (key === "product:signals" || key === "product:context") return "idea"
  const domain = domains.value.find((row) => row.name === domainName.value)
  const saved = storedKind()
  if (saved && KINDS.includes(saved)) return saved
  if (domains.value.some((row) => row.name === "engineering")) return "spec_row"
  return domain?.defaultNew || "task"
}

export function Composer({ onClose }: { onClose: () => void }) {
  const [kind, setKind] = useState(defaultKind())
  const [title, setTitle] = useState(composerSeed.value)
  const [body, setBody] = useState("")
  const [parent, setParent] = useState(composerParent.value)
  const domain = domains.value.find((row) => row.name === domainName.value)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); submit() }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  })
  const submit = () => {
    if (!title.trim()) return
    try { sessionStorage.setItem(KIND_KEY, kind) } catch { /* ignore */ }
    void postAction(filePayload({ kind, title: title.trim(), body, domain: domain?.name, parent: parent || undefined })).then((res) => afterFile(res, toast))
    composerSeed.value = ""
    panel.value = ""
    onClose()
  }
  return (
    <Dialog title={`New ${composerKindLabel(kind).toLowerCase()}`} bare onClose={onClose}>
      <form data-composer onSubmit={(event) => { event.preventDefault(); submit() }}>
        <label class="field">Kind
          <select aria-label="Kind" value={kind} onChange={(event) => setKind(event.currentTarget.value)}>
            {KINDS.map((item) => <option value={item}>{composerKindLabel(item)}</option>)}
          </select>
        </label>
        <p class="meta">in {domain?.title ?? "this board"}{parent ? ` · under ${parent}` : ""} {parent ? <button type="button" aria-label="Remove parent" title="Remove parent" onClick={() => setParent("")}>✕</button> : null}</p>
        <Field label="Title" value={title} onChange={setTitle} />
        <Field label="What and why" value={body} multiline hint="The planner fills the structured fields." onChange={setBody} />
        <div class="actions">
          <Button label="Cancel" onClick={onClose} />
          <Button label={fileKindLabel(kind)} variant="accent" onClick={submit} />
        </div>
      </form>
    </Dialog>
  )
}
