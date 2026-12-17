import { h } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Bot, ChevronRight, MessageSquare, Plus } from "lucide-preact"
import { postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { Dialog } from "../ui/dialog.tsx"
import { authorLabel, attachmentGroups, captionText, liveLine, sessionPhrase } from "./lines.ts"
import { attachLabel, CAP, formatBytes, IMAGE, liveCount, type AttachItem } from "./state.ts"
import { AttachChip, FileButton, RemoveButton, saveAttachment } from "./chip.tsx"
import { authed, useBlob, useSurfaceFiles, useUploads } from "./upload.ts"

export type SavedAttachment = { sha256: string; name: string; type: string; bytes: number; purpose?: string; role?: string; session?: string; model?: string; note?: string; at?: string }

const detach = (id: string, sha256: string) => { void authed("/api/action", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "detach", id, sha256 }) }).catch(() => {}) }

function Thumb(props: { item: AttachItem; readOnly: boolean; sessionText: string; onOpen: () => void; onRemove: () => void }) {
  const url = useBlob(props.item.sha256 ?? "")
  const item = props.item
  const sr = item.role ? `, by ${item.role}${props.sessionText ? `, ${props.sessionText}` : ""}` : ", added by you"
  return h("div", { class: "att-c", role: "listitem" },
    h("button", { type: "button", class: "att-th", "aria-label": `${item.name}${sr}${item.note ? `. Note: ${item.note}` : ""}`, onClick: props.onOpen },
      h("img", { src: url || item.preview, alt: "" }),
      h("span", { class: "att-by", "aria-hidden": true }, item.role ? h(Bot, { size: 12, "aria-hidden": true }) : null, item.role || "you", item.note ? h(MessageSquare, { size: 12, "aria-hidden": true }) : null)),
    props.readOnly ? null : h(RemoveButton, { name: item.name, onClick: props.onRemove }))
}

function Lightbox(props: { items: AttachItem[]; index: number; ordinals: Map<string, number>; onIndex: (n: number) => void; onClose: () => void }) {
  const item = props.items[props.index]!
  const url = useBlob(item.sha256 ?? "")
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
  const line = captionText(item, item.session ? props.ordinals.get(item.session) : undefined)
  const purpose = line.split(" · ")[0] ?? line
  const rest = line.slice(purpose.length)
  return h(Dialog, { title: item.name, bare: true, initialFocus: total > 1 ? "[data-lb-next]" : "[data-lb-close]", onClose: props.onClose, children: [
    h("p", { class: "att-z" }, `${formatBytes(item.size)} · ${n} of ${total}`),
    h("figure", null,
      h("img", { class: "lb", src: url || item.preview, alt: item.name }),
      h("figcaption", { class: "lb-cap" }, h("b", null, purpose), rest, item.note ? h("p", { class: "att-note", dir: "auto" }, item.note) : null)),
    h("div", { class: "composer-actions" },
      h("button", { type: "button", class: "btn", "data-lb-close": true, "aria-label": "Close", onClick: props.onClose }, "Close"),
      stepBtn("Previous image", -1),
      stepBtn("Next image", 1, "1"),
      h("button", { type: "button", class: "btn", onClick: () => { if (item.sha256) void saveAttachment(item.sha256, item.name) } }, "Download")),
  ] })
}

export function AttachSection(props: { id: string; saved: SavedAttachment[]; readOnly: boolean; ordinals?: Map<string, number> }) {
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
  const images = groups.flatMap((group) => group.items.filter((item) => item.s === "done" && IMAGE.test(item.type)))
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
  groups.length ? groups.map((group) => {
    const id = `att-${props.id}-${group.purpose}`
    const shots = group.items.filter((item) => item.s === "done" && IMAGE.test(item.type))
    const files = group.items.filter((item) => !shots.includes(item))
    const phrase = (item: AttachItem) => sessionPhrase(item.session, item.session ? ordinals.get(item.session) : undefined)
    return h("div", { key: group.purpose },
      h("h4", { class: "att-h", id }, group.title, " ", h("span", null, String(group.items.length))),
      h("div", { class: "att", role: "list", "aria-labelledby": id },
        shots.length ? h("div", { class: "att-g", role: "none" }, shots.map((item) => h(Thumb, { key: item.key, item, readOnly: props.readOnly, sessionText: item.role ? phrase(item) : "", onOpen: () => setOpen(images.indexOf(item)), onRemove: () => dropSaved(item.sha256 ?? item.key) }))) : null,
        files.map((item) => {
          const noteId = item.note ? `note-${item.sha256 ?? item.key}` : ""
          const chip = h(AttachChip, { key: item.key, item, list: !item.note, describedBy: noteId || undefined, author: authorLabel(item.role), sessionText: item.role && phrase(item) ? `, ${phrase(item)}` : undefined, readOnly: props.readOnly, onRemove: dropSaved, onRetry: uploads.retry, onOpen: (key: string) => { const row = all.find((entry) => entry.key === key); if (row?.sha256) void saveAttachment(row.sha256, row.name) } })
          return item.note ? h("div", { key: item.key, class: "att-w", role: "listitem" }, chip, h("p", { class: "att-note", id: noteId, dir: "auto" }, item.note)) : chip
        })))
  }) : h("p", { class: "hint" }, "No files yet.", h("span", { class: "att-more" }, " Drop or paste them here, or use Add.")),
  h("p", { class: "clip", "aria-live": "polite" }, note || heard || uploads.note),
  open !== null && images[open] ? h(Lightbox, { items: images, index: open, ordinals, onIndex: setOpen, onClose: () => setOpen(null) }) : null)
}
