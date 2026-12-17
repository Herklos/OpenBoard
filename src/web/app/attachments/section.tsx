import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Plus } from "lucide-preact"
import { postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { loadScreen } from "../states.tsx"
import { attachLabel, CAP, formatBytes, IMAGE, liveCount, type AttachItem } from "./state.ts"
import { AttachChip, FileButton, RemoveButton, saveAttachment } from "./chip.tsx"
import { authed, useBlob, useSurfaceFiles, useUploads } from "./upload.ts"

export type SavedAttachment = { sha256: string; name: string; type: string; bytes: number }

const detach = (id: string, sha256: string) => { void authed("/api/action", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "detach", id, sha256 }) }).catch(() => {}) }

function Thumb(props: { item: AttachItem; readOnly: boolean; onOpen: () => void; onRemove: () => void }) {
  const url = useBlob(props.item.sha256 ?? "")
  return h("div", { class: "att-c", role: "listitem" },
    h("button", { type: "button", class: "att-th", "aria-label": `Open ${props.item.name}, ${formatBytes(props.item.size)}`, onClick: props.onOpen }, h("img", { src: url || props.item.preview, alt: "" })),
    props.readOnly ? null : h(RemoveButton, { name: props.item.name, onClick: props.onRemove }))
}

const Lightbox = loadScreen(() => import("./lightbox.tsx"), "quiet")

export function AttachSection(props: { id: string; saved: SavedAttachment[]; readOnly: boolean }) {
  const uploads = useUploads()
  const host = useRef<HTMLElement>(null)
  const [gone, setGone] = useState<{ sha: string; row: SavedAttachment } | null>(null)
  const [hidden, setHidden] = useState<string[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [note, setNote] = useState("")
  const posted = useRef(new Set<string>())
  const timer = useRef(0)
  const goneRef = useRef(gone)
  goneRef.current = gone
  useSurfaceFiles(host, props.readOnly, uploads.addFiles, () => document.getElementById("drawer-ro")?.focus())
  useEffect(() => {
    for (const item of uploads.items) {
      if (item.s !== "done" || !item.sha256 || posted.current.has(item.sha256)) continue
      posted.current.add(item.sha256)
      void postAction({ action: "attach", id: props.id, files: [{ sha256: item.sha256, name: item.name }] })
    }
  }, [uploads.items, props.id])
  useEffect(() => () => {
    if (!timer.current) return
    window.clearTimeout(timer.current)
    if (goneRef.current) detach(props.id, goneRef.current.sha)
  }, [props.id])
  const saved = props.saved.filter((row) => !hidden.includes(row.sha256))
  const all: AttachItem[] = [
    ...saved.map((row) => ({ key: row.sha256, name: row.name, size: row.bytes, type: row.type, s: "done" as const, p: 100, sha256: row.sha256 })),
    ...uploads.items.filter((item) => item.s !== "done" || !item.sha256 || !props.saved.some((row) => row.sha256 === item.sha256)),
  ]
  const images = all.filter((item) => item.s === "done" && IMAGE.test(item.type))
  const count = liveCount(all)
  const label = attachLabel(all, "Add")
  const restore = (row: SavedAttachment) => { window.clearTimeout(timer.current); timer.current = 0; setGone(null); setHidden((curr) => curr.filter((sha) => sha !== row.sha256)); setNote(`${row.name} restored`) }
  const removeSaved = (row: SavedAttachment) => {
    if (timer.current) window.clearTimeout(timer.current)
    setGone({ sha: row.sha256, row })
    setNote(`${row.name} removed, undo available`)
    setHidden((curr) => curr.includes(row.sha256) ? curr : [...curr, row.sha256])
    timer.current = window.setTimeout(() => { timer.current = 0; setGone(null); detach(props.id, row.sha256) }, 8000)
    toast(`Removed ${row.name}`, () => restore(row))
  }
  const dropSaved = (key: string) => { const row = props.saved.find((item) => item.sha256 === key); if (row) removeSaved(row); else uploads.remove(key) }
  if (props.readOnly && !all.length) return h("section", { ref: host, hidden: true, "data-drop": `Drop to attach to ${props.id}` })
  return h("section", {
    class: "drawer-section", "aria-label": "Attachments", "data-drop": `Drop to attach to ${props.id}`, ref: host, onKeyDown: (event: KeyboardEvent) => {
      if (props.readOnly) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if ((event.key === "Delete" || event.key === "Backspace") && target?.closest(".att-th, .att-i")) {
        event.preventDefault()
        target.closest(".att-c, .att-i")?.querySelector<HTMLButtonElement>(".att-x")?.click()
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "z" && gone && target && target.tagName !== "INPUT" && target.tagName !== "TEXTAREA") { event.preventDefault(); restore(gone.row) }
    },
  },
  h("div", { class: "section-head" }, h("h3", null, "Attachments", count ? h("span", { class: "att-z" }, ` ${count}`) : null), props.readOnly ? null : h(FileButton, { label: label.text, disabled: label.disabled, describedBy: "drawer-limit", icon: Plus, onFiles: uploads.addFiles })),
  h("span", { class: "clip", id: "drawer-limit" }, CAP),
  all.length ? h("div", { class: "att", role: "list", "aria-label": "Attachments" },
    images.length ? h("div", { class: "att-g", role: "none" }, images.map((item, index) => h(Thumb, { key: item.key, item, readOnly: props.readOnly, onOpen: () => setOpen(index), onRemove: () => dropSaved(item.sha256 ?? item.key) }))) : null,
    all.filter((item) => !images.includes(item)).map((item) => h(AttachChip, { key: item.key, item, list: true, readOnly: props.readOnly, onRemove: dropSaved, onRetry: uploads.retry, onOpen: (key: string) => { const row = all.find((entry) => entry.key === key); if (row?.sha256) void saveAttachment(row.sha256, row.name) } }))) : h("p", { class: "hint" }, "No files yet.", h("span", { class: "att-more" }, " Drop or paste them here, or use Add.")),
  h("p", { class: "clip", "aria-live": "polite" }, note || uploads.note),
  open !== null && images[open] ? h(Lightbox, { items: images, index: open, onIndex: setOpen, onClose: () => setOpen(null) }) : null)
}
