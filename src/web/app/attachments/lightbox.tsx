import { h } from "preact"
import { useEffect } from "preact/hooks"
import { ChevronRight, ImageOff } from "lucide-preact"
import { Dialog } from "../ui/dialog.tsx"
import { formatBytes, type AttachItem } from "./state.ts"
import { captionText } from "./lines.ts"
import { saveAttachment } from "./chip.tsx"
import { useBlob } from "./upload.ts"
import { isHeicName, lightboxCaption } from "./heic/text.ts"
import { useHeicView } from "./heic/view.ts"

export default function Lightbox(props: { items: AttachItem[]; index: number; ordinals?: Map<string, number>; onIndex: (n: number) => void; onClose: () => void }) {
  const item = props.items[props.index]!
  const heic = isHeicName(item.name)
  const view = useHeicView(heic ? item.sha256 ?? "" : "")
  const url = useBlob(heic ? "" : item.sha256 ?? "")
  const n = props.index + 1
  const total = props.items.length
  const go = (index: number) => { if (index >= 0 && index < total) props.onIndex(index) }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); props.onClose(); return }
      const index = event.key === "ArrowRight" ? props.index + 1 : event.key === "ArrowLeft" ? props.index - 1 : event.key === "Home" ? 0 : event.key === "End" ? total - 1 : -2
      if (index < -1) return
      event.preventDefault()
      go(index)
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  })
  const stepBtn = (label: string, dir: number, mark?: string) => h("button", { type: "button", class: "btn btn-icon", "aria-label": label, "aria-disabled": (dir < 0 ? n <= 1 : n >= total) ? "true" : undefined, ...(mark ? { "data-lb-next": true } : {}), onClick: () => go(props.index + dir) }, dir < 0 ? "‹" : h(ChevronRight, { size: 16, "aria-hidden": true }))
  const line = captionText(item, item.session ? props.ordinals?.get(item.session) : undefined)
  const purpose = line.split(" · ")[0] ?? line
  const rest = line.slice(purpose.length)
  const copy = heic ? lightboxCaption(item.name, item.size, view.state) : undefined
  const src = heic ? view.url : url || item.preview
  return h(Dialog, { title: item.name, bare: true, initialFocus: total > 1 ? "[data-lb-next]" : "[data-lb-close]", onClose: props.onClose, children: [
    h("p", { class: "att-z" }, `${formatBytes(item.size)} · ${n} of ${total}`),
    h("figure", null,
      heic && view.state === "none"
        ? h("div", { class: "att-fallback" }, h(ImageOff, { size: 24, "aria-hidden": true }), h("h3", null, copy?.heading), h("p", null, copy?.body), h("button", { type: "button", class: "btn btn-accent", onClick: () => { if (item.sha256) void saveAttachment(item.sha256, item.name) } }, copy?.download))
        : h("img", { class: "lb", src, alt: copy?.alt ?? item.name }),
      h("figcaption", { class: "lb-cap" }, h("b", null, purpose), rest, item.note ? h("p", { class: "att-note", dir: "auto" }, item.note) : null, copy?.line ? h("p", { class: "meta" }, copy.line, copy.download && view.state === "preview" ? [" · ", h("button", { type: "button", class: "lb-link", onClick: () => { if (item.sha256) void saveAttachment(item.sha256, item.name) } }, copy.download)] : null) : null)),
    h("div", { class: "composer-actions" },
      h("button", { type: "button", class: "btn", "data-lb-close": true, "aria-label": "Close", onClick: props.onClose }, "Close"),
      stepBtn("Previous image", -1),
      stepBtn("Next image", 1, "1"),
      h("button", { type: "button", class: "btn", onClick: () => { if (item.sha256) void saveAttachment(item.sha256, item.name) } }, "Download")),
  ] })
}
