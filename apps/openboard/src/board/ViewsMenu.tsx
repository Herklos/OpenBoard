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
const LOCAL = "openboard.views"
const DEFAULT = "openboard.view.default"
const READ_ONLY = "Read-only link: saving views needs a page opened without --read-only."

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
  const [who, setWho] = useState<"board" | "browser">(write ? "board" : "browser")
  const [canWrite, setCanWrite] = useState(write)
  const [more, setMore] = useState("")
  const [applied, setApplied] = useState("")
  const [mounted, setMounted] = useState(false)
  const [renaming, setRenaming] = useState("")
  const [toast, setToast] = useState<{ row: Row; where: "board" | "browser" } | null>(null)
  const [viewError, setViewError] = useState<string | null>(null)
  const bootDefaultOnce = useRef(false)
  const selectedWhileLoading = useRef(false)
  const onApplyRef = useRef(onApply)
  onApplyRef.current = onApply
  const here = () => (Platform.OS === "web" && typeof location !== "undefined" ? norm(location.search.slice(1)) : "")
  const load = (want?: string, gone?: string) => {
    if (!token) return Promise.resolve({ rev: "", list: [] as Row[] })
    const pull = async () => {
      for (let i = 0; i < 40; i++) {
        try {
          const body = await fetch("/api/views", { headers: { Authorization: `Bearer ${token}` } }).then((res) => res.json()) as { saved?: Row[]; rev?: string }
          const list = body.saved ?? []
          const ready = want ? shouldDropLocalAfterShare(want, list) : gone ? shouldConfirmBoardDelete(gone, list) : true
          if (ready || i === 39) {
            setSaved(list)
            setRev(body.rev ?? "")
            setLoaded(true)
            return { rev: body.rev ?? "", list }
          }
        } catch { /* retry until the inbox applies */ }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      setLoaded(true)
      return { rev: "", list: [] as Row[] }
    }
    return pull()
  }
  useEffect(() => {
    if (Platform.OS !== "web") return
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); setAsk(false); setMore("") } }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  useEffect(() => { setMounted(true) }, [])
  useEffect(() => { setCanWrite(write) }, [write])
  useEffect(() => {
    if (!token || Platform.OS !== "web") return
    let stop = false
    fetch("/api/snapshot", { headers: { Authorization: `Bearer ${token}` } }).then((res) => res.json()).then((body: { write?: boolean }) => {
      if (!stop && body.write !== true) setCanWrite(false)
    }).catch(() => { if (!stop) setCanWrite(false) })
    return () => { stop = true }
  }, [token])
  const shareLocal = (row: Row) => {
    if (!write) return
    setViewError(null)
    void client.postAction({ action: "save_view", name: row.name, query: row.query, base: rev }).then(async (result) => {
      const failed = actionErrorMessage(result)
      if (failed) { setViewError(failed); return }
      // Drop the browser copy as soon as the write is accepted so the menu and
      // localStorage match the share intent while the board list catches up.
      const next = readLocal().filter((item) => item.name !== row.name)
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
      setMore("")
      const synced = await load(row.name)
      if (!shouldDropLocalAfterShare(row.name, synced.list)) {
        setViewError("Share is still waiting on the server")
      }
    })
  }
  const keepLocal = (row: Row) => {
    if (!write) return
    setViewError(null)
    const next = readLocal().filter((item) => item.name !== row.name).concat([row])
    localStorage.setItem(LOCAL, JSON.stringify(next))
    setMine(next)
    void client.postAction({ action: "delete_view", name: row.name, base: rev }).then(async (result) => {
      const failed = actionErrorMessage(result)
      if (failed) {
        setViewError(failed)
        return
      }
      await load(undefined, row.name)
      setSaved((list) => list.filter((item) => item.name !== row.name))
      setMore("")
    })
  }
  useEffect(() => {
    setMine(readLocal())
    void load()
    if (Platform.OS !== "web") return
    try {
      const saved = sessionStorage.getItem("ob-view")
      if (saved) setApplied(JSON.parse(saved).name || "")
    } catch { /* ignore */ }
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
      if (!merged) return
      const next = mergeViewQuery(location.search, merged)
      onApplyRef.current(next)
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
        fetch("/api/views", { headers: { Authorization: `Bearer ${token}` } }).then((res) => res.json()).then((body: { saved?: Row[] }) => {
          if (stop || bootDefaultOnce.current) return
          if (filtersOn() || selectedWhileLoading.current) { bootDefaultOnce.current = true; return }
          const row = (body.saved ?? []).find((item) => `board:${item.name}` === key)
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
  if (Platform.OS !== "web") return null
  const current = mounted ? here() : ""
  const pick = (row: Row) => {
    selectedWhileLoading.current = true
    try { sessionStorage.setItem("ob-view", JSON.stringify(row)) } catch { /* ignore */ }
    setApplied(row.name)
    onApply(row.query)
    setOpen(false)
  }
  const match = saved.find((row) => norm(row.query) === current) || mine.find((row) => norm(row.query) === current)
  const label = match?.name || (current ? "Filtered" : "All work")
  const save = () => {
    const field = Platform.OS === "web" ? document.getElementById("field-name") as HTMLInputElement | null : null
    const trimmed = (field?.value || name).trim()
    if (!trimmed) return
    setViewError(null)
    if (who === "browser") {
      const next = readLocal().filter((row) => row.name !== trimmed).concat([{ name: trimmed, query: current }])
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
      setAsk(false)
      return
    }
    if (!write) return
    const row = { name: trimmed, query: current || here() }
    void client.postAction({ action: "save_view", name: trimmed, query: row.query, base: rev }).then((result) => {
      const failed = actionErrorMessage(result)
      if (failed) {
        setViewError(failed)
        return
      }
      setSaved((list) => list.filter((item) => item.name !== trimmed).concat([row]))
      setAsk(false)
      void load(trimmed)
    })
  }
  const remove = (row: Row, where: "board" | "browser") => {
    setViewError(null)
    if (where === "browser") {
      const next = readLocal().filter((item) => item.name !== row.name)
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
      setMore("")
      setToast({ row, where: "browser" })
      return
    }
    if (!write) return
    void client.postAction({ action: "delete_view", name: row.name, base: rev }).then(async (result) => {
      const failed = actionErrorMessage(result)
      if (failed) { setViewError(failed); return }
      setMore("")
      await load(undefined, row.name)
      setSaved((list) => list.filter((item) => item.name !== row.name))
      setToast({ row, where: "board" })
    })
  }
  const renameRow = (row: Row, where: "board" | "browser", nextName: string) => {
    const trimmed = nextName.trim()
    if (!trimmed || trimmed === row.name) { setRenaming(""); return }
    setViewError(null)
    if (where === "browser") {
      const next = readLocal().map((item) => item.name === row.name ? { ...item, name: trimmed } : item)
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
      setRenaming("")
      setMore("")
      return
    }
    if (!write) { setRenaming(""); return }
    void client.postAction({ action: "save_view", name: trimmed, query: row.query, base: rev, renameFrom: row.name }).then((result) => {
      const failed = actionErrorMessage(result)
      if (failed) { setViewError(failed); setRenaming(""); return }
      setRenaming("")
      setMore("")
      void load(trimmed)
    })
  }
  const copyLink = (row: Row) => {
    const params = new URLSearchParams(row.query.replace(/^\?/, ""))
    if (params.get("tab") === "roadmap") { params.delete("tab"); params.set("view", "roadmap") }
    const query = params.toString()
    const url = `${location.origin}/board${query ? `?${query}` : ""}`
    void navigator.clipboard?.writeText(url)
    setMore("")
  }
  const undoToast = () => {
    if (!toast) return
    if (toast.where === "browser") {
      const next = readLocal().filter((item) => item.name !== toast.row.name).concat([toast.row])
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
      setToast(null)
      return
    }
    void client.postAction({ action: "save_view", name: toast.row.name, query: toast.row.query, base: rev }).then((result) => {
      const failed = actionErrorMessage(result)
      if (failed) { setViewError(failed); return }
      setSaved((list) => list.filter((item) => item.name !== toast.row.name).concat([toast.row]))
      setToast(null)
      void load(toast.row.name)
    })
  }
  const ink = theme.colors.ink
  const btn = { color: ink, background: "transparent", border: "none", padding: 0, font: "inherit", cursor: "pointer", textAlign: "left" as const }
  const rowBtn = (row: Row, where: "board" | "browser") => (
    <li key={`${where}:${row.name}`} role="none" style={{ display: "flex" }}>
      {renaming === row.name ? (
        <input
          data-view-rename={row.name}
          aria-label={`Rename ${row.name}`}
          defaultValue={row.name}
          ref={(node) => {
            if (!node) return
            const commit = () => renameRow(row, where, node.value)
            node.addEventListener("blur", commit)
            return () => node.removeEventListener("blur", commit)
          }}
          onKeyDown={(event) => { if (event.key === "Enter") (event.target as HTMLInputElement).blur() }}
          style={{ color: ink, background: theme.colors.surface1, border: `1px solid ${theme.colors.border}` }}
        />
      ) : (
        <button type="button" role="menuitemradio" data-view={row.name} aria-checked={label === row.name} onClick={() => pick(row)} style={btn}>
          {row.name}{row.query.includes("q=") ? ` search "${new URLSearchParams(row.query).get("q") ?? ""}"` : ""}
        </button>
      )}
      <button type="button" role="menuitem" data-view-more={row.name} aria-label={`More actions for ${row.name}`} title={write || where === "browser" ? "" : READ_ONLY} onClick={() => setMore(row.name)} style={btn}>More</button>
      {more === row.name ? (
        <span data-view-actions role="none">
          <button type="button" role="menuitem" data-view-rename-start={row.name} onClick={() => setRenaming(row.name)} style={btn}>Rename</button>
          <button type="button" role="menuitem" data-view-move={row.name} onClick={() => { if (where === "browser") shareLocal(row); else keepLocal(row) }} style={btn}>{where === "board" ? "Keep only in this browser" : "Share to this board"}</button>
          <button type="button" role="menuitem" data-view-default={row.name} onClick={() => { localStorage.setItem(DEFAULT, where === "board" ? `board:${row.name}` : row.name); setMore("") }} style={btn}>Open this view by default</button>
          <button type="button" role="menuitem" data-view-link={row.name} onClick={() => copyLink(row)} style={btn}>Copy link</button>
          <button type="button" role="menuitem" data-view-delete={row.name} aria-label={`Delete view ${row.name}`} disabled={!canWrite && where === "board"} title={!canWrite && where === "board" ? READ_ONLY : ""} onClick={() => remove(row, where)} style={btn}>Delete</button>
        </span>
      ) : null}
    </li>
  )
  return (
    <div className="view-pop" style={{ color: ink }}>
      <button type="button" data-marker="views" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)} style={btn}>{`View ${label}`}</button>
      {open ? (
        <ul className="menu" role="menu" style={{ color: ink, background: theme.colors.surface1 }}>
          {applied && norm(saved.concat(mine).find((row) => row.name === applied)?.query ?? storedQuery()) !== current ? <li role="none" data-view-edited>Current: {applied} · 1 filter changed <button type="button" role="menuitem" data-view-reset onClick={() => { const row = saved.concat(mine).find((item) => item.name === applied); const query = row?.query || storedQuery(); if (query) onApply(query) }} style={btn}>Reset</button></li> : null}
          <li role="none">Built in</li>
          <li role="none"><button type="button" role="menuitemradio" data-view="All work" aria-checked={label === "All work"} onClick={() => { selectedWhileLoading.current = true; onApply(""); setOpen(false) }} style={btn}>All work</button></li>
          {saved.length ? <li role="none">On this board · everyone</li> : null}
          {saved.map((row) => rowBtn(row, "board"))}
          {mine.length ? <li role="none">Only in this browser</li> : null}
          {mine.map((row) => rowBtn(row, "browser"))}
          {loaded && !saved.length && !mine.length ? <li role="none" data-view-hint>No saved views yet. Set filters on the board, then save them here, for everyone on this board or only in this browser.</li> : null}
          <li role="none"><button type="button" role="menuitem" data-save-current onClick={() => { setOpen(false); setAsk(true); setName(""); setWho(canWrite ? "board" : "browser"); setViewError(null) }} style={btn}>Save current view...</button></li>
        </ul>
      ) : null}
      {ask ? (
        <div role="dialog" aria-label="Save view" style={{ color: ink, background: theme.colors.surface1 }}>
          <input id="field-name" aria-label="View name" value={name} onInput={(event) => setName((event.target as HTMLInputElement).value)} style={{ color: ink, background: theme.colors.surface1, border: `1px solid ${theme.colors.border}` }} />
          <label style={{ color: ink }}><input type="radio" name="view-who" data-view-who="board" disabled={!canWrite} title={canWrite ? "" : READ_ONLY} checked={who === "board"} onChange={() => { if (canWrite) setWho("board") }} /> On this board</label>
          <button type="button" data-view-who="browser" data-on={who === "browser" ? "1" : "0"} onClick={() => setWho("browser")} style={btn}>Only in this browser</button>
          <button type="button" data-view-save onClick={save} style={btn}>Save</button>
          {viewError ? <p role="alert" data-view-error>{viewError}</p> : null}
        </div>
      ) : null}
      {!ask && viewError ? <p role="alert" data-view-error style={{ color: theme.colors.danger }}>{viewError}</p> : null}
      {toast ? <button type="button" data-toast-undo onClick={undoToast} style={btn}>Undo</button> : null}
    </div>
  )
}
