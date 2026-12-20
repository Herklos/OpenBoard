const TOKEN_KEY = "openboard-token"

export type BootEnv = {
  location: { pathname: string; search: string; hash: string }
  history: { replaceState: (data: unknown, title: string, url: string) => void }
  storage: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void }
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

export function hashToAppPath(hash: string): string | null {
  const path = hashPath(hash)
  if (!path) return null
  const params = hashParams(hash)
  params.delete("t")
  params.delete("token")
  let next = "/board"
  if (path === "/" || path.startsWith("/board")) next = "/board"
  else if (path === "/product" || path === "/product/signals") next = "/product/signals"
  else if (path === "/product/decisions") next = "/product/decisions"
  else if (path === "/product/context") next = "/product/context"
  else if (path === "/stats") next = "/stats"
  else if (APP_PATHS.has(path)) next = path
  const query = params.toString()
  return query ? `${next}?${query}` : next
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
    }
  } catch {
    storage = { getItem: () => null, setItem: () => {} }
  }
  return {
    location: { pathname: win.location.pathname, search: win.location.search, hash: win.location.hash },
    history: { replaceState: (data, title, url) => win.history.replaceState(data, title, url) },
    storage,
  }
}

export type WebBoot = { token: string; redirectPath: string | null }

let browserBoot: WebBoot | null = null

export function bootWebSession(env?: BootEnv): WebBoot {
  if (!env && browserBoot) return browserBoot
  const live = env ?? browserEnv()
  if (!live) return { token: "", redirectPath: null }
  const taken = takeHashToken(live.location.hash)
  const redirectPath = hashToAppPath(taken.hash)
  let token = taken.token
  if (token) {
    try { live.storage.setItem(TOKEN_KEY, token) } catch { /* quota or private mode */ }
  } else {
    try { token = live.storage.getItem(TOKEN_KEY) ?? "" } catch { token = "" }
  }
  if (taken.token || redirectPath) {
    try { live.history.replaceState(null, "", live.location.pathname + live.location.search) } catch { /* history can throw */ }
  }
  const result = { token, redirectPath }
  if (!env) browserBoot = result
  return result
}

export function consumeRedirect(): string | null {
  if (!browserBoot?.redirectPath) return null
  const path = browserBoot.redirectPath
  browserBoot = { token: browserBoot.token, redirectPath: null }
  return path
}
