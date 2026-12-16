import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks"
import { getJson, postAction, writeMode } from "./data.ts"
import { hashSearch } from "./route.ts"
import { Dialog } from "./ui/dialog.tsx"
import { Field } from "./ui/field.tsx"
import { toast } from "./ui/toast.tsx"
import { BOARD_QUERY_KEYS, BUILTIN_VIEW, READ_ONLY_VIEWS, activeViewName, capturedQuery, changedFilters, keepBoardQuery, viewGroups, viewSummary } from "../../view-query.ts"

type Row = { name: string; query: string }
const LOCAL = "openboard.views"
const CURRENT = "openboard.view.current"
const DEFAULT = "openboard.view.default"
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

function readLocal(): Row[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL) || "[]") as unknown
    return Array.isArray(parsed) ? parsed.filter((row): row is Row => !!row && typeof row.name === "string" && typeof row.query === "string") : []
  } catch { return [] }
}

function writeLocal(rows: Row[]): boolean {
  try { localStorage.setItem(LOCAL, JSON.stringify(rows)); return true } catch { toast("This browser could not update saved views."); return false }
}

function remember(name: string) {
  try {
    if (!name || sameName(name, BUILTIN_VIEW)) sessionStorage.removeItem(CURRENT)
    else sessionStorage.setItem(CURRENT, name)
  } catch { /* private mode */ }
}

function readDefault(): string {
  try { return localStorage.getItem(DEFAULT) ?? "" } catch { return "" }
}

export function storedDefault(): { scope: "board" | "browser"; name: string } | null {
  const raw = readDefault()
  if (!raw) return null
  if (raw.startsWith("board:")) return { scope: "board", name: raw.slice(6) }
  return { scope: "browser", name: raw }
}

export function localViewQuery(name: string): string | null {
  return readLocal().find((row) => sameName(row.name, name))?.query ?? null
}

export function explicitBoardFilters(hash: string): boolean {
  const params = hashSearch(hash).params
  return BOARD_QUERY_KEYS.some((key) => params.has(key))
}

export function boardHashWithView(hash: string, query: string): string {
  const { path, params } = hashSearch(hash)
  const incoming = new URLSearchParams(keepBoardQuery(query))
  for (const key of BOARD_QUERY_KEYS) { params.delete(key); const value = incoming.get(key); if (value) params.set(key, value) }
  const body = params.toString()
  return path.startsWith("/") ? `#${path}${body ? `?${body}` : ""}` : body ? `#${body}` : "#"
}

function defaultKey(where: "board" | "browser", name: string): string {
  return where === "board" ? `board:${name}` : name
}

function remembered(): string {
  try { return sessionStorage.getItem(CURRENT) ?? "" } catch { return "" }
}

export function ViewMenu({ tab, tabLabel }: { tab: string; tabLabel: string }) {
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState(false)
  const [saved, setSaved] = useState<Row[]>([])
  const [rev, setRev] = useState("0")
  const [mine, setMine] = useState(readLocal)
  const [hash, setHash] = useState(location.hash)
  const [name, setName] = useState("")
  const [who, setWho] = useState("board")
  const [err, setErr] = useState("")
  const [more, setMore] = useState("")
  const [renaming, setRenaming] = useState("")
  const [fallback, setFallback] = useState(remembered)
  const btn = useRef<HTMLButtonElement>(null)
  const openRef = useRef(open)
  openRef.current = open
  const write = writeMode.value
  const pull = async (want?: string, gone?: string) => {
    for (let i = 0; i < 30; i++) {
      try {
        const row = await getJson("/api/views") as { saved?: Row[]; rev?: string }
        const list = row.saved ?? []
        const ready = want ? list.some((item) => sameName(item.name, want)) : gone ? !list.some((item) => sameName(item.name, gone)) : true
        if (ready || i === 29) { setSaved(list); setRev(row.rev ?? "0"); return list }
      } catch { /* retry */ }
      await new Promise((resolve) => setTimeout(resolve, 40))
    }
    return []
  }
  useEffect(() => {
    const sync = () => setHash(location.hash)
    window.addEventListener("hashchange", sync)
    let stop = false
    void getJson("/api/views").then((body) => {
      if (stop) return
      const row = body as { saved?: Row[]; rev?: string }
      setSaved(row.saved ?? [])
      setRev(row.rev ?? "0")
    }).catch(() => { if (!stop) { setSaved([]); setRev("0") } })
    return () => { stop = true; window.removeEventListener("hashchange", sync) }
  }, [])
  useLayoutEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (!openRef.current || event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setMore("")
      btn.current?.focus()
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
  }, [open])
  const rows = [...saved, ...mine]
  const label = activeViewName(hashSearch(hash).params.toString(), tab, rows)
  const current = rows.find((row) => sameName(row.name, fallback)) ?? rows.find((row) => sameName(row.name, label) && label !== BUILTIN_VIEW)
  const delta = current ? changedFilters(capturedQuery(hash, tab), current.query) : 0
  const edited = Boolean(current && delta > 0)
  const apply = (query: string, picked?: string) => {
    const next = boardHashWithView(location.hash, query)
    if (picked !== undefined) { remember(picked); setFallback(picked) }
    if (location.hash !== next) location.hash = next
    setHash(next)
    setOpen(false)
    setMore("")
  }
  const refuse = (result: { status: number; outcome: string }) => {
    if (result.status === 409) toast("Saved views changed. Reload and try again.")
    else toast(result.outcome || "Could not update the view.")
    void pull()
  }
  const saveBoard = (row: Row, extra: Record<string, unknown> = {}) => postAction({ action: "save_view", name: row.name, query: row.query, base: rev, ...extra }).then(async (result) => {
    if (result.status !== 202) { refuse(result); return false }
    setSaved((list) => {
      const next = list.filter((item) => !sameName(item.name, row.name) && !sameName(item.name, String(extra.renameFrom ?? "")))
      return [...next, row]
    })
    await pull(row.name)
    return true
  })
  const remove = (row: Row, where: "board" | "browser") => {
    if (!write && where === "board") return
    const putBack = () => {
      if (where === "browser") { const next = [...readLocal().filter((item) => !sameName(item.name, row.name)), row]; if (writeLocal(next)) setMine(next) }
      else void saveBoard(row)
    }
    if (where === "browser") {
      const next = readLocal().filter((item) => !sameName(item.name, row.name))
      if (!writeLocal(next)) return
      setMine(next)
    } else {
      void postAction({ action: "delete_view", name: row.name, base: rev }).then((result) => {
        if (result.status !== 202) { refuse(result); return }
        setSaved((list) => list.filter((item) => !sameName(item.name, row.name)))
        void pull(undefined, row.name)
        toast(`Deleted ${row.name}`, putBack)
      })
      setMore("")
      return
    }
    setMore("")
    toast(`Deleted ${row.name}`, putBack)
  }
  const move = (row: Row, where: "board" | "browser") => {
    if (!write) return
    if (where === "board") {
      void saveBoard(row).then((ok) => {
        if (!ok) return
        const next = readLocal().filter((item) => !sameName(item.name, row.name))
        if (writeLocal(next)) setMine(next)
      })
    } else {
      const local = readLocal()
      const index = local.findIndex((item) => sameName(item.name, row.name))
      const next = local.slice()
      if (index >= 0) next[index] = row
      else next.push(row)
      if (!writeLocal(next)) return
      setMine(next)
      void postAction({ action: "delete_view", name: row.name, base: rev }).then((result) => {
        if (result.status !== 202) refuse(result)
        else { setSaved((list) => list.filter((item) => !sameName(item.name, row.name))); void pull(undefined, row.name) }
      })
    }
    setMore("")
  }
  const rename = (row: Row, where: "board" | "browser", nextName: string) => {
    const trimmed = nextName.trim()
    if (!trimmed || trimmed.length > 60) { setErr("A view name is 1 to 60 characters."); return }
    if (sameName(trimmed, BUILTIN_VIEW)) { setErr("All work is built in."); return }
    if (sameName(trimmed, row.name)) { setRenaming(""); return }
    if (where === "browser") {
      const local = readLocal().map((item) => sameName(item.name, row.name) ? { name: trimmed, query: row.query } : item)
      if (!writeLocal(local)) return
      setMine(local)
    } else if (write) void saveBoard({ name: trimmed, query: row.query }, { renameFrom: row.name })
    if (sameName(fallback, row.name)) { remember(trimmed); setFallback(trimmed) }
    setRenaming("")
    setMore("")
  }
  const copyLink = (row: Row) => {
    const { path } = hashSearch(location.hash)
    const params = new URLSearchParams(keepBoardQuery(row.query))
    const body = params.toString()
    const hash = path.startsWith("/") ? `#${path}${body ? `?${body}` : ""}` : body ? `#${body}` : "#"
    const url = `${location.origin}${location.pathname}${location.search}${hash}`
    void navigator.clipboard?.writeText(url).then(() => toast("Link copied")).catch(() => toast(url))
    setMore("")
  }
  const setDefault = (row: Row, where: "board" | "browser") => {
    const key = defaultKey(where, row.name)
    try {
      if (readDefault() === key) localStorage.removeItem(DEFAULT)
      else localStorage.setItem(DEFAULT, key)
    } catch { toast("This browser could not store the default view.") }
    setMore("")
    setMine(readLocal())
  }
  const save = () => {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 60 || /\p{Cc}/u.test(name)) { setErr("A view name is 1 to 60 characters."); return }
    if (sameName(trimmed, BUILTIN_VIEW)) { setErr("All work is built in."); return }
    const query = capturedQuery(hash, tab)
    if (who === "browser") {
      const local = readLocal()
      const index = local.findIndex((row) => sameName(row.name, trimmed))
      if (index < 0 && local.length >= 50) { toast("This browser keeps at most 50 saved views."); return }
      const next = local.slice()
      if (index >= 0) next[index] = { name: trimmed, query }
      else next.push({ name: trimmed, query })
      if (!writeLocal(next)) return
      setMine(next)
      setAsk(false)
      return
    }
    if (!write) return
    void saveBoard({ name: trimmed, query }).then((ok) => { if (ok) setAsk(false) })
  }
  const groups = viewGroups(saved.length, mine.length)
  const saves = viewSummary(capturedQuery(hash, tab)) || tabLabel
  const openActions = (event: Event, row: string) => {
    event.preventDefault()
    event.stopPropagation()
    setMore(row)
    setRenaming("")
  }
  const rowView = (row: Row, where: "board" | "browser") => {
    const on = Boolean(current && sameName(current.name, row.name))
    const summary = viewSummary(row.query)
    return (
      <li class="view-row" role="none" key={`${where}:${row.name}`} onKeyDown={(event) => { if (event.key === "F10" && event.shiftKey) openActions(event, row.name) }}>
        {renaming === row.name ? <input class="view-rename" data-view-rename={row.name} defaultValue={row.name} aria-label={`Rename ${row.name}`} onKeyDown={(event) => { const value = (event.target as HTMLInputElement).value; if (event.key === "Enter") rename(row, where, value); if (event.key === "Escape") setRenaming("") }} onBlur={(event) => rename(row, where, (event.target as HTMLInputElement).value)} /> : (
          <button type="button" role="menuitemradio" data-view={row.name} aria-checked={on ? "true" : "false"} onClick={() => apply(row.query, row.name)}>
            <span class="view-mark" aria-hidden="true">{on ? "✓" : ""}</span>
            <span class="view-scope" aria-hidden="true">{where === "board" ? "▦" : "▢"}</span>
            <span class="view-copy"><span>{row.name}</span>{summary ? <span class="view-sum">{summary}</span> : null}</span>
          </button>
        )}
        <button type="button" role="menuitem" class="view-more" data-view-more={row.name} aria-haspopup="menu" aria-label={`Actions for ${row.name}`} title={write || where === "browser" ? `Actions for ${row.name}` : READ_ONLY_VIEWS} onClick={(event) => openActions(event, row.name)} onKeyDown={(event) => { if (event.key === "F10" && event.shiftKey) openActions(event, row.name) }}>⋯</button>
        {more === row.name ? <ul class="menu view-actions" role="menu" data-view-actions>
          <li role="none"><button type="button" role="menuitem" data-view-rename-start={row.name} disabled={where === "board" && !write} title={where === "board" && !write ? READ_ONLY_VIEWS : "Rename"} onClick={() => { setRenaming(row.name); setErr("") }}>Rename</button></li>
          <li role="none"><button type="button" role="menuitem" data-view-move={row.name} disabled={!write} title={write ? "" : READ_ONLY_VIEWS} onClick={() => move(row, where === "board" ? "browser" : "board")}>{where === "board" ? "Keep only in this browser" : "Share to this board"}</button></li>
          <li role="none"><button type="button" role="menuitemcheckbox" data-view-default={row.name} aria-checked={readDefault() === defaultKey(where, row.name) ? "true" : "false"} onClick={() => setDefault(row, where)}>Open this view by default</button></li>
          <li role="none"><button type="button" role="menuitem" data-view-link={row.name} onClick={() => copyLink(row)}>Copy link</button></li>
          <li role="none"><button type="button" role="menuitem" data-view-delete={row.name} aria-label={`Delete view ${row.name}`} disabled={where === "board" && !write} title={where === "board" && !write ? READ_ONLY_VIEWS : `Delete view ${row.name}`} onClick={() => remove(row, where)}>Delete</button></li>
        </ul> : null}
      </li>
    )
  }
  return (
    <div class="view-pop">
      <button ref={btn} type="button" class="domain-switch" data-marker="views" aria-haspopup="menu" aria-expanded={open ? "true" : "false"} onClick={() => { setOpen((value) => !value); setMore("") }}>
        <span>View {label}</span>{edited ? <span class="view-dirty" data-view-dirty aria-hidden="true" /> : null}<span aria-hidden="true">▾</span>
      </button>
      {open ? <ul class="menu" role="menu">
        {edited && current ? <li class="view-edited" role="none" data-view-edited>Current: {current.name} · {delta} {delta === 1 ? "filter" : "filters"} changed <button type="button" role="menuitem" data-view-update disabled={!write && saved.some((row) => sameName(row.name, current.name))} title={write ? "Update" : READ_ONLY_VIEWS} onClick={() => { if (saved.some((row) => sameName(row.name, current.name))) void saveBoard({ name: current.name, query: capturedQuery(hash, tab) }); else { const next = readLocal().map((row) => sameName(row.name, current.name) ? { name: row.name, query: capturedQuery(hash, tab) } : row); if (writeLocal(next)) { setMine(next); setFallback(current.name) } } }}>Update</button> <button type="button" role="menuitem" data-view-reset onClick={() => apply(current.query, current.name)}>Reset</button></li> : null}
        <li class="view-kicker" role="none">Built in</li>
        <li role="none"><button type="button" role="menuitemradio" data-view="All work" aria-checked={!edited && label === BUILTIN_VIEW ? "true" : "false"} onClick={() => apply("", "")}><span class="view-mark" aria-hidden="true">{!edited && label === BUILTIN_VIEW ? "✓" : ""}</span><span>All work</span></button></li>
        {groups.board ? <li class="view-kicker" role="none">On this board · everyone</li> : null}
        {groups.board ? saved.map((row) => rowView(row, "board")) : null}
        {groups.browser ? <li class="view-kicker" role="none">Only in this browser</li> : null}
        {groups.browser ? mine.map((row) => rowView(row, "browser")) : null}
        {groups.hint ? <li class="view-hint" role="none" data-view-hint>No saved views yet. Set filters on the board, then save them here, for everyone on this board or only in this browser.</li> : null}
        <li class="view-foot" role="none"><button type="button" role="menuitem" data-save-current title="Save current view" onClick={() => { setOpen(false); setAsk(true); setName(""); setErr(""); setWho(write ? "board" : "browser") }}>Save current view...</button></li>
      </ul> : null}
      {ask ? <Dialog title="Save current view" bare onClose={() => setAsk(false)}>
        <Field label="Name" value={name} hint={err} onChange={(value) => { setName(value); setErr("") }} />
        <p class="view-saves" data-view-saves>Saves: {saves}</p>
        <fieldset class="view-who">
          <legend>Who sees it</legend>
          <label class={who === "board" ? "is-on" : ""}><input type="radio" name="view-who" data-view-who="board" disabled={!write} title={write ? "This board" : READ_ONLY_VIEWS} checked={who === "board"} onChange={() => { if (write) setWho("board") }} /> This board</label>
          <label class={who === "browser" ? "is-on" : ""}><input type="radio" name="view-who" data-view-who="browser" checked={who === "browser"} onChange={() => setWho("browser")} /> Only this browser</label>
        </fieldset>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" onClick={() => setAsk(false)}>Cancel</button>
          <button type="button" class="btn btn-accent" data-view-save onClick={save}>Save view</button>
        </div>
      </Dialog> : null}
      {err && renaming ? <p role="alert" class="view-err">{err}</p> : null}
    </div>
  )
}
