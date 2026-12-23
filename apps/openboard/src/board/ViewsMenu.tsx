import { useEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { Dialog } from "../components/ui"
import { useInstances } from "../instances/context"
import { actionErrorMessage } from "./card-model"
import {
  applyDefaultView,
  explicitRouteState,
  mergeViewQuery,
  norm,
  shouldConfirmBoardDelete,
  shouldConfirmBoardSave,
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
  try {
    const rows = JSON.parse(localStorage.getItem(LOCAL) || "[]")
    return Array.isArray(rows) ? rows.filter((row): row is Row => !!row && typeof row === "object" && typeof (row as Row).name === "string" && typeof (row as Row).query === "string") : []
  } catch { return [] }
}
function storedQuery(): string {
  try { return String(JSON.parse(sessionStorage.getItem("ob-view") || "{}").query || "") } catch { return "" }
}

export function ViewsMenu({ write, onApply }: { write: boolean; onApply: (query: string) => void }) {
  const { client, token, active, generation } = useInstances()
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
  const viewsBtnRef = useRef<HTMLButtonElement>(null)
  const bootDefaultOnce = useRef(false)
  const selectedWhileLoading = useRef(false)
  const onApplyRef = useRef(onApply)
  onApplyRef.current = onApply
  const genRef = useRef(generation)
  genRef.current = generation
  const loadCtrlRef = useRef<AbortController | null>(null)
  const hdr = () => ({ headers: { Authorization: `Bearer ${token}` } })
  const here = () => (web() && typeof location !== "undefined" ? norm(location.search.slice(1)) : "")
  const putMine = (next: Row[]) => {
    try { localStorage.setItem(LOCAL, JSON.stringify(next)); setMine(next); return true }
    catch { setViewError("Browser storage is unavailable."); return false }
  }
  const fail = (result: any) => {
    const failed = actionErrorMessage(result)
    if (failed) setViewError(failed)
    if (result?.status === 409 || result?.code === "stale") void load()
    return failed
  }
  const load = (want?: string, gone?: string, wantQuery?: string, afterRev?: string) => {
    if (!token) return Promise.resolve({ rev: "", list: [] as Row[], ok: false })
    loadCtrlRef.current?.abort()
    const ctrl = new AbortController()
    loadCtrlRef.current = ctrl
    const gen = genRef.current
    const stale = () => ctrl.signal.aborted || genRef.current !== gen
    return (async () => {
      for (let i = 0, n = want || gone ? 100 : 40; i < n; i++) {
        if (stale()) return { rev: "", list: [] as Row[], ok: false }
        try {
          const body = await fetch(`${active.baseUrl}/api/views`, { ...hdr(), signal: ctrl.signal }).then((r) => {
            if (!r.ok) throw new Error()
            return r.json()
          }) as { saved?: Row[]; rev?: string }
          if (stale()) return { rev: "", list: [] as Row[], ok: false }
          const list = body.saved ?? []
          const nextRev = body.rev ?? ""
          const ready = want
            ? wantQuery != null
              ? shouldConfirmBoardSave({ name: want, query: wantQuery }, list, nextRev, afterRev)
              : list.some((x) => x.name === want)
            : gone ? shouldConfirmBoardDelete(gone, list) : true
          if (ready || i === n - 1) {
            setSaved(list); setRev(nextRev); setLoaded(true)
            return { rev: nextRev, list, ok: true }
          }
        } catch { if (stale()) return { rev: "", list: [] as Row[], ok: false } }
        await new Promise((r) => setTimeout(r, 50))
      }
      if (!stale()) setLoaded(true)
      return { rev: "", list: [] as Row[], ok: false }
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
    loadCtrlRef.current?.abort()
    setSaved([]); setRev(""); setLoaded(false); setOpen(false); setAsk(false); setMore(""); setViewError(null); setToast(null); bootDefaultOnce.current = false
    if (!token || !web()) return
    const ctrl = new AbortController()
    fetch(`${active.baseUrl}/api/snapshot`, { ...hdr(), signal: ctrl.signal }).then((r) => r.json()).then((body: { write?: boolean }) => {
      if (!ctrl.signal.aborted && body.write !== true) setCanWrite(false)
    }).catch(() => { if (!ctrl.signal.aborted) setCanWrite(false) })
    return () => { ctrl.abort(); loadCtrlRef.current?.abort() }
  }, [token, active.baseUrl, active.id, generation])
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
    if (!putMine(readLocal().filter((x) => x.name !== row.name).concat([row]))) return
    void client.postAction({ action: "delete_view", name: row.name, base: rev }).then(async (result) => {
      if (fail(result)) return
      await load(undefined, row.name)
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
      let boot = ""; try { boot = sessionStorage.getItem("ob-boot-query") || "" } catch { /* private */ }
      if (explicitRouteState(location.search, boot)) {
        if (!location.hash && boot && explicitRouteState(location.search, "")) {
          try { sessionStorage.removeItem("ob-boot-query") } catch { /* private mode */ }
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
      let key = ""; try { key = localStorage.getItem(DEFAULT) || "" } catch { /* private */ }
      if (!key) { bootDefaultOnce.current = true; return }
      const local = readLocal().find((row) => row.name === key)
      if (local) { reveal(local.query); return }
      if (key.startsWith("board:")) {
        if (!token) return
        fetch(`${active.baseUrl}/api/views`, hdr()).then((r) => r.json()).then((body: { saved?: Row[] }) => {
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
    return () => {
      stop = true
      window.removeEventListener("hashchange", bootDefault)
      if (location.pathname !== "/board" && location.pathname !== "/") {
        try { sessionStorage.removeItem("ob-boot-query") } catch { /* private mode */ }
      }
    }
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
    const el = document.getElementById("field-name") as HTMLInputElement | null
    const trimmed = (el?.value || name).trim()
    if (!trimmed) return
    setViewError(null)
    if (who === "browser") {
      if (!putMine(readLocal().filter((row) => row.name !== trimmed).concat([{ name: trimmed, query: current }]))) return
      setAsk(false)
      return
    }
    if (!write) return
    const row = { name: trimmed, query: current || here() }
    const base = rev
    const afterRev = saved.some((x) => x.name === trimmed) ? base : undefined
    void client.postAction({ action: "save_view", name: trimmed, query: row.query, base }).then((result) => {
      if (fail(result)) return
      setSaved((list) => list.filter((x) => x.name !== trimmed).concat([row]))
      setAsk(false)
      void load(trimmed, undefined, row.query, afterRev)
    })
  }
  const remove = (row: Row, where: Where) => {
    setViewError(null)
    if (where === "browser") {
      if (!putMine(readLocal().filter((x) => x.name !== row.name))) return
      setMore("")
      setToast({ row, where: "browser" })
      return
    }
    if (!write) return
    void client.postAction({ action: "delete_view", name: row.name, base: rev }).then(async (result) => {
      if (fail(result)) return
      setMore("")
      const synced = await load(undefined, row.name)
      if (synced.ok && shouldConfirmBoardDelete(row.name, synced.list)) setToast({ row, where: "board" })
      else setViewError("Delete is still waiting on the server")
    })
  }
  const renameRow = (row: Row, where: Where, nextName: string) => {
    const trimmed = nextName.trim()
    if (!trimmed || trimmed === row.name) { setRenaming(""); return }
    setViewError(null)
    if (where === "browser") {
      if (!putMine(readLocal().map((x) => x.name === row.name ? { ...x, name: trimmed } : x))) return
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
      if (!putMine(readLocal().filter((x) => x.name !== toast.row.name).concat([toast.row]))) return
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
  const closeAsk = () => { setAsk(false); setViewError(null); queueMicrotask(() => viewsBtnRef.current?.focus()) }
  const b = (p: Record<string, unknown>, kids: any) => <button type="button" {...p}>{kids}</button>
  const rowBtn = (row: Row, where: Where) => (
    <li key={`${where}:${row.name}`} role="none" className="row">
      {renaming === row.name ? (
        <input className="field" data-view-rename={row.name} aria-label={`Rename ${row.name}`} defaultValue={row.name}
          ref={(node) => {
            if (!node) return
            const commit = () => renameRow(row, where, node.value)
            node.addEventListener("blur", commit)
            return () => node.removeEventListener("blur", commit)
          }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur() }} />
      ) : b({ role: "menuitemradio", "data-view": row.name, "aria-checked": label === row.name, onClick: () => pick(row) },
        row.name + (row.query.includes("q=") ? ` search "${new URLSearchParams(row.query).get("q") ?? ""}"` : ""))}
      {b({ role: "menuitem", "data-view-more": row.name, "aria-label": `More actions for ${row.name}`, title: write || where === "browser" ? "" : READ_ONLY, onClick: () => setMore(`${where}:${row.name}`) }, "More")}
      {more === `${where}:${row.name}` ? (
        <span data-view-actions role="none">
          {b({ role: "menuitem", "data-view-rename-start": row.name, onClick: () => setRenaming(row.name) }, "Rename")}
          {b({ role: "menuitem", "data-view-move": row.name, onClick: () => { if (where === "browser") shareLocal(row); else keepLocal(row) } }, where === "board" ? "Keep only in this browser" : "Share to this board")}
          {b({ role: "menuitem", "data-view-default": row.name, onClick: () => { try { localStorage.setItem(DEFAULT, where === "board" ? `board:${row.name}` : row.name) } catch { /* private */ } setMore("") } }, "Open this view by default")}
          {b({ role: "menuitem", "data-view-link": row.name, onClick: () => copyLink(row) }, "Copy link")}
          {b({ role: "menuitem", "data-view-delete": row.name, "aria-label": `Delete view ${row.name}`, disabled: !canWrite && where === "board", title: !canWrite && where === "board" ? READ_ONLY : "", onClick: () => remove(row, where) }, "Delete")}
        </span>
      ) : null}
    </li>
  )
  const all = saved.concat(mine)
  return (
    <div className="view-pop" style={{ position: "relative" }}>
      {b({ "data-marker": "views", ref: viewsBtnRef, "aria-haspopup": "menu", "aria-expanded": open, className: "btn btn-secondary btn-sm", onClick: () => setOpen((v) => !v) }, `View ${label}`)}
      {open ? (
        <ul className="menu" role="menu">
          {applied && norm(all.find((row) => row.name === applied)?.query ?? storedQuery()) !== current ? (
            <li role="none" data-view-edited>Current: {applied} · 1 filter changed {b({ role: "menuitem", "data-view-reset": "", onClick: () => { const row = all.find((x) => x.name === applied); const query = row?.query ?? storedQuery(); if (query != null) onApply(query) } }, "Reset")}</li>
          ) : null}
          <li role="none">Built in</li>
          <li role="none">{b({ role: "menuitemradio", "data-view": "All work", "aria-checked": label === "All work", onClick: () => { selectedWhileLoading.current = true; onApply(""); setOpen(false) } }, "All work")}</li>
          {saved.length ? <li role="none">On this board · everyone</li> : null}
          {saved.map((row) => rowBtn(row, "board"))}
          {mine.length ? <li role="none">Only in this browser</li> : null}
          {mine.map((row) => rowBtn(row, "browser"))}
          {loaded && !saved.length && !mine.length ? <li role="none" data-view-hint>No saved views yet. Filter the board, then save.</li> : null}
          <li role="none">{b({ role: "menuitem", "data-save-current": "", onClick: () => { viewsBtnRef.current?.focus(); setOpen(false); setAsk(true); setName(""); setWho(canWrite ? "board" : "browser"); setViewError(null) } }, "Save current view...")}</li>
        </ul>
      ) : null}
      <Dialog open={ask} title="Save view" focusSelector="#field-name" asSheet={false} className="dialog" onClose={closeAsk}>
        <input id="field-name" className="field" aria-label="View name" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} style={{ width: "100%" }} />
        <fieldset className="view-who">
          <legend>Who sees it</legend>
          <label><input type="radio" name="view-who" data-view-who="board" disabled={!canWrite} title={canWrite ? "" : READ_ONLY} checked={who === "board"} onChange={() => { if (canWrite) setWho("board") }} /> On this board</label>
          <label><input type="radio" name="view-who" data-view-who="browser" checked={who === "browser"} onChange={() => setWho("browser")} /> Only in this browser</label>
        </fieldset>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={closeAsk}>Cancel</button>
          {b({ "data-view-save": "", className: "btn btn-accent btn-sm", onClick: save }, "Save")}
        </div>
        {viewError ? <p role="alert" data-view-error>{viewError}</p> : null}
      </Dialog>
      {!ask && viewError ? <p role="alert" data-view-error className="fb-hint err">{viewError}</p> : null}
      {toast ? b({ "data-toast-undo": "", onClick: undoToast }, "Undo") : null}
    </div>
  )
}
