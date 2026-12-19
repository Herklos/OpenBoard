import { openId, openSession } from "./data.ts"

export type RouteScreen = { id: string; title: string; builtin?: string; kind?: string }
export type RouteRow = { name: string; scope?: string; defaultNew?: string; screens: RouteScreen[] }
export type RouteCurrent = { key: string; domain: string }
export type ResolvedRoute = { key: string; name: string; domain: string; newKind: string }

const PATHS: Record<string, { key: string; name: string; newKind: string }> = {
  "/": { key: "home", name: "Home", newKind: "" },
  "/product": { key: "product:signals", name: "Product", newKind: "idea" },
  "/product/signals": { key: "product:signals", name: "Product", newKind: "idea" },
  "/product/decisions": { key: "product:decisions", name: "Product", newKind: "decision" },
  "/product/context": { key: "product:context", name: "Product", newKind: "idea" },
  "/board": { key: "board", name: "Board", newKind: "task" },
  "/board/roadmap": { key: "board:roadmap", name: "Board", newKind: "epic" },
  "/needs": { key: "needs", name: "Needs me", newKind: "" },
  "/stats": { key: "stats", name: "Stats", newKind: "" },
  "/activity": { key: "activity", name: "Activity", newKind: "" },
  "/agents": { key: "agents", name: "Agents", newKind: "" },
  "/settings": { key: "settings", name: "Settings", newKind: "" },
}

const KEY_PATH: Record<string, string> = {}
for (const [path, spec] of Object.entries(PATHS)) {
  if (!KEY_PATH[spec.key]) KEY_PATH[spec.key] = path
}

const BOARD_SCREENS = new Set(["board", "tasks", "specs", "reviews"])
const GLOBALS: Record<string, { key: string; name: string; newKind: string }> = {
  home: { key: "home", name: "Home", newKind: "" },
  needs: { key: "needs", name: "Needs me", newKind: "" },
  activity: { key: "activity", name: "Activity", newKind: "" },
  stats: { key: "stats", name: "Stats", newKind: "" },
  agents: { key: "agents", name: "Agents", newKind: "" },
  settings: { key: "settings", name: "Settings", newKind: "" },
  states: { key: "states", name: "States", newKind: "" },
}

export function homeDomain(row: { screens: { builtin?: string }[] }): boolean {
  return row.screens[0]?.builtin === "home"
}

function filingDomain(rows: RouteRow[], preferred?: string | null): string {
  if (preferred && rows.some((row) => row.name === preferred)) return preferred
  const real = rows.find((row) => row.scope !== "global" && !homeDomain(row))
  return (real ?? rows.find((row) => row.scope !== "global") ?? rows[0])?.name ?? ""
}

function routeOf(spec: { key: string; name: string; newKind: string }, rows: RouteRow[], domain?: string | null): ResolvedRoute {
  return { key: spec.key, name: spec.name, domain: filingDomain(rows, domain), newKind: spec.newKind }
}

function known(key: string, rows: RouteRow[], domain: string): ResolvedRoute | null {
  const path = KEY_PATH[key]
  if (path) return routeOf(PATHS[path]!, rows, domain)
  const global = GLOBALS[key]
  if (global) return routeOf(global, rows, domain)
  return null
}

export function hashPath(hash: string): string {
  const raw = hash.replace(/^#/, "")
  const cut = raw.search(/[&?]/)
  const head = cut < 0 ? raw : raw.slice(0, cut)
  if (!head.startsWith("/")) return ""
  return head.length > 1 && head.endsWith("/") ? head.slice(0, -1) : head
}

export function hashParams(hash: string): URLSearchParams {
  const raw = hash.replace(/^#/, "")
  const path = hashPath(hash)
  if (path) {
    const cut = raw.search(/[&?]/)
    return new URLSearchParams(cut < 0 ? "" : raw.slice(cut + 1))
  }
  return new URLSearchParams(raw)
}

export function takeHashToken(hash: string): { token: string; hash: string } {
  const raw = hash.startsWith("#") || hash === "" ? hash : `#${hash}`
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

export function formatHash(path: string, params: URLSearchParams): string {
  const query = params.toString()
  if (!query) return `#${path}`
  return path === "/" ? `#/?${query}` : `#${path}&${query}`
}

export const decodeHashPart = (raw: string): string => { try { return decodeURIComponent(raw) } catch { return "" } }

let drawerOpener: HTMLElement | null = null
export const noteDrawerOpener = (node: EventTarget | null): void => { if (node instanceof HTMLElement) drawerOpener = node }
export const takeDrawerOpener = (): HTMLElement | null => { const node = drawerOpener; drawerOpener = null; return node }

export function canonicalHash(hash: string, key: string): string {
  if (key === "states") return hash.startsWith("#") ? hash : `#${hash}`
  const path = KEY_PATH[key]
  if (!path) return hash.startsWith("#") || hash === "" ? (hash.startsWith("#") ? hash : `#${hash}`) : `#${hash}`
  const params = hashParams(hash)
  const embedded = /^\/log\/([^/]+)$/.exec(hashPath(hash))
  if (embedded && !params.get("session")) params.set("session", decodeHashPart(embedded[1]!))
  const next = new URLSearchParams()
  for (const name of ["card", "record", "session", "since", "range", "filter", "q", "scope", "epic", "agent", "type", "blocked", "done", "release", "released", "focus", "role"]) {
    const value = params.get(name)
    if (value) next.set(name, value)
  }
  return formatHash(path, next)
}

export function hashSearch(hash: string): { path: string; params: URLSearchParams } {
  return { path: hashPath(hash), params: hashParams(hash) }
}

export type BoardQuery = { scope: "all" | "features" | "bugs" | "ops"; q: string; epic: string; agent: string; type: string; blocked: boolean; done: "24h" | "7d" | "30d" | "all" }

export function readBoardQuery(hash: string): BoardQuery {
  const params = hashSearch(hash).params
  const scope = params.get("scope")
  const picked = scope === "features" || scope === "bugs" || scope === "ops" ? scope : "all"
  return {
    scope: picked,
    q: params.get("q") ?? "",
    epic: params.get("epic") ?? "",
    agent: params.get("agent") ?? "",
    type: params.get("type") ?? "",
    blocked: params.get("blocked") === "1",
    done: params.get("done") === "24h" || params.get("done") === "30d" || params.get("done") === "all" ? params.get("done") as BoardQuery["done"] : "7d",
  }
}

export type RoadQuery = { release: string; released: boolean }

export function readRoadQuery(hash: string): RoadQuery {
  const params = hashSearch(hash).params
  return { release: params.get("release") ?? "", released: params.get("released") === "1" }
}

export function withRoadQuery(hash: string, release: string, released: boolean): string {
  const { path, params } = hashSearch(hash)
  if (release && release !== "all") params.set("release", release)
  else params.delete("release")
  if (released) params.set("released", "1")
  else params.delete("released")
  return formatHash(path.startsWith("/") ? path : "/board/roadmap", params)
}

export function withBoardQuery(hash: string, scope: string, q: string, filters?: { epic?: string; agent?: string; type?: string; blocked?: boolean; done?: string }): string {
  const { path, params } = hashSearch(hash)
  if (scope && scope !== "all") params.set("scope", scope)
  else params.delete("scope")
  if (q) params.set("q", q)
  else params.delete("q")
  if (filters) {
    if (filters.epic) params.set("epic", filters.epic)
    else params.delete("epic")
    if (filters.agent) params.set("agent", filters.agent)
    else params.delete("agent")
    if (filters.type) params.set("type", filters.type)
    else params.delete("type")
    if (filters.blocked) params.set("blocked", "1")
    else params.delete("blocked")
    if (filters.done && filters.done !== "7d") params.set("done", filters.done)
    else params.delete("done")
  }
  const body = params.toString()
  if (path.startsWith("/")) return `#${path}${body ? `?${body}` : ""}`
  return `#${body}`
}

export function resolveRoute(hash: string, rows: RouteRow[], current: RouteCurrent | null): ResolvedRoute {
  const { path, params } = hashSearch(hash)
  const screen = params.get("screen")
  const domainParam = params.get("domain")
  const dscreen = params.get("dscreen")
  const overlay = Boolean(params.get("card") || params.get("record"))
  const boardRow = rows.find((item) => item.scope !== "global" && item.screens.some((itemScreen) => itemScreen.id === "board" || itemScreen.builtin === "board"))
  const domain = domainParam || (path === "/board" ? boardRow?.name : undefined)
  if (path.startsWith("/log")) return (current && known(current.key, rows, current.domain)) || routeOf(PATHS["/"]!, rows)
  if (path) {
    const spec = PATHS[path]
    if (spec) return routeOf(spec, rows, domain)
    return routeOf(PATHS["/board"]!, rows, domainParam)
  }
  if (screen && GLOBALS[screen]) return routeOf(GLOBALS[screen], rows, domainParam)
  if (domainParam || dscreen) {
    if (dscreen === "context") return routeOf(PATHS["/product/context"]!, rows, domainParam)
    if (dscreen && BOARD_SCREENS.has(dscreen)) return routeOf(PATHS["/board"]!, rows, domainParam)
    return routeOf(PATHS["/board"]!, rows, domainParam)
  }
  if (overlay && current) {
    const stay = known(current.key, rows, current.domain)
    if (stay) return stay
    return routeOf(PATHS["/board"]!, rows, current.domain)
  }
  if (overlay) return routeOf(PATHS["/board"]!, rows)
  return routeOf(PATHS["/"]!, rows)
}

const bits = (hash: string) => [hashParams(hash), hashPath(hash) || "/"] as const

export function sessionInHash(hash: string): { session: string; card: string } {
  const [params, path] = bits(hash)
  const hit = /^\/log\/([^/]+)$/.exec(path)
  return { session: hit ? decodeHashPart(hit[1]!) : params.get("session") || "", card: params.get("card") || params.get("record") || "" }
}

function hashFor(session: string, card?: string): string {
  const [params, path] = bits(location.hash)
  params.set("session", session)
  if (card) params.set("card", card)
  return formatHash(path, params)
}

export const logHref = (session: string, card?: string): string => { try { return hashFor(session, card) } catch { return "#/" } }

export function openLog(session: string, card?: string, opener?: EventTarget | null): void {
  try {
    if (opener instanceof HTMLElement) noteDrawerOpener(opener)
    openSession.value = session
    if (card) openId.value = card
    const next = hashFor(session, card)
    if (location.hash !== next) history.pushState({ obCard: card || "" }, "", next)
  } catch { /* unit tests have no location */ }
}

export function clearSession(): void {
  openSession.value = ""
  try {
    const [params, path] = bits(location.hash)
    if (!params.has("session")) return
    params.delete("session")
    history.replaceState(history.state, "", formatHash(path, params))
  } catch { /* unit tests have no location */ }
}

