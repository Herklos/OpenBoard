import { useEffect, useState } from "preact/hooks"
import { h } from "preact"
import { Check, GitBranch, HardDrive, Info } from "lucide-preact"
import { token } from "../data.ts"
import { setCommitMode } from "./mode.ts"
import { ConfirmCommit } from "./confirm.tsx"
import { commitLive, LFS_TRACK, usageBand, usageText, usageWarning } from "./text.ts"
import { AH } from "../log/dom.tsx"

const HINT = "openboard-lfs-hint"

type Storage = { commit: boolean; bytes: number; files: number; limit: number; lfs: boolean; version: string; write: boolean }

function hiddenHint(): boolean {
  try { return localStorage.getItem(HINT) === "hidden" } catch { return false }
}

export function AttachmentsSettings() {
  const [row, setRow] = useState<Storage | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [live, setLive] = useState("")
  const [copied, setCopied] = useState(false)
  const [hide, setHide] = useState(hiddenHint())
  const load = () => {
    const headers = new Headers()
    if (token) headers.set("Authorization", `Bearer ${token}`)
    void fetch("/api/attachments/storage", { headers }).then(async (res) => {
      if (!res.ok) return
      const body = await res.json() as Storage
      setRow(body)
      setCommitMode(body.commit)
    }).catch(() => {})
  }
  useEffect(() => {
    load()
    const onFocus = () => load()
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [])
  const copy = () => {
    void navigator.clipboard?.writeText(LFS_TRACK).then(() => {
      setCopied(true)
      setLive("Command copied")
      window.setTimeout(() => setCopied(false), 2000)
    })
  }
  const save = async (commit: boolean) => {
    if (!row) return
    setBusy(true)
    try {
      const headers = new Headers({ "Content-Type": "application/json" })
      if (token) headers.set("Authorization", `Bearer ${token}`)
      const res = await fetch("/api/attachments/commit", { method: "POST", headers, body: JSON.stringify({ commit, version: row.version }) })
      const body = await res.json().catch(() => null) as (Storage & { backup?: string; error?: string; message?: string }) | null
      if (!res.ok || !body || typeof body.commit !== "boolean") {
        const live = commitLive(res.ok ? 0 : res.status, body?.error, body?.message)
        setLive(live.text)
        if (live.reload) load()
        return
      }
      setRow(body)
      setCommitMode(body.commit)
      setOpen(false)
      const backup = body.backup ? ` Backed up .gitignore to ${body.backup}.` : ""
      setLive(commit ? `Attachments are now committed with the repo.${backup}` : "Attachments are local only again.")
      queueMicrotask(() => document.getElementById("storage-mode")?.focus())
    } catch {
      setLive(commitLive(0).text)
    } finally { setBusy(false) }
  }
  if (!row) return h("h2", null, "Attachments")
  const band = usageBand(row.bytes, row.limit)
  const warn = usageWarning(band)
  const width = `${Math.min(100, Math.round(row.bytes / row.limit * 100))}%`
  return h("div", { class: "store" },
    h("h2", null, "Attachments"),
    h("div", { class: "field" }, h("span", { class: "label", id: "storage-label" }, "Storage"),
      h("div", { class: "store-row", role: "group", "aria-labelledby": "storage-label" },
        h("span", { class: "store-val" }, h(row.commit ? GitBranch : HardDrive, { size: 16, "aria-hidden": true }), row.commit ? "Committed with the repo" : "Local only"),
        h("p", { class: "meta" }, row.commit ? "Tracked by git. Anyone who clones gets the files." : "Ignored by git. Files stay on this machine."),
        row.write ? h("button", { type: "button", id: "storage-mode", class: row.commit ? "btn btn-ghost" : "btn btn-secondary", "aria-haspopup": "dialog", onClick: () => setOpen(true) }, row.commit ? "Stop committing…" : "Commit to git…") : null)),
    h("div", { class: "field" }, h("span", { class: "label" }, "Usage"),
      h("div", { class: "store-row" },
        h("span", { class: "store-val" }, usageText(row.bytes, row.files)),
        h("div", { class: "store-use", ...AH }, h("i", { style: { width }, "data-level": band === "ok" ? "accent" : band })),
        warn ? h("p", null, warn) : null)),
    row.commit ? h("div", { class: "field" }, h("span", { class: "label", id: "lfs-label" }, "Git LFS"),
      row.lfs
        ? h("div", { class: "store-row" },
          h("span", { class: "store-val store-ok" }, h(Check, { size: 16, "aria-hidden": true }), "Set up"),
          h("p", { class: "meta" }, ".gitattributes sends .board/attachments/** to LFS."))
        : hide
          ? h("div", { class: "store-row" }, h("span", { class: "store-val" }, "Not set up"), h("button", { type: "button", id: "lfs-show", class: "btn btn-ghost", onClick: () => { try { localStorage.removeItem(HINT) } catch { /* ignore */ } setHide(false); queueMicrotask(() => document.getElementById("lfs-hide")?.focus()) } }, "Show how"))
          : h("div", { class: "callout callout-info", role: "group", "aria-labelledby": "lfs-title" },
            h(Info, { size: 16, "aria-hidden": true }),
            h("div", null,
              h("p", { class: "store-ct" }, h("span", { id: "lfs-title" }, "Use Git LFS for these files"), h("button", { type: "button", id: "lfs-hide", class: "btn btn-ghost", onClick: () => { try { localStorage.setItem(HINT, "hidden") } catch { /* ignore */ } setHide(true); queueMicrotask(() => document.getElementById("lfs-show")?.focus()) } }, "Hide")),
              h("p", null, "Git keeps small pointers and LFS stores the files, so clones stay small. With Git LFS installed, run this once, then commit .gitattributes:"),
              h("div", { class: "store-cmd" }, h("code", null, LFS_TRACK), h("button", { type: "button", class: "btn btn-ghost", onClick: copy }, copied ? "Copied" : "Copy")),
              h("p", { class: "meta" }, "Files committed before this stay in regular git history.")))) : null,
    h("p", { class: "clip", "aria-live": "polite" }, live),
    open ? h(ConfirmCommit, { commit: row.commit, files: row.files, bytes: row.bytes, lfs: row.lfs, busy, onCancel: () => setOpen(false), onConfirm: () => { void save(!row.commit) }, onCopied: () => setLive("Command copied") }) : null)
}
