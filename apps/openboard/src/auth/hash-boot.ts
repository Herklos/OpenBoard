const TOKEN_KEY = "openboard-token"
export const DROP_FILTERS = ["scope", "q", "epic", "agent", "type", "blocked", "done", "view", "tab", "card", "release", "released", "session", "range", "filter", "since"]
const DROP_Q = DROP_FILTERS.slice(0, 9)
const K_SEARCH = "ob-boot-search", K_QUERY = "ob-boot-query", K_SCREEN = "ob-screen"
const BOARD = "/board", NEEDS = "/needs", ACTIVITY = "/activity", AGENTS = "/agents", SETTINGS = "/settings", STATS = "/stats", HOME = "/home"
const P_CTX = "/product/context", P_SIG = "/product/signals", P_DEC = "/product/decisions"

export type BootEnv = {
  location: { pathname: string; search: string; hash: string }
  history: { replaceState: (data: unknown, title: string, url: string) => void }
  storage: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void; removeItem?: (key: string) => void }
}

const isPairPath = (p: string) => /^\/pair\/?$/.test(p)
const gwin = () => (globalThis as { window?: Window }).window
const hashBody = (h: string) => (h.startsWith("#") || h === "" ? h : `#${h}`)
const qTail = (p: string | null | undefined) => (p?.includes("?") ? p.slice(p.indexOf("?") + 1) : "")
const hasAny = (p: URLSearchParams, keys: string[]) => keys.some((k) => p.has(k))
const stripTok = (p: URLSearchParams) => { p.delete("t"); p.delete("token"); return p }
const withQuery = (path: string, p: URLSearchParams) => {
  const q = p.toString()
  return q ? `${path}?${q}` : path
}

const parseHash = (hash: string) => {
  const raw = hash.replace(/^#/, ""), cut = raw.search(/[&?]/), head = cut < 0 ? raw : raw.slice(0, cut)
  const path = !head.startsWith("/") ? "" : head.length > 1 && head.endsWith("/") ? head.slice(0, -1) : head
  return { path, params: new URLSearchParams(path ? (cut < 0 ? "" : raw.slice(cut + 1)) : raw) }
}

const formatHash = (path: string, p: URLSearchParams) => {
  const q = p.toString()
  return !q ? (path ? `#${path}` : "") : path === "/" ? `#/?${q}` : `#${path}&${q}`
}

export function takeHashToken(hash: string): { token: string; hash: string } {
  const raw = hashBody(hash), { path, params } = parseHash(raw), token = params.get("t") ?? params.get("token") ?? ""
  if (!token) return { token: "", hash: raw }
  stripTok(params)
  if (path) return { token, hash: formatHash(path, params) }
  const next = params.toString()
  return { token, hash: next ? `#${next}` : "" }
}

const APP_PATHS = new Set([BOARD, NEEDS, ACTIVITY, AGENTS, SETTINGS, HOME])
const SCREEN_PATHS: Record<string, string> = { home: HOME, needs: NEEDS, activity: ACTIVITY, agents: AGENTS, settings: SETTINGS, stats: STATS }
const DSCREEN: Record<string, string> = { context: P_CTX, signals: P_SIG, decisions: P_DEC }
const PROD: Record<string, string> = { "/product": P_SIG, [P_SIG]: P_SIG, [P_DEC]: P_DEC, [P_CTX]: P_CTX }

const withSession = (path: string, p: URLSearchParams) =>
  withQuery(p.has("session") && path !== ACTIVITY ? ACTIVITY : path, p)

export function hashToAppPath(hash: string, currentPath = ""): string | null {
  const { path, params } = parseHash(hash)
  stripTok(params)
  const record = params.get("record")
  if (record && !params.has("card")) params.set("card", record)
  params.delete("record")
  if (path === "/board/roadmap") {
    if (!params.has("view")) params.set("view", "roadmap")
    return withSession(BOARD, params)
  }
  const log = /^\/log\/([^/]+)$/.exec(path)
  if (log) {
    let session = log[1] ?? ""
    try { session = decodeURIComponent(session) } catch { /* keep */ }
    if (session) params.set("session", session)
    return withQuery(ACTIVITY, params)
  }
  if (path) {
    const prod = Object.hasOwn(PROD, path) ? PROD[path] : undefined
    const next = path === "/" ? HOME : path.startsWith(BOARD) ? BOARD : prod ?? (path === STATS || APP_PATHS.has(path) ? path : BOARD)
    return withSession(next, params)
  }
  const screen = params.get("screen"), dscreen = params.get("dscreen")
  params.delete("screen")
  params.delete("dscreen")
  if (screen && Object.hasOwn(SCREEN_PATHS, screen)) return withSession(SCREEN_PATHS[screen], params)
  if (dscreen && Object.hasOwn(DSCREEN, dscreen)) return withSession(DSCREEN[dscreen], params)
  if (dscreen || params.has("domain")) return withSession(BOARD, params)
  if (params.has("card")) {
    const stay = currentPath && currentPath !== "/" ? currentPath.split("?")[0] || BOARD : BOARD
    const target = stay === "/product" || stay === "/product/" ? "/product/signals" : stay === "/" ? BOARD : stay
    return withSession(target, params)
  }
  if (params.has("session")) return withQuery(ACTIVITY, params)
  return null
}

const noopStore: BootEnv["storage"] = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
const asStore = (ss: Storage): BootEnv["storage"] =>
  ({ getItem: (k) => ss.getItem(k), setItem: (k, v) => ss.setItem(k, v), removeItem: (k) => ss.removeItem(k) })

const browserEnv = (): BootEnv | null => {
  const win = gwin()
  if (!win?.location || typeof win.history?.replaceState !== "function") return null
  let storage: BootEnv["storage"] = noopStore
  try {
    if (!win.sessionStorage) return null
    storage = asStore(win.sessionStorage)
  } catch { /* private */ }
  return { location: win.location, history: win.history, storage }
}

export type WebBoot = { token: string; redirectPath: string | null }

let browserBoot: WebBoot | null = null
let bootHash = ""
const tokenListeners = new Set<(token: string) => void>()

export function subscribeSessionToken(listener: (token: string) => void): () => void {
  tokenListeners.add(listener)
  return () => { tokenListeners.delete(listener) }
}

function publishToken(token: string, remember: boolean) {
  if (!token) return
  if (remember && browserBoot) browserBoot = { token, redirectPath: browserBoot.redirectPath }
  for (const listener of tokenListeners) listener(token)
}

function rememberScreen(hash: string) {
  try {
    const screen = parseHash(hash).params.get("screen") || ""
    if (screen) gwin()?.sessionStorage.setItem(K_SCREEN, screen)
  } catch { /* private */ }
}

function writeBootSearch(storage: BootEnv["storage"], query: string) {
  try {
    if (query) storage.setItem(K_SEARCH, query)
    else if (storage.removeItem) storage.removeItem(K_SEARCH)
    else storage.setItem(K_SEARCH, "")
  } catch { /* private */ }
}

function syncBootQuery(redirectPath: string | null) {
  try {
    const ss = gwin()?.sessionStorage, query = qTail(redirectPath)
    const board = redirectPath?.split("?")[0] === BOARD
    if (!board || !query || !hasAny(new URLSearchParams(query), DROP_Q)) { ss?.removeItem(K_QUERY); return }
    ss?.setItem(K_QUERY, query)
  } catch { /* private */ }
}

const screenPath = (pathname: string) => {
  const trimmed = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname
  if (trimmed === "" || trimmed === "/") return BOARD
  if (trimmed === "/product") return P_SIG
  return trimmed
}

export function bareOverlayHash(hash: string): boolean {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash
  if (!raw || raw.includes("/")) return false
  const params = new URLSearchParams(raw)
  let marker = false
  for (const key of new Set(params.keys())) {
    if (key === "t" || key === "token") continue
    if (!marker && (key === "card" || key === "record")) { marker = true; continue }
    return false
  }
  return marker
}

function dropSearch(pathname: string, search: string, redirectPath: string | null, keepSamePath = false, retainFilters = false): string {
  let next = `${pathname}${search}`
  try {
    const url = new URL(next || "/", "http://local")
    const target = redirectPath ? new URL(redirectPath, "http://local") : null
    const same = !!target && screenPath(target.pathname) === screenPath(url.pathname)
    const drop = !!target && (!same || (keepSamePath ? !retainFilters && hasAny(target.searchParams, DROP_FILTERS) : !retainFilters))
    if (drop) for (const key of DROP_FILTERS) url.searchParams.delete(key)
    const q = url.searchParams.toString()
    next = `${pathname}${q ? `?${q}` : ""}`
  } catch { /* keep */ }
  return next
}

export function bootWebSession(env?: BootEnv): WebBoot {
  if (!env && browserBoot) return browserBoot
  const live = env ?? browserEnv()
  if (!live) return { token: "", redirectPath: null }
  const hash = isPairPath(live.location.pathname) ? "" : live.location.hash
  rememberScreen(hash)
  const taken = takeHashToken(hash)
  const redirectPath = hashToAppPath(taken.hash, live.location.pathname)
  let token = taken.token
  if (token) {
    try { live.storage.setItem(TOKEN_KEY, token) } catch { /* quota */ }
    publishToken(token, !env)
  } else {
    try { token = live.storage.getItem(TOKEN_KEY) ?? "" } catch { token = "" }
  }
  if (!env) {
    bootHash = taken.token || redirectPath ? live.location.hash : ""
  }
  if (taken.token || redirectPath) {
    const next = dropSearch(live.location.pathname, live.location.search, redirectPath, true, bareOverlayHash(live.location.hash))
    writeBootSearch(live.storage, qTail(redirectPath))
    try { live.history.replaceState(null, "", next) } catch { /* history */ }
    syncBootQuery(redirectPath)
  } else {
    writeBootSearch(live.storage, "")
    syncBootQuery(null)
  }
  const result = { token, redirectPath }
  if (!env) browserBoot = result
  return result
}

export function consumeBootSearch(): string {
  try {
    const ss = gwin()?.sessionStorage, value = ss?.getItem(K_SEARCH) || ""
    ss?.removeItem(K_SEARCH)
    return value
  } catch {
    return ""
  }
}

export function consumeRedirect(): string | null {
  if (!browserBoot?.redirectPath) return null
  const path = browserBoot.redirectPath
  browserBoot = { token: browserBoot.token, redirectPath: null }
  return path
}

if (typeof window !== "undefined") bootWebSession()

export function scrubBootHash(): boolean {
  const win = gwin()
  if (!bootHash || !win?.location || win.location.hash !== bootHash) return false
  try { win.history.replaceState(win.history.state, "", `${win.location.pathname}${win.location.search}` || "/") } catch { /* history */ }
  return true
}

export function scrubLocationHash(): string | null {
  const win = gwin()
  if (!win?.location || isPairPath(win.location.pathname)) return null
  const raw = win.location.hash
  rememberScreen(win.location.hash)
  const taken = takeHashToken(win.location.hash)
  if (taken.token) {
    try { win.sessionStorage.setItem(TOKEN_KEY, taken.token) } catch { /* private */ }
    publishToken(taken.token, true)
  }
  const path = hashToAppPath(taken.hash, win.location.pathname)
  if (!taken.token && !path) {
    bootHash = ""
    return null
  }
  bootHash = raw
  try {
    if (path) writeBootSearch(asStore(win.sessionStorage), qTail(path))
  } catch { /* keep */ }
  const retain = bareOverlayHash(raw) || bareOverlayHash(taken.hash)
  try { win.history.replaceState(win.history.state, "", dropSearch(win.location.pathname, win.location.search, path, false, retain) || "/") } catch { /* history */ }
  syncBootQuery(path)
  return path
}
