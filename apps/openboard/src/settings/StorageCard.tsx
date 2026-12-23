import { useEffect, useRef, useState } from "react"
import { Text, View } from "react-native"
import { SettingsSection } from "../components/ui"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import type { StorageSummary } from "./model"

const LFS = 'git lfs track ".board/attachments/**"'
const HINT = "openboard-lfs-hint"
const hideHint = () => { try { return localStorage.getItem(HINT) === "hidden" } catch { return false } }
const focusMode = () => queueMicrotask(() => document.getElementById("storage-mode")?.focus())

export function StorageCard({ storage, onRefresh }: { storage: StorageSummary | null; onRefresh: () => void }) {
  const { theme } = useTheme()
  const c = theme.colors, g = theme.space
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
  const btnStyle = (ghost: boolean) => ({
    display: "inline-flex",
    alignItems: "center",
    height: 32,
    padding: "0 12px",
    borderRadius: theme.radius.control,
    border: ghost ? "1px solid transparent" : `1px solid ${c.borderStrong}`,
    background: ghost ? "transparent" : c.surface2,
    color: c.ink,
    fontSize: theme.typography.meta.fontSize,
    fontWeight: 500,
    cursor: "pointer",
  })
  return (
    <SettingsSection title="Attachments">
      <View role="group" aria-labelledby="storage-label" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[2], flexWrap: "wrap" }}>
        <View style={{ gap: 2 }}>
          <Text nativeID="storage-label" style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize, fontWeight: "600" }}>Storage</Text>
          <Text style={{ color: c.ink, fontSize: theme.typography.body.fontSize }}>{on ? "Committed with the repo" : "Local only"}</Text>
        </View>
        {row.write ? (
          <button type="button" id="storage-mode" aria-haspopup="dialog" style={btnStyle(on)} onClick={() => setOpen(true)}>
            {on ? "Stop committing…" : "Commit to git…"}
          </button>
        ) : null}
      </View>

      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[2], paddingTop: g[2], borderTopWidth: 1, borderTopColor: c.border }}>
        <Text style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize, fontWeight: "600" }}>Usage</Text>
        <Text style={{ color: c.ink, fontSize: theme.typography.body.fontSize, fontFamily: theme.fonts.mono }}>{row.usageText}</Text>
      </View>

      {on ? (
        <View style={{ gap: g[2], paddingTop: g[2], borderTopWidth: 1, borderTopColor: c.border }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: g[2] }}>
            <Text nativeID="lfs-label" style={{ color: c.ink2, fontSize: theme.typography.meta.fontSize, fontWeight: "600" }}>Git LFS</Text>
            {row.lfs ? (
              <Text style={{ color: c.ok, fontSize: theme.typography.body.fontSize }}>Set up</Text>
            ) : hide ? (
              <button type="button" id="lfs-show" style={btnStyle(true)} onClick={() => tip(false)}>Show how</button>
            ) : (
              <button type="button" id="lfs-hide" style={btnStyle(true)} onClick={() => tip(true)}>Hide</button>
            )}
          </View>
          {!row.lfs && !hide ? (
            <div role="group" aria-labelledby="lfs-title" style={{ padding: g[3], borderRadius: theme.radius.control, background: c.surface2, border: `1px solid ${c.border}`, display: "grid", gap: g[1] }}>
              <span id="lfs-title" style={{ color: c.ink, fontSize: theme.typography.meta.fontSize, fontWeight: 600 }}>Use Git LFS for these files</span>
              <code style={{ color: c.ink2, fontSize: 12, fontFamily: theme.fonts.mono }}>{LFS}</code>
            </div>
          ) : null}
        </View>
      ) : null}

      {live ? <p aria-live="polite" style={{ margin: 0, color: c.ink2, fontSize: theme.typography.meta.fontSize }}>{live}</p> : null}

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
