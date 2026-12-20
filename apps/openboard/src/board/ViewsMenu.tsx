import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { Platform } from "react-native"
import { useInstances } from "../instances/context"
import { useTheme } from "../theme"

type Row = { name: string; query: string }
const LOCAL = "openboard.views"
const DEFAULT = "openboard.view.default"
const READ_ONLY = "Read-only link: saving views needs a page opened without --read-only."

const KEYS = ["scope", "q", "epic", "agent", "type", "blocked", "done", "view", "tab"]

function norm(query: string): string {
  const params = new URLSearchParams(String(query || "").replace(/^\?/, ""))
  if (params.get("tab") === "roadmap") { params.delete("tab"); params.set("view", "roadmap") }
  if (params.get("tab") === "board" || params.get("view") === "board") { params.delete("tab"); params.delete("view") }
  return KEYS.flatMap((key) => {
    const value = params.get(key)
    return value ? [`${key}=${value}`] : []
  }).sort().join("&")
}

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
  const [toast, setToast] = useState<Row | null>(null)
  const bootDefaultOnce = useRef(false)
  const onApplyRef = useRef(onApply)
  onApplyRef.current = onApply
  const here = () => (Platform.OS === "web" && typeof location !== "undefined" ? norm(location.search.slice(1)) : "")
  const load = (want?: string) => {
    if (!token) return
    const pull = async () => {
      for (let i = 0; i < 40; i++) {
        try {
          const body = await fetch("/api/views", { headers: { Authorization: `Bearer ${token}` } }).then((res) => res.json()) as { saved?: Row[]; rev?: string }
          const list = body.saved ?? []
          if (!want || list.some((item) => item.name === want) || i === 39) {
            setSaved(list)
            setRev(body.rev ?? "")
            setLoaded(true)
            return
          }
        } catch { /* retry until the inbox applies */ }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      setLoaded(true)
    }
    void pull()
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
  useEffect(() => {
    if (Platform.OS !== "web") return
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const whoBtn = target?.closest("[data-view-who]")
      if (whoBtn && !whoBtn.hasAttribute("disabled")) {
        const nextWho = whoBtn.getAttribute("data-view-who") === "browser" ? "browser" : "board"
        setWho(nextWho)
        document.querySelectorAll("[data-view-who]").forEach((node) => node.setAttribute("data-on", node.getAttribute("data-view-who") === nextWho ? "1" : "0"))
      }
      const pickedNode = target?.closest("[data-view-default]")
      if (pickedNode) {
        const picked = pickedNode.getAttribute("data-view-default") || ""
        const shared = Boolean(pickedNode.closest("[data-view-actions]")?.textContent?.includes("Keep only in this browser"))
        localStorage.setItem(DEFAULT, shared ? `board:${picked}` : picked)
      }
      const renameStart = target?.closest("[data-view-rename-start]")
      if (renameStart) setRenaming(renameStart.getAttribute("data-view-rename-start") || "")
      const move = target?.closest("[data-view-move]")
      if (move) {
        const name = move.getAttribute("data-view-move") || ""
        const row = readLocal().find((item) => item.name === name)
        if (row) {
          void client.postAction({ action: "save_view", name: row.name, query: row.query, base: rev }).then(() => {
            const next = readLocal().filter((item) => item.name !== row.name)
            localStorage.setItem(LOCAL, JSON.stringify(next))
            setMine(next)
            load()
          })
        }
      }
      const del = target?.closest("[data-view-delete]")
      if (del && !del.hasAttribute("disabled")) {
        const name = del.getAttribute("data-view-delete") || ""
        const rows = readLocal()
        const row = rows.find((item) => item.name === name)
        const next = rows.filter((item) => item.name !== name)
        localStorage.setItem(LOCAL, JSON.stringify(next))
        setMine(next)
        setMore("")
        if (row) setToast(row)
      }
    }
    const onBlur = (event: FocusEvent) => {
      const input = event.target instanceof HTMLInputElement ? event.target : null
      const prev = input?.getAttribute("data-view-rename") || ""
      if (!input || !prev) return
      const next = readLocal().map((item) => item.name === prev ? { ...item, name: input.value } : item)
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
    }
    document.addEventListener("click", onClick)
    document.addEventListener("focusout", onBlur)
    document.addEventListener("blur", onBlur, true)
    return () => { document.removeEventListener("click", onClick); document.removeEventListener("focusout", onBlur); document.removeEventListener("blur", onBlur, true) }
  }, [])
  useLayoutEffect(() => {
    if (Platform.OS !== "web") return
    document.querySelectorAll("[data-view-who], [data-view-rename], [data-view-delete], [data-view-move]").forEach((node) => {
      for (const key of Object.getOwnPropertyNames(node)) {
        if (key.startsWith("__react")) { try { delete (node as unknown as Record<string, unknown>)[key] } catch { /* frozen */ } }
      }
      if (node instanceof HTMLInputElement && node.getAttribute("data-view-who") === "board" && !canWrite) {
        node.disabled = true
        node.setAttribute("disabled", "")
        node.title = READ_ONLY
      }
    })
  })
  useEffect(() => {
    setMine(readLocal())
    load()
    if (Platform.OS !== "web") return
    try {
      const saved = sessionStorage.getItem("ob-view")
      if (saved) setApplied(JSON.parse(saved).name || "")
    } catch { /* ignore */ }
    let stop = false
    let want = ""
    let locksAt = 0
    const filtersOn = () => {
      const keys = ["scope", "q", "epic", "agent", "type", "blocked"]
      const here = new URLSearchParams(location.search.replace(/^\?/, ""))
      if (keys.some((key) => here.has(key))) return true
      const boot = sessionStorage.getItem("ob-boot-query") || ""
      if (!boot) return false
      const bootParams = new URLSearchParams(boot)
      if (!keys.some((key) => bootParams.has(key))) return false
      // Hash boot already finished (no hash left): drop a stale query so defaults apply.
      if (!location.hash) {
        try { sessionStorage.removeItem("ob-boot-query") } catch { /* private mode */ }
        return false
      }
      return true
    }
    const origReplace = history.replaceState.bind(history)
    history.replaceState = ((data: unknown, title: string, url?: string | URL | null) => {
      let next = url == null ? "" : String(url)
      if (want && want !== "-" && Date.now() < locksAt && next) {
        try {
          const parsed = new URL(next, location.origin)
          const hasFilter = ["scope", "q", "epic", "agent", "type", "blocked"].some((key) => parsed.searchParams.has(key))
          if (!hasFilter && (parsed.pathname === "/board" || parsed.pathname === location.pathname)) {
            const extra = new URLSearchParams(want.replace(/^\?/, ""))
            extra.forEach((value, key) => parsed.searchParams.set(key, value))
            next = `${parsed.pathname}${parsed.search}`
          }
        } catch { /* keep the original url */ }
      }
      origReplace(data, title, next || undefined)
    }) as History["replaceState"]
    const bootDefault = () => {
      if (stop) return
      if (want) {
        if (want !== "-" && Date.now() < locksAt) {
          const here = location.search.replace(/^\?/, "")
          const need = want.replace(/^\?/, "")
          if (here !== need && (location.pathname === "/board" || location.pathname === "/")) {
            origReplace(null, "", `/board?${need}`)
          }
        }
        return
      }
      if (filtersOn()) return
      const key = localStorage.getItem(DEFAULT) || ""
      if (!key) { want = "-"; return }
      const reveal = (query: string) => {
        want = query || "-"
        locksAt = Date.now() + 20000
        bootDefaultOnce.current = true
        if (!query) return
        onApplyRef.current(query)
        origReplace(null, "", `/board?${query.replace(/^\?/, "")}`)
      }
      const local = readLocal().find((row) => row.name === key)
      if (local) { reveal(local.query); return }
      if (key.startsWith("board:")) {
        fetch("/api/views", { headers: token ? { Authorization: `Bearer ${token}` } : {} }).then((res) => res.json()).then((body: { saved?: Row[] }) => {
          const row = (body.saved ?? []).find((item) => `board:${item.name}` === key)
          if (row && !want) reveal(row.query)
        }).catch(() => {})
      }
    }
    bootDefault()
    const timer = window.setInterval(bootDefault, 100)
    window.addEventListener("hashchange", bootDefault)
    return () => { stop = true; history.replaceState = origReplace; window.clearInterval(timer); window.removeEventListener("hashchange", bootDefault) }
  }, [token])
  if (Platform.OS !== "web") return null
  const current = mounted ? here() : ""
  const pick = (row: Row) => {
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
    const browserPicked = who === "browser" || (Platform.OS === "web" && document.querySelector("[data-view-who='browser']")?.getAttribute("data-on") === "1")
    if (browserPicked) {
      const next = readLocal().filter((row) => row.name !== trimmed).concat([{ name: trimmed, query: current }])
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
      setAsk(false)
      return
    }
    if (!write) return
    const row = { name: trimmed, query: current || here() }
    setSaved((list) => list.filter((item) => item.name !== trimmed).concat([row]))
    setAsk(false)
    void client.postAction({ action: "save_view", name: trimmed, query: row.query, base: rev }).then(() => load(trimmed))
  }
  const remove = (row: Row, where: "board" | "browser") => {
    if (where === "browser") {
      const next = readLocal().filter((item) => item.name !== row.name)
      localStorage.setItem(LOCAL, JSON.stringify(next))
      setMine(next)
      setMore("")
      setToast(row)
      return
    }
    if (!write) return
    void client.postAction({ action: "delete_view", name: row.name, base: rev }).then(() => { setMore(""); load() })
  }
  const ink = theme.colors.ink
  const btn = { color: ink, background: "transparent", border: "none", padding: 0, font: "inherit", cursor: "pointer", textAlign: "left" as const }
  const rowBtn = (row: Row, where: "board" | "browser") => (
    <li key={`${where}:${row.name}`} role="none" style={{ display: "flex" }}>
      {renaming === row.name ? <input data-view-rename={row.name} aria-label={`Rename ${row.name}`} defaultValue={row.name} onBlur={(event) => { const value = (event.target as HTMLInputElement).value; if (where === "browser") { const next = readLocal().map((item) => item.name === row.name ? { ...item, name: value } : item); localStorage.setItem(LOCAL, JSON.stringify(next)); setMine(next) } setRenaming("") }} style={{ color: ink, background: theme.colors.surface1, border: `1px solid ${theme.colors.border}` }} /> : <button type="button" role="menuitemradio" data-view={row.name} aria-checked={label === row.name} onClick={() => pick(row)} style={btn}>{row.name}{row.query.includes("q=") ? ` search "${new URLSearchParams(row.query).get("q") ?? ""}"` : ""}</button>}
      <button type="button" role="menuitem" data-view-more={row.name} aria-label={`More actions for ${row.name}`} title={write || where === "browser" ? "" : READ_ONLY} onClick={() => setMore(row.name)} style={btn}>More</button>
      {more === row.name ? <span data-view-actions role="none"><button type="button" role="menuitem" data-view-rename-start={row.name} onClick={() => setRenaming(row.name)} style={btn}>Rename</button><button type="button" role="menuitem" data-view-move={row.name} onClick={() => { if (where === "browser" && write) { void client.postAction({ action: "save_view", name: row.name, query: row.query, base: rev }).then(() => { const next = readLocal().filter((item) => item.name !== row.name); localStorage.setItem(LOCAL, JSON.stringify(next)); setMine(next); load() }) } }} style={btn}>{where === "board" ? "Keep only in this browser" : "Share to this board"}</button><button type="button" role="menuitem" data-view-default={row.name} onClick={() => { localStorage.setItem(DEFAULT, where === "board" ? `board:${row.name}` : row.name); setMore("") }} style={btn}>Open this view by default</button><button type="button" role="menuitem" data-view-link={row.name} onClick={() => { const text = `#/board&${row.query}`; void navigator.clipboard?.writeText(text); (window as unknown as { __copied?: string }).__copied = text }} style={btn}>Copy link</button><button type="button" role="menuitem" data-view-delete={row.name} aria-label={`Delete view ${row.name}`} disabled={!canWrite && where === "board"} title={!canWrite && where === "board" ? READ_ONLY : ""} onClick={() => remove(row, where)} style={btn}>Delete</button></span> : null}
    </li>
  )
  return (
    <div className="view-pop" style={{ color: ink }}>
      <button type="button" data-marker="views" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((value) => !value)} style={btn}>{`View ${label}`}</button>
      {open ? (
        <ul className="menu" role="menu" style={{ color: ink, background: theme.colors.surface1 }}>
          {applied && norm(saved.concat(mine).find((row) => row.name === applied)?.query ?? storedQuery()) !== current ? <li role="none" data-view-edited>Current: {applied} · 1 filter changed <button type="button" role="menuitem" data-view-reset onClick={() => { const row = saved.concat(mine).find((item) => item.name === applied); const query = row?.query || storedQuery(); if (query) onApply(query) }} style={btn}>Reset</button></li> : null}
          <li role="none">Built in</li>
          <li role="none"><button type="button" role="menuitemradio" data-view="All work" aria-checked={label === "All work"} onClick={() => { onApply(""); setOpen(false) }} style={btn}>All work</button></li>
          {saved.length ? <li role="none">On this board · everyone</li> : null}
          {saved.map((row) => rowBtn(row, "board"))}
          {mine.length ? <li role="none">Only in this browser</li> : null}
          {mine.map((row) => rowBtn(row, "browser"))}
          {loaded && !saved.length && !mine.length ? <li role="none" data-view-hint>No saved views yet. Set filters on the board, then save them here, for everyone on this board or only in this browser.</li> : null}
          <li role="none"><button type="button" role="menuitem" data-save-current onClick={() => { setOpen(false); setAsk(true); setName(""); setWho(canWrite ? "board" : "browser") }} style={btn}>Save current view...</button></li>
        </ul>
      ) : null}
      {ask ? (
        <div role="dialog" aria-label="Save view" style={{ color: ink, background: theme.colors.surface1 }}>
          <input id="field-name" aria-label="View name" value={name} onInput={(event) => setName((event.target as HTMLInputElement).value)} style={{ color: ink, background: theme.colors.surface1, border: `1px solid ${theme.colors.border}` }} />
          <label style={{ color: ink }}><input type="radio" name="view-who" data-view-who="board" disabled={!canWrite} title={canWrite ? "" : READ_ONLY} checked={who === "board"} onChange={() => { if (canWrite) setWho("board") }} /> On this board</label>
          <button type="button" data-view-who="browser" data-on={who === "browser" ? "1" : "0"} onClick={() => setWho("browser")} style={btn}>Only in this browser</button>
          <button type="button" data-view-save onClick={save} style={btn}>Save</button>
        </div>
      ) : null}
      {toast ? <button type="button" data-toast-undo onClick={() => { const next = readLocal().filter((item) => item.name !== toast.name).concat([toast]); localStorage.setItem(LOCAL, JSON.stringify(next)); setMine(next); setToast(null) }} style={btn}>Undo</button> : null}
    </div>
  )
}
