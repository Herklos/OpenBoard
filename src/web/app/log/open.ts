import { openId } from "../data.ts"
import { formatHash, hashParams, hashPath, openSession } from "../route.ts"

function write(hash: string, mode: "push" | "replace", state: unknown): void {
  const url = `${location.pathname}${location.search}${hash}`
  history[mode === "push" ? "pushState" : "replaceState"](state, "", url)
}

export function sessionInHash(hash: string): { session: string; card: string } {
  const params = hashParams(hash)
  const embedded = /^\/log\/([^/]+)$/.exec(hashPath(hash))
  const session = embedded ? decodeURIComponent(embedded[1]!) : (params.get("session") ?? "")
  return { session, card: params.get("card") || params.get("record") || "" }
}

export function openLog(session: string, card?: string): void {
  openSession.value = session
  if (card) openId.value = card
  try {
    const params = hashParams(location.hash)
    params.set("session", session)
    if (card) params.set("card", card)
    const path = hashPath(location.hash) || "/"
    const next = formatHash(path, params)
    if (location.hash !== next) write(next, "push", { obLog: session, obCard: card ?? "" })
  } catch { /* unit tests have no location */ }
}

function forget(force: boolean): void {
  openSession.value = ""
  try {
    const params = hashParams(location.hash)
    if (!force && !params.has("session")) return
    params.delete("session")
    write(formatHash(hashPath(location.hash) || "/", params), "replace", history.state)
  } catch { /* unit tests have no location */ }
}

export function backLog(): void { forget(true) }
export function clearSession(): void { forget(false) }
