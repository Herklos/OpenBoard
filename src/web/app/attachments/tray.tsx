import { useEffect, useRef } from "preact/hooks"
import { Paperclip } from "lucide-preact"
import { attachHint, attachLabel, type AttachItem } from "./state.ts"
import { AttachChip } from "./chip.tsx"
import { useSurfaceFiles, useUploads } from "./upload.ts"

export function AttachTray(props: { readOnly: boolean; onItems: (items: AttachItem[]) => void }) {
  const { items, note, addFiles, remove, retry } = useUploads()
  const host = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const label = attachLabel(items)
  const hint = attachHint(items)
  const onItems = useRef(props.onItems)
  onItems.current = props.onItems
  useEffect(() => { onItems.current(items) }, [items])
  useSurfaceFiles(host, props.readOnly, "Drop to attach", addFiles, () => document.getElementById("composer-ro")?.focus())
  return (
    <div class="att" ref={host} role="group" aria-label="Attachments">
      <button type="button" class="chip" data-attach-open aria-disabled={props.readOnly || label.disabled ? "true" : undefined} aria-describedby={props.readOnly ? "att-limit composer-ro" : "att-limit"} onClick={() => { if (props.readOnly || label.disabled) return; input.current?.click() }}><Paperclip size={14} aria-hidden="true" />{label.text}</button>
      <span class="clip" id="att-limit">Up to 10 files, 10 MB each</span>
      {items.length || props.readOnly ? null : <span class="att-z">or paste an image</span>}
      {items.map((item) => <AttachChip key={item.key} item={item} readOnly={props.readOnly} onRemove={remove} onRetry={retry} />)}
      <input ref={input} data-attach type="file" multiple hidden tabIndex={-1} aria-hidden="true" onChange={(event) => { const list = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ""; addFiles(list); (host.current?.querySelector("[data-attach-open]") as HTMLButtonElement | null)?.focus() }} />
      <p class="clip" id="composer-live" aria-live="polite">{note || hint}</p>
    </div>
  )
}
