import { useEffect, useRef, useState } from "react"
import { SettingsSection } from "../components/ui"
import { useInstances } from "../instances/context"
import type { StorageSummary } from "./model"

const LFS = 'git lfs track ".board/attachments/**"'
const HINT = "openboard-lfs-hint"
const hideHint = () => { try { return localStorage.getItem(HINT) === "hidden" } catch { return false } }
const focusMode = () => queueMicrotask(() => document.getElementById("storage-mode")?.focus())

export function StorageCard({ storage, onRefresh }: { storage: StorageSummary | null; onRefresh: () => void }) {
  const { token, active } = useInstances()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [live, setLive] = useState("")
  const [hide, setHide] = useState(hideHint)
  const [row, setRow] = useState(storage)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { setRow(storage) }, [storage])
  useEffect(() => {
    if (!open) return
    cancelRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return
      e.preventDefault(); setOpen(false); focusMode()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [open, busy])
  if (!row) return <SettingsSection title="Attachments" />
  const on = row.commit === true
  const save = async () => {
    if (!row.version) return
    setBusy(true)
    try {
      const headers = new Headers({ "Content-Type": "application/json" })
      if (token) headers.set("Authorization", `Bearer ${token}`)
      const res = await fetch(`${active.baseUrl}/api/attachments/commit`, { method: "POST", headers, body: JSON.stringify({ commit: !on, version: row.version }) })
      const body = await res.json().catch(() => null) as Partial<StorageSummary> & { commit?: boolean; files?: number; backup?: string } | null
      if (!res.ok || !body || typeof body.commit !== "boolean") {
        setLive(res.status === 409 ? "Settings changed. Reload and try again." : "Couldn't update storage.")
        onRefresh(); return
      }
      setRow({
        ...row, commit: body.commit, modeLabel: body.commit ? "Git" : "Local",
        version: body.version ?? row.version, lfs: body.lfs === true, write: body.write !== false,
        count: typeof body.files === "number" ? body.files : row.count,
        bytes: typeof body.bytes === "number" ? body.bytes : row.bytes,
      })
      setOpen(false)
      setLive(body.commit ? "Attachments are now committed with the repo." : "Attachments are local only again.")
      focusMode(); onRefresh()
    } catch { setLive("Couldn't update storage.") }
    finally { setBusy(false) }
  }
  const tip = (next: boolean) => {
    try { next ? localStorage.setItem(HINT, "hidden") : localStorage.removeItem(HINT) } catch { /* */ }
    setHide(next)
    queueMicrotask(() => document.getElementById(next ? "lfs-show" : "lfs-hide")?.focus())
  }
  return (
    <SettingsSection title="Attachments">
      <div role="group" aria-labelledby="storage-label" className="storage-row">
        <div className="storage-g">
          <span id="storage-label" className="storage-label">Storage</span>
          <span className="storage-value">{on ? "Committed with the repo" : "Local only"}</span>
        </div>
        {row.write ? (
          <button type="button" id="storage-mode" className={`btn btn-sm ${on ? "btn-ghost" : "btn-secondary"}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
            {on ? "Stop committing…" : "Commit to git…"}
          </button>
        ) : null}
      </div>

      <div className="storage-row storage-div">
        <span className="storage-label">Usage</span>
        <span className="storage-value storage-mono">{row.usageText}</span>
      </div>

      {on ? (
        <div className="storage-div storage-lb">
          <div className="storage-row">
            <span id="lfs-label" className="storage-label">Git LFS</span>
            {row.lfs ? (
              <span className="storage-ok">Set up</span>
            ) : hide ? (
              <button type="button" id="lfs-show" className="btn btn-sm btn-ghost" onClick={() => tip(false)}>Show how</button>
            ) : (
              <button type="button" id="lfs-hide" className="btn btn-sm btn-ghost" onClick={() => tip(true)}>Hide</button>
            )}
          </div>
          {!row.lfs && !hide ? (
            <div role="group" aria-labelledby="lfs-title" className="storage-lfs">
              <span id="lfs-title" className="storage-lfs-title">Use Git LFS for these files</span>
              <code>{LFS}</code>
            </div>
          ) : null}
        </div>
      ) : null}

      {live ? <p aria-live="polite" className="storage-live">{live}</p> : null}

      {open ? (
        <dialog open className="dialog" aria-labelledby="store-title" aria-describedby="store-body" onClick={(e) => { if (!busy && e.target === e.currentTarget) setOpen(false) }}>
          <h2 id="store-title">{on ? "Stop committing attachments?" : "Commit attachments to git?"}</h2>
          <div id="store-body"><p>{on ? "New files stay local." : "Files join git history."}</p></div>
          <div className="dialog-actions">
            <button ref={cancelRef} type="button" className="btn btn-secondary" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
            <button type="button" className="btn btn-accent" disabled={busy} onClick={() => { void save() }}>{on ? "Stop committing" : "Commit attachments"}</button>
          </div>
        </dialog>
      ) : null}
    </SettingsSection>
  )
}
