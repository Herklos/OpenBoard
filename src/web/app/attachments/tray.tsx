import { h } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { Paperclip } from "lucide-preact"
import { attachHint, attachLabel, type AttachItem } from "./state.ts"
import { AttachChip, FileButton } from "./chip.tsx"
import { useSurfaceFiles, useUploads } from "./upload.ts"

export function AttachTray(props: { readOnly: boolean; onItems: (items: AttachItem[]) => void }) {
  const { items, note, addFiles, remove, retry } = useUploads()
  const host = useRef<HTMLDivElement>(null)
  const onItems = useRef(props.onItems)
  onItems.current = props.onItems
  useEffect(() => { onItems.current(items) }, [items])
  useSurfaceFiles(host, props.readOnly, "Drop to attach", addFiles, () => document.getElementById("composer-ro")?.focus())
  const label = attachLabel(items)
  return h("div", { class: "att", ref: host, role: "group", "aria-label": "Attachments" },
    h(FileButton, { label: label.text, disabled: props.readOnly || label.disabled, describedBy: props.readOnly ? "att-limit composer-ro" : "att-limit", icon: Paperclip, onFiles: addFiles }),
    h("span", { class: "clip", id: "att-limit" }, "Up to 10 files, 10 MB each"),
    items.length || props.readOnly ? null : h("span", { class: "att-z" }, "or paste an image"),
    items.map((item) => h(AttachChip, { key: item.key, item, readOnly: props.readOnly, onRemove: remove, onRetry: retry })),
    h("p", { class: "clip", id: "composer-live", "aria-live": "polite" }, note || attachHint(items)))
}
