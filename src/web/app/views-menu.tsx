import { useEffect, useState } from "preact/hooks"
import { getJson, postAction, writeMode } from "./data.ts"
import { hashSearch } from "./route.ts"
import { Dialog } from "./ui/dialog.tsx"
import { Field } from "./ui/field.tsx"
import { toast } from "./ui/toast.tsx"
import { READ_ONLY_VIEWS, capturedQuery, keepBoardQuery, viewSummary } from "../../view-query.ts"

type Row = { name: string; query: string }
const LOCAL = "openboard.views"

function readLocal(): Row[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL) || "[]") as unknown
    return Array.isArray(parsed) ? parsed.filter((row): row is Row => !!row && typeof row.name === "string" && typeof row.query === "string") : []
  } catch { return [] }
}

export function ViewMenu({ tab, tabLabel }: { tab: string; tabLabel: string }) {
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState(false)
  const [saved, setSaved] = useState<Row[]>([])
  const [mine, setMine] = useState<Row[]>([])
  const [hash, setHash] = useState(location.hash)
  const [name, setName] = useState("")
  const [who, setWho] = useState("board")
  const [err, setErr] = useState("")
  const write = writeMode.value
  useEffect(() => {
    const sync = () => setHash(location.hash)
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [])
  useEffect(() => {
    if (!open) return
    setMine(readLocal())
    let stop = false
    void getJson("/api/views").then((body) => { if (!stop) setSaved((body as { saved?: Row[] }).saved ?? []) }).catch(() => { if (!stop) setSaved([]) })
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false) } }
    window.addEventListener("keydown", onKey)
    return () => { stop = true; window.removeEventListener("keydown", onKey) }
  }, [open])
  const current = keepBoardQuery(hashSearch(hash).params.toString())
  const label = (current && [...saved, ...mine].find((row) => keepBoardQuery(row.query) === current)?.name) || "All work"
  const apply = (query: string) => {
    const { path, params } = hashSearch(location.hash)
    for (const key of ["scope", "q", "tab"]) params.delete(key)
    const incoming = new URLSearchParams(keepBoardQuery(query))
    for (const key of ["scope", "q", "tab"]) { const value = incoming.get(key); if (value) params.set(key, value) }
    const body = params.toString()
    const next = path.startsWith("/") ? `#${path}${body ? `?${body}` : ""}` : body ? `#${body}` : "#"
    if (location.hash !== next) location.hash = next
    setHash(next)
    setOpen(false)
  }
  const remove = (row: Row, where: "board" | "browser") => {
    if (!write) return
    if (where === "browser") {
      const next = readLocal().filter((item) => item.name.toLowerCase() !== row.name.toLowerCase())
      try { localStorage.setItem(LOCAL, JSON.stringify(next)); setMine(next) } catch { toast("This browser could not update saved views.") }
      return
    }
    void postAction({ action: "delete_view", name: row.name }).then((result) => {
      if (result.status !== 202) toast(result.outcome || "Could not delete the view.")
      else setSaved((rows) => rows.filter((item) => item.name.toLowerCase() !== row.name.toLowerCase()))
    })
  }
  const list = (rows: Row[], where: "board" | "browser") => rows.map((row) => (
    <li class="view-row" key={`${where}:${row.name}`}>
      <button type="button" data-view={row.name} onClick={() => apply(row.query)}><span>{row.name}</span><span class="view-sum">{viewSummary(row.query)}</span></button>
      <button type="button" class="view-x" aria-label={`Delete view ${row.name}`} title={write ? `Delete view ${row.name}` : READ_ONLY_VIEWS} disabled={!write} onClick={() => remove(row, where)}>✕</button>
    </li>
  ))
  const save = () => {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 60 || /\p{Cc}/u.test(name)) { setErr("A view name is 1 to 60 characters."); return }
    if (trimmed.toLowerCase() === "all work") { setErr("All work is built in."); return }
    const query = capturedQuery(hash, tab)
    if (who === "browser") {
      const rows = readLocal()
      const index = rows.findIndex((row) => row.name.toLowerCase() === trimmed.toLowerCase())
      if (index < 0 && rows.length >= 50) { toast("This browser keeps at most 50 saved views."); return }
      const next = rows.slice()
      if (index >= 0) next[index] = { name: trimmed, query }
      else next.push({ name: trimmed, query })
      try { localStorage.setItem(LOCAL, JSON.stringify(next)) } catch { toast("This browser could not store the view."); return }
      setMine(next)
      setAsk(false)
      return
    }
    void postAction({ action: "save_view", name: trimmed, query }).then((result) => {
      if (result.status !== 202) toast(result.outcome || "Could not save the view.")
      else setAsk(false)
    })
  }
  const scope = hashSearch(hash).params.get("scope")
  const q = hashSearch(hash).params.get("q") ?? ""
  const chips = [tabLabel, scope === "features" ? "Features" : scope === "bugs" ? "Bugs" : scope === "ops" ? "Ops" : "All", q && `search "${q}"`].filter(Boolean) as string[]
  return (
    <div class="view-pop">
      <button type="button" class="domain-switch" data-marker="views" aria-haspopup="menu" aria-expanded={open ? "true" : "false"} onClick={() => setOpen((value) => !value)}>{label} ▾</button>
      {open ? <ul class="menu" role="menu">
        <li class="view-kicker">Built in</li>
        <li><button type="button" data-view="All work" onClick={() => apply("")}>All work</button></li>
        <li class="view-kicker">Saved on this board</li>
        {list(saved, "board")}
        <li class="view-kicker">Only this browser</li>
        {list(mine, "browser")}
        <li class="view-foot"><button type="button" data-save-current disabled={!write} title={write ? "Save current" : READ_ONLY_VIEWS} onClick={() => { if (!write) return; setOpen(false); setAsk(true); setName(""); setErr(""); setWho("board") }}>Save current</button></li>
      </ul> : null}
      {ask ? <Dialog title="Save view" bare onClose={() => setAsk(false)}>
        <Field label="Name" value={name} hint={err} onChange={(value) => { setName(value); setErr("") }} />
        <p class="view-kicker">Saves</p>
        <div class="view-chips">{chips.map((chip) => <span class="badge" key={chip}>{chip}</span>)}</div>
        <fieldset class="view-who">
          <legend>Who sees it</legend>
          <label><input type="radio" name="view-who" checked={who === "board"} onChange={() => setWho("board")} /> Everyone on this board</label>
          <label><input type="radio" name="view-who" data-view-who="browser" checked={who === "browser"} onChange={() => setWho("browser")} /> Only this browser</label>
        </fieldset>
        <div class="dialog-actions">
          <button type="button" class="btn btn-ghost" onClick={() => setAsk(false)}>Cancel</button>
          <button type="button" class="btn btn-accent" data-view-save onClick={save}>Save view</button>
        </div>
      </Dialog> : null}
    </div>
  )
}
