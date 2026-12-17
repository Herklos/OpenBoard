import { useEffect, useRef, useState } from "preact/hooks"
import { ChevronLeft, ChevronRight, Plus, X } from "lucide-preact"
import { postAction } from "../data.ts"
import { toast } from "../ui/toast.tsx"
import { Dialog } from "../ui/dialog.tsx"
import { attachLabel, formatBytes, liveCount, type AttachItem } from "./state.ts"
import { AttachChip, IMAGE, saveAttachment } from "./chip.tsx"
import { useBlob, useSurfaceFiles, useUploads } from "./upload.ts"

export type SavedAttachment = { sha256: string; name: string; type: string; bytes: number }

const TOAST_MS = 8000

function bearer(): string {
  try { return sessionStorage.getItem("openboard-token") ?? "" } catch { return "" }
}

function detach(id: string, sha256: string, keepalive = false): void {
  const headers = new Headers({ "Content-Type": "application/json" })
  const token = bearer()
  if (token) headers.set("Authorization", `Bearer ${token}`)
  void fetch("/api/action", { method: "POST", headers, body: JSON.stringify({ action: "detach", id, sha256 }), keepalive })
}

function Thumb(props: { item: AttachItem; readOnly: boolean; onOpen: () => void; onRemove: () => void }) {
  const url = useBlob(props.item.sha256 ?? "", Boolean(props.item.sha256))
  return (
    <div class="att-c" role="listitem">
      <button type="button" class="att-th" aria-label={`Open ${props.item.name}, ${formatBytes(props.item.size)}`} onClick={props.onOpen}><img src={url || props.item.preview} alt="" /></button>
      {props.readOnly ? null : <button type="button" class="att-x" aria-label={`Remove ${props.item.name}`} onClick={props.onRemove}><X size={14} aria-hidden="true" /></button>}
    </div>
  )
}

function Lightbox(props: { items: AttachItem[]; index: number; onIndex: (n: number) => void; onClose: () => void }) {
  const item = props.items[props.index]!
  const url = useBlob(item.sha256 ?? "", true)
  const n = props.index + 1
  const total = props.items.length
  const step = (delta: number) => {
    const next = props.index + delta
    if (next < 0 || next >= total) return
    props.onIndex(next)
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); props.onClose(); return }
      if (event.key === "ArrowRight") { event.preventDefault(); step(1) }
      else if (event.key === "ArrowLeft") { event.preventDefault(); step(-1) }
      else if (event.key === "Home") { event.preventDefault(); props.onIndex(0) }
      else if (event.key === "End") { event.preventDefault(); props.onIndex(total - 1) }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  })
  const src = url || item.preview
  return (
    <Dialog title={item.name} bare initialFocus={total > 1 ? "[data-lb-next]" : "[data-lb-close]"} onClose={props.onClose}>
      <p class="att-z">{formatBytes(item.size)} · {n} of {total}</p>
      <img class="lb" src={src} alt={item.name} />
      <div class="composer-actions">
        <button type="button" class="btn" data-lb-close aria-label="Close" onClick={props.onClose}>Close</button>
        <button type="button" class="btn btn-icon" aria-label="Previous image" aria-disabled={n <= 1 ? "true" : undefined} onClick={() => step(-1)}><ChevronLeft size={16} aria-hidden="true" /></button>
        <button type="button" class="btn btn-icon" data-lb-next aria-label="Next image" aria-disabled={n >= total ? "true" : undefined} onClick={() => step(1)}><ChevronRight size={16} aria-hidden="true" /></button>
        <button type="button" class="btn" onClick={() => { if (item.sha256) void saveAttachment(item.sha256, item.name) }}>Download</button>
      </div>
    </Dialog>
  )
}

export function AttachSection(props: { id: string; saved: SavedAttachment[]; readOnly: boolean }) {
  const uploads = useUploads()
  const host = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [gone, setGone] = useState<{ sha: string; row: SavedAttachment } | null>(null)
  const [hidden, setHidden] = useState<string[]>([])
  const [open, setOpen] = useState<number | null>(null)
  const [note, setNote] = useState("")
  const posted = useRef(new Set<string>())
  const timer = useRef(0)
  const goneRef = useRef(gone)
  goneRef.current = gone
  useSurfaceFiles(host, props.readOnly, `Drop to attach to ${props.id}`, uploads.addFiles, () => document.getElementById("drawer-ro")?.focus(), props.saved.length)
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
    const row = goneRef.current
    if (row) detach(props.id, row.sha)
  }, [props.id])
  if (props.readOnly && !props.saved.length && !uploads.items.length) return null
  const savedItems: AttachItem[] = props.saved.filter((row) => !hidden.includes(row.sha256)).map((row) => ({ key: row.sha256, name: row.name, size: row.bytes, type: row.type, s: "done", p: 100, sha256: row.sha256 }))
  const local = uploads.items.filter((item) => item.s !== "done" || !item.sha256 || !props.saved.some((row) => row.sha256 === item.sha256))
  const all = [...savedItems, ...local]
  const images = all.filter((item) => item.s === "done" && IMAGE.test(item.type))
  const rest = all.filter((item) => !images.includes(item))
  const count = liveCount(all)
  const label = attachLabel(all, "Add")
  const restore = (row: SavedAttachment) => {
    window.clearTimeout(timer.current)
    timer.current = 0
    setGone(null)
    setHidden((curr) => curr.filter((sha) => sha !== row.sha256))
    setNote(`${row.name} restored`)
  }
  const removeSaved = (row: SavedAttachment) => {
    if (timer.current) window.clearTimeout(timer.current)
    setGone({ sha: row.sha256, row })
    setNote(`${row.name} removed, undo available`)
    setHidden((curr) => curr.includes(row.sha256) ? curr : [...curr, row.sha256])
    timer.current = window.setTimeout(() => { timer.current = 0; setGone(null); detach(props.id, row.sha256) }, TOAST_MS)
    toast(`Removed ${row.name}`, () => restore(row))
  }
  const onKey = (event: { key: string; metaKey: boolean; ctrlKey: boolean; preventDefault: () => void; target: EventTarget | null }) => {
    if (props.readOnly) return
    const target = event.target instanceof HTMLElement ? event.target : null
    if ((event.key === "Delete" || event.key === "Backspace") && target?.closest(".att-th, .att-i")) {
      event.preventDefault()
      target.closest(".att-c, .att-i")?.querySelector<HTMLButtonElement>(".att-x")?.click()
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "z" && gone && target && !/^(INPUT|TEXTAREA)$/.test(target.tagName)) {
      event.preventDefault()
      restore(gone.row)
    }
  }
  return (
    <section class="drawer-section" aria-label="Attachments" ref={host} onKeyDown={onKey}>
      <div class="section-head">
        <h3>Attachments{count ? <span class="att-z"> {count}</span> : null}</h3>
        {props.readOnly ? null : <button type="button" class="chip" data-attach-open aria-disabled={label.disabled ? "true" : undefined} aria-describedby="drawer-limit" onClick={() => input.current?.click()}><Plus size={14} aria-hidden="true" />{label.text}</button>}
      </div>
      <span class="clip" id="drawer-limit">Up to 10 files, 10 MB each</span>
      {all.length ? (
        <div class="att" role="list" aria-label="Attachments">
          {images.length ? <div class="att-g" role="none">{images.map((item, index) => <Thumb key={item.key} item={item} readOnly={props.readOnly} onOpen={() => setOpen(index)} onRemove={() => { const row = props.saved.find((saved) => saved.sha256 === item.sha256); if (row) removeSaved(row); else uploads.remove(item.key) }} />)}</div> : null}
          {rest.map((item) => <AttachChip key={item.key} item={item} list readOnly={props.readOnly} onRemove={(key) => { const row = props.saved.find((saved) => saved.sha256 === key); if (row) removeSaved(row); else uploads.remove(key) }} onRetry={uploads.retry} onOpen={(key) => { const row = all.find((item) => item.key === key); if (row?.sha256) void saveAttachment(row.sha256, row.name) }} />)}
        </div>
      ) : <p class="hint">No files yet.<span class="att-more"> Drop or paste them here, or use Add.</span></p>}
      <input ref={input} data-attach type="file" multiple hidden tabIndex={-1} aria-hidden="true" onChange={(event) => { const list = [...(event.currentTarget.files ?? [])]; event.currentTarget.value = ""; uploads.addFiles(list) }} />
      <p class="clip" aria-live="polite">{note || uploads.note}</p>
      {open !== null && images[open] ? <Lightbox items={images} index={open} onIndex={setOpen} onClose={() => setOpen(null)} /> : null}
    </section>
  )
}
