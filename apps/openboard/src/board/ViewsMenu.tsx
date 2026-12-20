import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"
import { actionErrorMessage } from "./card-model"
import {
  applyDefaultView,
  explicitRouteState,
  mergeViewQuery,
  norm,
  shouldConfirmBoardDelete,
  shouldDropLocalAfterShare,
  type ViewRow,
} from "./views-model"

export { norm }

type Row = ViewRow
type Where = "board" | "browser"
const LOCAL = "openboard.views"
const DEFAULT = "openboard.view.default"
const READ_ONLY = "Read-only link: saving views needs a page opened without --read-only."
const web = () => Platform.OS === "web"

function readLocal(): Row[] {
  try { const rows = JSON.parse(localStorage.getItem(LOCAL) || "[]"); return Array.isArray(rows) ? rows : [] } catch { return [] }
}
function storedQuery(): string {
  try { return String(JSON.parse(sessionStorage.getItem("ob-view") || "{}").query || "") } catch { return "" }
}

export function ViewsMenu({ write, onApply }: { write: boolean; onApply: (query: string) => void }) {
  const { theme } = useTheme()
  const { client, token } = useInstances()
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState<Row[]>([])
  const [loaded, setLoaded] = useState(false)
  const [rev, setRev] = useState("")
  const [mine, setMine] = useState<Row[]>([])
  const [ask, setAsk] = useState(false)
  const [name, setName] = useState("")
  const [who, setWho] = useState<Where>(write ? "board" : "browser")
  const [canWrite, setCanWrite] = useState(write)
  const [more, setMore] = useState("")
  const [applied, setApplied] = useState("")
  const [mounted, setMounted] = useState(false)
  const [renaming, setRenaming] = useState("")
  const [toast, setToast] = useState<{ row: Row; where: Where } | null>(null)
  const [viewError, setViewError] = useState<string | null>(null)
  const bootDefaultOnce = useRef(false)
  const selectedWhileLoading = useRef(false)
  const onApplyRef = useRef(onApply)
  onApplyRef.current = onApply
  const ink = theme.colors.ink
  const surf = theme.colors.surface1
  const btn = { color: ink, background: "transparent", border: "none", padding: 0, font: "inherit", cursor: "pointer", textAlign: "left" as const }
  const field = { color: ink, background: surf, border: `1px solid ${theme.colors.border}` }
  const hdr = () => ({ headers: { Authorization: `Bearer ${token}` } })
  const here = () => (web() && typeof location !== "undefined" ? norm(location.search.slice(1)) : "")
  const putMine = (next: Row[]) => { localStorage.setItem(LOCAL, JSON.stringify(next)); setMine(next) }
  const fail = (result: any) => { const failed = actionErrorMessage(result); if (failed) setViewError(failed); return failed }
  const load = (want?: string, gone?: string, wantQuery?: string) => {
    if (!token) return Promise.resolve({ rev: "", list: [] as Row[] })
    return (async () => {
      for (let i = 0, n = want || gone ? 100 : 40; i < n; i++) {
        try {
          const body = await fetch("/api/views", hdr()).then((r) => r.json()) as { saved?: Row[]; rev?: string }
          const list = body.saved ?? []
          const ready = want
            ? wantQuery != null ? shouldDropLocalAfterShare({ name: want, query: wantQuery }, list) : list.some((x) => x.name === want)
            : gone ? shouldConfirmBoardDelete(gone, list) : true
          if (ready || i === n - 1) {
            setSaved(list); setRev(body.rev ?? ""); setLoaded(true)
            return { rev: body.rev ?? "", list }
          }
        } catch { /* retry */ }
        await new Promise((r) => setTimeout(r, 50))
      }
      setLoaded(true)
      return { rev: "", list: [] as Row[] }
    })()
  }
  useEffect(() => {
    if (!web()) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setAsk(false); setMore("") } }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  useEffect(() => { setMounted(true) }, [])
  useEffect(() => { setCanWrite(write) }, [write])
  useEffect(() => {
    if (!token || !web()) return
    let stop = false
    fetch("/api/snapshot", hdr()).then((r) => r.json()).then((body: { write?: boolean }) => {
      if (!stop && body.write !== true) setCanWrite(false)
    }).catch(() => { if (!stop) setCanWrite(false) })
    return () => { stop = true }
  }, [token])
  const shareLocal = (row: Row) => {
    if (!write) return
    setViewError(null)
    void client.postAction({ action: "save_view", name: row.name, query: row.query, base: rev }).then(async (result) => {
      if (fail(result)) return
      const synced = await load(row.name, undefined, row.query)
      if (shouldDropLocalAfterShare(row, synced.list)) {
        putMine(readLocal().filter((item) => !(item.name === row.name && norm(item.query) === norm(row.query))))
        setMore("")
      } else setViewError("Share is still waiting on the server")
    })
  }
  const keepLocal = (row: Row) => {
    if (!write) return
    setViewError(null)
    putMine(readLocal().filter((x) => x.name !== row.name).concat([row]))
    void client.postAction({ action: "delete_view", name: row.name, base: rev }).then(async (result) => {
      if (fail(result)) return
      await load(undefined, row.name)
      setSaved((list) => list.filter((x) => x.name !== row.name))
      setMore("")
    })
  }
  useEffect(() => {
    setMine(readLocal())
    void load()
    if (!web()) return
    try { const s = sessionStorage.getItem("ob-view"); if (s) setApplied(JSON.parse(s).name || "") } catch { /* ignore */ }
    let stop = false
    const filtersOn = () => {
      const boot = sessionStorage.getItem("ob-boot-query") || ""
      if (explicitRouteState(location.search, boot)) {
        if (!location.hash && boot) {
          try { sessionStorage.removeItem("ob-boot-query") } catch { /* private mode */ }
          return explicitRouteState(location.search, "")
        }
        return true
      }
      return false
    }
    const reveal = (query: string) => {
      bootDefaultOnce.current = true
      const merged = applyDefaultView({
        explicit: filtersOn() || selectedWhileLoading.current,
        selectedWhileLoading: selectedWhileLoading.current,
        query,
      })
      if (merged) onApplyRef.current(mergeViewQuery(location.search, merged))
    }
    const bootDefault = () => {
      if (stop || bootDefaultOnce.current) return
      if (filtersOn()) { bootDefaultOnce.current = true; return }
      const key = localStorage.getItem(DEFAULT) || ""
      if (!key) { bootDefaultOnce.current = true; return }
      const local = readLocal().find((row) => row.name === key)
      if (local) { reveal(local.query); return }
      if (key.startsWith("board:")) {
        if (!token) return
        fetch("/api/views", hdr()).then((r) => r.json()).then((body: { saved?: Row[] }) => {
          if (stop || bootDefaultOnce.current) return
          if (filtersOn() || selectedWhileLoading.current) { bootDefaultOnce.current = true; return }
          const row = (body.saved ?? []).find((x) => `board:${x.name}` === key)
          if (row) reveal(row.query)
          else bootDefaultOnce.current = true
        }).catch(() => { bootDefaultOnce.current = true })
        return
      }
      bootDefaultOnce.current = true
    }
    bootDefault()
    window.addEventListener("hashchange", bootDefault)
    return () => { stop = true; window.removeEventListener("hashchange", bootDefault) }
  }, [token])
  if (!web()) return null
  const current = mounted ? here() : ""
  const pick = (row: Row) => {
    selectedWhileLoading.current = true
    try { sessionStorage.setItem("ob-view", JSON.stringify(row)) } catch { /* ignore */ }
    setApplied(row.name); onApply(row.query); setOpen(false)
  }
  const match = saved.find((row) => norm(row.query) === current) || mine.find((row) => norm(row.query) === current)
  const label = match?.name || (current ? "Filtered" : "All work")
  const save = () => {
    const el = web() ? document.getElementById("field-name") as HTMLInputElement | null : null
    const trimmed = (el?.value || name).trim()
    if (!trimmed) return
    setViewError(null)
    if (who === "browser") {
      putMine(readLocal().filter((row) => row.name !== trimmed).concat([{ name: trimmed, query: current }]))
      setAsk(false)
      return
    }
    if (!write) return
    const row = { name: trimmed, query: current || here() }
    void client.postAction({ action: "save_view", name: trimmed, query: row.query, base: rev }).then((result) => {
      if (fail(result)) return
      setSaved((list) => list.filter((x) => x.name !== trimmed).concat([row]))
      setAsk(false)
      void load(trimmed)
    })
  }
  const remove = (row: Row, where: Where) => {
    setViewError(null)
    if (where === "browser") {
      putMine(readLocal().filter((x) => x.name !== row.name))
      setMore("")
      setToast({ row, where: "browser" })
      return
    }
    if (!write) return
    void client.postAction({ action: "delete_view", name: row.name, base: rev }).then(async (result) => {
      if (fail(result)) return
      setMore("")
      await load(undefined, row.name)
      setSaved((list) => list.filter((x) => x.name !== row.name))
      setToast({ row, where: "board" })
    })
  }
  const renameRow = (row: Row, where: Where, nextName: string) => {
    const trimmed = nextName.trim()
    if (!trimmed || trimmed === row.name) { setRenaming(""); return }
    setViewError(null)
    if (where === "browser") {
      putMine(readLocal().map((x) => x.name === row.name ? { ...x, name: trimmed } : x))
      setRenaming(""); setMore("")
      return
    }
    if (!write) { setRenaming(""); return }
    void client.postAction({ action: "save_view", name: trimmed, query: row.query, base: rev, renameFrom: row.name }).then((result) => {
      if (fail(result)) { setRenaming(""); return }
      setRenaming(""); setMore("")
      void load(trimmed)
    })
  }
  const copyLink = (row: Row) => {
    const params = new URLSearchParams(row.query.replace(/^\?/, ""))
    if (params.get("tab") === "roadmap") { params.delete("tab"); params.set("view", "roadmap") }
    const q = params.toString()
    void navigator.clipboard?.writeText(`${location.origin}/board${q ? `?${q}` : ""}`)
    setMore("")
  }
  const undoToast = () => {
    if (!toast) return
    if (toast.where === "browser") {
      putMine(readLocal().filter((x) => x.name !== toast.row.name).concat([toast.row]))
      setToast(null)
      return
    }
    void client.postAction({ action: "save_view", name: toast.row.name, query: toast.row.query, base: rev }).then((result) => {
      if (fail(result)) return
      setSaved((list) => list.filter((x) => x.name !== toast.row.name).concat([toast.row]))
      setToast(null)
      void load(toast.row.name)
    })
  }
  const b = (p: Record<string, unknown>, kids: any) => <button type="button" style={btn} {...p}>{kids}</button>
  const rowBtn = (row: Row, where: Where) => (
    <li key={`${where}:${row.name}`} role="none" style={{ display: "flex" }}>
      {renaming === row.name ? (
        <input data-view-rename={row.name} aria-label={`Rename ${row.name}`} defaultValue={row.name}
          ref={(node) => {
            if (!node) return
            const commit = () => renameRow(row, where, node.value)
            node.addEventListener("blur", commit)
            return () => node.removeEventListener("blur", commit)
          }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur() }} style={field} />
      ) : b({ role: "menuitemradio", "data-view": row.name, "aria-checked": label === row.name, onClick: () => pick(row) },
        row.name + (row.query.includes("q=") ? ` search "${new URLSearchParams(row.query).get("q") ?? ""}"` : ""))}
      {b({ role: "menuitem", "data-view-more": row.name, "aria-label": `More actions for ${row.name}`, title: write || where === "browser" ? "" : READ_ONLY, onClick: () => setMore(`${where}:${row.name}`) }, "More")}
      {more === `${where}:${row.name}` ? (
        <span data-view-actions role="none">
          {b({ role: "menuitem", "data-view-rename-start": row.name, onClick: () => setRenaming(row.name) }, "Rename")}
          {b({ role: "menuitem", "data-view-move": row.name, onClick: () => { if (where === "browser") shareLocal(row); else keepLocal(row) } }, where === "board" ? "Keep only in this browser" : "Share to this board")}
          {b({ role: "menuitem", "data-view-default": row.name, onClick: () => { localStorage.setItem(DEFAULT, where === "board" ? `board:${row.name}` : row.name); setMore("") } }, "Open this view by default")}
          {b({ role: "menuitem", "data-view-link": row.name, onClick: () => copyLink(row) }, "Copy link")}
          {b({ role: "menuitem", "data-view-delete": row.name, "aria-label": `Delete view ${row.name}`, disabled: !canWrite && where === "board", title: !canWrite && where === "board" ? READ_ONLY : "", onClick: () => remove(row, where) }, "Delete")}
        </span>
      ) : null}
    </li>
  )
  const all = saved.concat(mine)
  return (
    <div className="view-pop" style={{ color: ink }}>
      {b({ "data-marker": "views", "aria-haspopup": "menu", "aria-expanded": open, onClick: () => setOpen((v) => !v) }, `View ${label}`)}
      {open ? (
        <ul className="menu" role="menu" style={{ color: ink, background: surf }}>
          {applied && norm(all.find((row) => row.name === applied)?.query ?? storedQuery()) !== current ? (
            <li role="none" data-view-edited>Current: {applied} · 1 filter changed {b({ role: "menuitem", "data-view-reset": "", onClick: () => { const row = all.find((x) => x.name === applied); const query = row?.query || storedQuery(); if (query) onApply(query) } }, "Reset")}</li>
          ) : null}
          <li role="none">Built in</li>
          <li role="none">{b({ role: "menuitemradio", "data-view": "All work", "aria-checked": label === "All work", onClick: () => { selectedWhileLoading.current = true; onApply(""); setOpen(false) } }, "All work")}</li>
          {saved.length ? <li role="none">On this board · everyone</li> : null}
          {saved.map((row) => rowBtn(row, "board"))}
          {mine.length ? <li role="none">Only in this browser</li> : null}
          {mine.map((row) => rowBtn(row, "browser"))}
          {loaded && !saved.length && !mine.length ? <li role="none" data-view-hint>No saved views yet. Set board filters, then save here for everyone or only this browser.</li> : null}
          <li role="none">{b({ role: "menuitem", "data-save-current": "", onClick: () => { setOpen(false); setAsk(true); setName(""); setWho(canWrite ? "board" : "browser"); setViewError(null) } }, "Save current view...")}</li>
        </ul>
      ) : null}
      {ask ? (
        <div role="dialog" aria-label="Save view" style={{ color: ink, background: surf }}>
          <input id="field-name" aria-label="View name" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} style={field} />
          <label style={{ color: ink }}><input type="radio" name="view-who" data-view-who="board" disabled={!canWrite} title={canWrite ? "" : READ_ONLY} checked={who === "board"} onChange={() => { if (canWrite) setWho("board") }} /> On this board</label>
          {b({ "data-view-who": "browser", "data-on": who === "browser" ? "1" : "0", onClick: () => setWho("browser") }, "Only in this browser")}
          {b({ "data-view-save": "", onClick: save }, "Save")}
          {viewError ? <p role="alert" data-view-error>{viewError}</p> : null}
        </div>
      ) : null}
      {!ask && viewError ? <p role="alert" data-view-error style={{ color: theme.colors.danger }}>{viewError}</p> : null}
      {toast ? b({ "data-toast-undo": "", onClick: undoToast }, "Undo") : null}
    </div>
  )
}
