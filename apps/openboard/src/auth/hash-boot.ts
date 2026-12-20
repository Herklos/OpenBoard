const TOKEN_KEY = "openboard-token"

export type BootEnv = {
  location: { pathname: string; search: string; hash: string }
  history: { replaceState: (data: unknown, title: string, url: string) => void }
  storage: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void; removeItem?: (key: string) => void }
}

const hashBody = (hash: string) => (hash.startsWith("#") || hash === "" ? hash : `#${hash}`)

const hashPath = (hash: string) => {
  const raw = hash.replace(/^#/, "")
  const cut = raw.search(/[&?]/)
  const head = cut < 0 ? raw : raw.slice(0, cut)
  if (!head.startsWith("/")) return ""
  return head.length > 1 && head.endsWith("/") ? head.slice(0, -1) : head
}

const hashParams = (hash: string) => {
  const raw = hash.replace(/^#/, "")
  const path = hashPath(hash)
  if (path) {
    const cut = raw.search(/[&?]/)
    return new URLSearchParams(cut < 0 ? "" : raw.slice(cut + 1))
  }
  return new URLSearchParams(raw)
}

const formatHash = (path: string, params: URLSearchParams) => {
  const query = params.toString()
  if (!query) return path ? `#${path}` : ""
  return path === "/" ? `#/?${query}` : `#${path}&${query}`
}

export function takeHashToken(hash: string): { token: string; hash: string } {
  const raw = hashBody(hash)
  const params = hashParams(raw)
  const token = params.get("t") ?? params.get("token") ?? ""
  if (!token) return { token: "", hash: raw }
  params.delete("t")
  params.delete("token")
  const path = hashPath(raw)
  if (path) return { token, hash: formatHash(path, params) }
  const next = params.toString()
  return { token, hash: next ? `#${next}` : "" }
}

const APP_PATHS = new Set(["/board", "/needs", "/activity", "/agents", "/settings"])
const SCREEN_PATHS: Record<string, string> = {
  home: "/board",
  needs: "/needs",
  activity: "/activity",
  agents: "/agents",
  settings: "/settings",
  stats: "/stats",
}

const withQuery = (path: string, params: URLSearchParams) => {
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

export function hashToAppPath(hash: string, currentPath = ""): string | null {
  const path = hashPath(hash)
  const params = hashParams(hash)
  params.delete("t")
  params.delete("token")
  const record = params.get("record")
  if (record && !params.has("card")) params.set("card", record)
  params.delete("record")
  if (path === "/board/roadmap") {
    if (!params.has("view")) params.set("view", "roadmap")
    return withQuery("/board", params)
  }
  const log = /^\/log\/([^/]+)$/.exec(path)
  if (log) {
    let session = log[1] ?? ""
    try { session = decodeURIComponent(session) } catch { /* keep the raw segment */ }
    if (session) params.set("session", session)
    return withQuery("/activity", params)
  }
  if (path) {
    let next = "/board"
    if (path === "/" || path.startsWith("/board")) next = "/board"
    else if (path === "/product" || path === "/product/signals") next = "/product/signals"
    else if (path === "/product/decisions") next = "/product/decisions"
    else if (path === "/product/context") next = "/product/context"
    else if (path === "/stats") next = "/stats"
    else if (APP_PATHS.has(path)) next = path
    if (next === "/board" && params.has("session")) next = "/activity"
    return withQuery(next, params)
  }
  const screen = params.get("screen")
  const dscreen = params.get("dscreen")
  params.delete("screen")
  params.delete("dscreen")
  if (screen && SCREEN_PATHS[screen]) return withQuery(SCREEN_PATHS[screen], params)
  if (dscreen === "context") return withQuery("/product/context", params)
  if (dscreen === "signals") return withQuery("/product/signals", params)
  if (dscreen === "decisions") return withQuery("/product/decisions", params)
  if (dscreen || params.has("domain")) return withQuery("/board", params)
  if (params.has("card")) {
    const stay = currentPath && currentPath !== "/" ? currentPath.split("?")[0] || "/board" : "/board"
    return withQuery(stay === "/" ? "/board" : stay, params)
  }
  return null
}

const browserEnv = (): BootEnv | null => {
  const win = (globalThis as { window?: Window }).window
  if (!win?.location || typeof win.history?.replaceState !== "function") return null
  let storage: BootEnv["storage"]
  try {
    const live = win.sessionStorage
    if (!live) return null
    storage = {
      getItem: (key) => live.getItem(key),
      setItem: (key, value) => live.setItem(key, value),
      removeItem: (key) => live.removeItem(key),
    }
  } catch {
    storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  }
  return {
    location: { pathname: win.location.pathname, search: win.location.search, hash: win.location.hash },
    history: { replaceState: (data, title, url) => win.history.replaceState(data, title, url) },
    storage,
  }
}

export type WebBoot = { token: string; redirectPath: string | null }

let browserBoot: WebBoot | null = null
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
  const win = (globalThis as { window?: Window }).window
  if (!win) return
  try {
    const screen = hashParams(hash).get("screen") || ""
    if (screen) win.sessionStorage.setItem("ob-screen", screen)
  } catch { /* private mode */ }
}

function writeBootSearch(storage: BootEnv["storage"], query: string) {
  try {
    if (query) storage.setItem("ob-boot-search", query)
    else if (storage.removeItem) storage.removeItem("ob-boot-search")
    else storage.setItem("ob-boot-search", "")
  } catch { /* private mode */ }
}

export function bootWebSession(env?: BootEnv): WebBoot {
  if (!env && browserBoot) return browserBoot
  const live = env ?? browserEnv()
  if (!live) return { token: "", redirectPath: null }
  rememberScreen(live.location.hash)
  const taken = takeHashToken(live.location.hash)
  const redirectPath = hashToAppPath(taken.hash, live.location.pathname)
  let token = taken.token
  if (token) {
    try { live.storage.setItem(TOKEN_KEY, token) } catch { /* quota or private mode */ }
    publishToken(token, !env)
  } else {
    try { token = live.storage.getItem(TOKEN_KEY) ?? "" } catch { token = "" }
  }
  if (taken.token || redirectPath) {
    const drop = new Set(["scope", "q", "epic", "agent", "type", "blocked", "done", "view", "tab", "card", "release", "released", "session", "range", "filter"])
    let next = `${live.location.pathname}${live.location.search}`
    try {
      const url = new URL(next || "/", "http://local")
      if (redirectPath) {
        const hashed = new URL(redirectPath, "http://local")
        if (![...drop].some((key) => hashed.searchParams.has(key))) {
          for (const key of drop) url.searchParams.delete(key)
        }
      }
      const query = url.searchParams.toString()
      next = `${live.location.pathname}${query ? `?${query}` : ""}`
      const bootSearch = redirectPath?.includes("?") ? redirectPath.slice(redirectPath.indexOf("?") + 1) : ""
      writeBootSearch(live.storage, bootSearch)
    } catch { /* private mode */ }
    try { live.history.replaceState(null, "", next) } catch { /* history can throw */ }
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
  const win = (globalThis as { window?: Window }).window
  try {
    const value = win?.sessionStorage.getItem("ob-boot-search") || ""
    win?.sessionStorage.removeItem("ob-boot-search")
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

function syncBootQuery(redirectPath: string | null) {
  const win = (globalThis as { window?: Window }).window
  try {
    const query = redirectPath?.includes("?") ? redirectPath.slice(redirectPath.indexOf("?") + 1) : ""
    const drop = new Set(["scope", "q", "epic", "agent", "type", "blocked", "done", "view", "tab"])
    if (!query) {
      win?.sessionStorage.removeItem("ob-boot-query")
      return
    }
    const params = new URLSearchParams(query)
    if (![...drop].some((key) => params.has(key))) {
      win?.sessionStorage.removeItem("ob-boot-query")
      return
    }
    win?.sessionStorage.setItem("ob-boot-query", query)
  } catch { /* private mode */ }
}

export function scrubLocationHash(): string | null {
  const win = (globalThis as { window?: Window }).window
  if (!win?.location) return null
  rememberScreen(win.location.hash)
  const taken = takeHashToken(win.location.hash)
  if (taken.token) {
    try { win.sessionStorage.setItem(TOKEN_KEY, taken.token) } catch { /* private mode */ }
    publishToken(taken.token, true)
  }
  const path = hashToAppPath(taken.hash, win.location.pathname)
  if (!taken.token && !path) return null
  const drop = new Set(["scope", "q", "epic", "agent", "type", "blocked", "done", "view", "tab", "card", "release", "released", "session", "range", "filter"])
  let next = (path ?? `${win.location.pathname}${win.location.search}`).split("#")[0] || "/"
  try {
    if (path) {
      const hashed = new URL(path, "http://local")
      const url = new URL(`${win.location.pathname}${win.location.search}` || "/", "http://local")
      if (![...drop].some((key) => hashed.searchParams.has(key))) {
        for (const key of drop) url.searchParams.delete(key)
        const query = url.searchParams.toString()
        next = `${hashed.pathname}${query ? `?${query}` : ""}`
      } else {
        next = path.split("#")[0] || "/"
      }
      const bootSearch = path.includes("?") ? path.slice(path.indexOf("?") + 1) : ""
      try {
        if (bootSearch) win.sessionStorage.setItem("ob-boot-search", bootSearch)
        else win.sessionStorage.removeItem("ob-boot-search")
      } catch { /* private mode */ }
    }
  } catch { /* keep next */ }
  try { win.history.replaceState(win.history.state, "", next) } catch { /* history can throw */ }
  syncBootQuery(path)
  return path
}
