import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Bot, ImageOff, MessageSquare, Plus } from "lucide-preact"
import { postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { loadScreen } from "../states.tsx"
import { authorLabel, attachmentGroups, liveLine, sessionPhrase } from "./lines.ts"
import { heicUploadNote, isHeicName, isShot, tileLabel } from "./heic/text.ts"
import { useHeicView } from "./heic/view.ts"
import { useCap } from "../storage/mode.ts"
import { attachLabel, formatBytes, liveCount, type AttachItem } from "./state.ts"
import { AttachChip, FileButton, RemoveButton, saveAttachment } from "./chip.tsx"
import { authed, useBlob, useSurfaceFiles, useUploads } from "./upload.ts"

export type SavedAttachment = { sha256: string; name: string; type: string; bytes: number; purpose?: string; role?: string; session?: string; model?: string; note?: string; at?: string }

const detach = (id: string, sha256: string) => { void authed("/api/action", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "detach", id, sha256 }) }).catch(() => {}) }

function Thumb(props: { item: AttachItem; readOnly: boolean; noRemove: boolean; sessionText: string; onOpen: () => void; onRemove: () => void; onNoPreview?: () => void }) {
  const heic = isHeicName(props.item.name)
  const view = useHeicView(heic ? props.item.sha256 ?? "" : "")
  const url = useBlob(heic ? "" : props.item.sha256 ?? "")
  const item = props.item
  const sr = item.role ? `, by ${item.role}${props.sessionText ? `, ${props.sessionText}` : ""}` : ", added by you"
  const note = item.note ? `. Note: ${item.note}` : ""
  useEffect(() => { if (heic && view.state === "none") props.onNoPreview?.() }, [heic, view.state])
  const label = heic ? `${tileLabel(item.name, item.size, view.state, sr)}${note}` : `${item.name}${sr}${note}`
  const src = heic ? (view.state === "preview" || view.state === "original" ? view.url : "") : url || item.preview
  const by = h("span", { class: "att-by", "aria-hidden": "true" }, item.role ? h(Bot, { size: 12, "aria-hidden": "true" }) : null, item.role || "you", item.note ? h(MessageSquare, { size: 12, "aria-hidden": "true" }) : null)
  return h("div", { class: "att-c", role: "listitem" },
    h("button", { type: "button", class: heic && view.state === "none" ? "att-th att-nopv" : "att-th", "aria-label": label, onClick: props.onOpen },
      src ? h("img", { src, alt: "" }) : null,
      heic && (view.state === "preview" || view.state === "original") ? h("span", { class: "att-badge", "aria-hidden": "true" }, "HEIC") : null,
      heic && view.state === "none" ? h("span", { class: "att-miss", "aria-hidden": "true" }, h(ImageOff, { size: 16, "aria-hidden": "true" }), h("b", null, "HEIC photo"), " ", h("span", { class: "meta" }, formatBytes(item.size))) : null,
      heic ? null : by),
    heic ? by : null,
    props.readOnly || props.noRemove ? null : h(RemoveButton, { name: item.name, onClick: props.onRemove }))
}

const Lightbox = loadScreen(() => import("./lightbox.tsx"), "quiet")

export function AttachSection(props: { id: string; saved: SavedAttachment[]; readOnly: boolean; noRemove?: boolean; ordinals?: Map<string, number> }) {
  const uploads = useUploads()
  const host = useRef<HTMLElement>(null)
  const [gone, setGone] = useState<{ sha: string; row: SavedAttachment } | null>(null)
  const [hidden, setHidden] = useState<string[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [note, setNote] = useState("")
  const [heard, setHeard] = useState("")
  const seen = useRef<Set<string> | null>(null)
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
  useEffect(() => {
    const shas = props.saved.map((row) => row.sha256)
    if (!seen.current) { seen.current = new Set(shas); return }
    const fresh = props.saved.filter((row) => row.role && !seen.current!.has(row.sha256))
    for (const sha of shas) seen.current.add(sha)
    if (!fresh.length) return
    const by = new Map<string, SavedAttachment[]>()
    for (const row of fresh) {
      const list = by.get(row.role!) ?? []
      list.push(row)
      by.set(row.role!, list)
    }
    setHeard([...by].map(([role, rows]) => liveLine(role, rows)).join(" "))
  }, [props.saved])
  const ordinals = props.ordinals ?? new Map<string, number>()
  const saved = props.saved.filter((row) => !hidden.includes(row.sha256))
  const all: AttachItem[] = [
    ...saved.map((row) => ({ key: row.sha256, name: row.name, size: row.bytes, type: row.type, s: "done" as const, p: 100, sha256: row.sha256, purpose: row.purpose, role: row.role, session: row.session, model: row.model, note: row.note, at: row.at })),
    ...uploads.items.filter((item) => item.s !== "done" || !item.sha256 || !props.saved.some((row) => row.sha256 === item.sha256)),
  ]
  const groups = attachmentGroups(all)
  const cap = useCap()
  const announced = useRef(new Set<string>())
  const images = groups.flatMap((group) => group.items.filter((item) => item.s === "done" && isShot(item)))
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
  h("span", { class: "clip", id: "drawer-limit" }, cap),
  groups.length ? groups.map((group) => {
    const id = `att-${props.id}-${group.purpose}`
    const shots = group.items.filter((item) => item.s === "done" && isShot(item))
    const files = group.items.filter((item) => !shots.includes(item))
    const phrase = (item: AttachItem) => sessionPhrase(item.session, item.session ? ordinals.get(item.session) : undefined)
    return h("div", { key: group.purpose },
      h("h4", { class: "att-h", id }, group.title, " ", h("span", null, String(group.items.length))),
      h("div", { class: "att", role: "list", "aria-labelledby": id },
        shots.length ? h("div", { class: "att-g", role: "none" }, shots.map((item) => h(Thumb, { key: item.key, item, readOnly: props.readOnly, noRemove: !!props.noRemove, sessionText: item.role ? phrase(item) : "", onOpen: () => setOpen(images.indexOf(item)), onRemove: () => dropSaved(item.sha256 ?? item.key), onNoPreview: () => {
          if (!isHeicName(item.name) || item.key === item.sha256 || announced.current.has(item.key)) return
          announced.current.add(item.key)
          setNote(heicUploadNote(item.name))
        } }))) : null,
        files.map((item) => {
          const noteId = item.note ? `note-${item.sha256 ?? item.key}` : ""
          const chip = h(AttachChip, { key: item.key, item, list: !item.note, describedBy: noteId || undefined, author: authorLabel(item.role), sessionText: item.role && phrase(item) ? `, ${phrase(item)}` : undefined, readOnly: props.readOnly, noRemove: props.noRemove, onRemove: dropSaved, onRetry: uploads.retry, onOpen: (key: string) => { const row = all.find((entry) => entry.key === key); if (row?.sha256) void saveAttachment(row.sha256, row.name) } })
          return item.note ? h("div", { key: item.key, class: "att-w", role: "listitem" }, chip, h("p", { class: "att-note", id: noteId, dir: "auto" }, item.note)) : chip
        })))
  }) : h("p", { class: "hint" }, "No files yet.", h("span", { class: "att-more" }, " Drop or paste them here, or use Add.")),
  h("p", { class: "clip", "aria-live": "polite" }, note || heard || uploads.note),
  open !== null && images[open] ? h(Lightbox, { items: images, index: open, ordinals, onIndex: setOpen, onClose: () => setOpen(null) }) : null)
}
