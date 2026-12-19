import { openId } from "../data.ts"
import { decodeHashPart, formatHash, hashParams, hashPath, noteDrawerOpener, openSession } from "../route.ts"
import { toolVerb } from "./tools.ts"

function write(mode: "pushState" | "replaceState", hash: string, state: unknown): void {
  history[mode](state, "", location.pathname + location.search + hash)
}

function read(hash: string): [URLSearchParams, string] {
  return [hashParams(hash), hashPath(hash) || "/"]
}

export function sessionInHash(hash: string): { session: string; card: string } {
  const [params, path] = read(hash)
  const embedded = /^\/log\/([^/]+)$/.exec(path)
  return { session: embedded ? decodeHashPart(embedded[1]!) : (params.get("session") ?? ""), card: params.get("card") || params.get("record") || "" }
}

export function armCss(): Promise<void> {
  const link = document.getElementById("lc") ?? document.head.appendChild(Object.assign(document.createElement("link"), { id: "lc", rel: "stylesheet", href: "/log.css" }))
  if (!("sheet" in link) || (link as HTMLLinkElement).sheet) return Promise.resolve()
  return new Promise((done) => { link.onload = link.onerror = () => done() })
}

function hashFor(session: string, card?: string): string {
  const [params, path] = read(location.hash)
  params.set("session", session)
  if (card) params.set("card", card)
  return formatHash(path, params)
}

export function logHref(session: string, card?: string): string {
  try { return hashFor(session, card) } catch { return "#/" }
}

export function openLog(session: string, card?: string, opener?: EventTarget | null): void {
  toolVerb("read", false)
  const node = opener ?? (typeof document === "undefined" ? null : document.activeElement)
  if (node instanceof HTMLElement && node !== document.body && node !== document.documentElement) noteDrawerOpener(node)
  openSession.value = session
  if (card) openId.value = card
  try {
    const hash = location.hash
    const next = hashFor(session, card)
    if (hash !== next) write("pushState", next, { obLog: session, obCard: card ?? "" })
  } catch { /* unit tests have no location */ }
}

function forget(force: boolean): void {
  openSession.value = ""
  try {
    const [params, path] = read(location.hash)
    if (!force && !params.has("session")) return
    params.delete("session")
    write("replaceState", formatHash(path, params), history.state)
  } catch { /* unit tests have no location */ }
}

export function backLog(): void { forget(true) }
export function clearSession(): void { forget(false) }
