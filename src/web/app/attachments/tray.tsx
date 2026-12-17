import { h } from "preact"
import { useRef } from "preact/hooks"
import { Paperclip } from "lucide-preact"
import { useCap } from "../storage/mode.ts"
import { attachHint, attachLabel } from "./state.ts"
import { AttachChip, FileButton } from "./chip.tsx"
import { useSurfaceFiles, type Uploads } from "./upload.ts"

export function AttachTray(props: { readOnly: boolean; uploads: Uploads }) {
  const { items, note, addFiles, remove, retry } = props.uploads
  const host = useRef<HTMLDivElement>(null)
  useSurfaceFiles(host, props.readOnly, addFiles, () => document.getElementById("composer-ro")?.focus())
  const label = attachLabel(items)
  const cap = useCap()
  return h("div", { class: "att", ref: host, "data-drop": "Drop to attach", role: "group", "aria-label": "Attachments" },
    h(FileButton, { label: label.text, disabled: props.readOnly || label.disabled, describedBy: props.readOnly ? "att-limit composer-ro" : "att-limit", icon: Paperclip, onFiles: addFiles }),
    h("span", { class: "clip", id: "att-limit" }, cap),
    items.length || props.readOnly ? null : h("span", { class: "att-z" }, "or paste an image"),
    items.map((item) => h(AttachChip, { key: item.key, item, readOnly: props.readOnly, onRemove: remove, onRetry: retry })),
    h("p", { class: "clip", id: "composer-live", "aria-live": "polite" }, note || attachHint(items)))
}
