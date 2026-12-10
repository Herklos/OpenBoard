import { renderApp, renderRecord, SCREENS } from "./render.ts"

const statusEl = document.querySelector("#status")
const appEl = document.querySelector("#app")
let token = sessionStorage.getItem("openboard-token") ?? ""
let screen: (typeof SCREENS)[number] = "needs"
let kind = "task"
let seq = 0
let stopped = false

function setStatus(text: string) {
  if (statusEl) statusEl.textContent = text
}

function show(html: string) {
  if (appEl) appEl.innerHTML = html
}

const hash = /^#token=([^&]*)$/.exec(location.hash)
if (hash?.[1]) {
  token = decodeURIComponent(hash[1])
  sessionStorage.setItem("openboard-token", token)
  history.replaceState(null, "", location.pathname + location.search)
}

function bind() {
  appEl?.querySelectorAll("[data-screen]").forEach((node) => {
    node.addEventListener("click", () => {
      const name = (node as HTMLElement).dataset.screen
      if (SCREENS.includes(name as (typeof SCREENS)[number])) {
        screen = name as (typeof SCREENS)[number]
        void reload()
      }
    })
  })
  appEl?.querySelectorAll("[data-kind]").forEach((node) => {
    node.addEventListener("click", () => {
      kind = (node as HTMLElement).dataset.kind || "task"
      void reload()
    })
  })
  appEl?.querySelectorAll("[data-id]").forEach((node) => {
    node.addEventListener("click", () => {
      const id = (node as HTMLElement).dataset.id
      if (id) void openRecord(id)
    })
  })
}

async function api(path: string): Promise<Response> {
  return fetch(path, { headers: { Authorization: `Bearer ${token}` } })
}

async function reload() {
  const query = screen === "board" ? `?kind=${encodeURIComponent(kind)}` : ""
  const res = await api(`/api/view/${screen}${query}`)
  if (res.status === 401) { setStatus("token missing"); return }
  const snap = await (await api("/api/snapshot")).json() as { seq: number; journal: string; views: Record<string, unknown> }
  seq = snap.seq
  stopped = snap.journal === "stopped"
  setStatus(stopped ? "journal stopped" : "live")
  if (screen === "board") show(renderApp({ views: { board: await res.json() }, journal: snap.journal }, screen))
  else show(renderApp(snap, screen))
  bind()
}

async function openRecord(id: string) {
  const res = await api(`/api/record/${encodeURIComponent(id)}`)
  if (!res.ok) return
  show(renderRecord(await res.json() as Record<string, unknown>))
}

async function stream() {
  const res = await fetch(`/api/stream?after=${seq}`, { headers: { Authorization: `Bearer ${token}`, "Last-Event-ID": String(seq) } })
  if (!res.ok || !res.body) { setStatus("reconnecting"); return }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ""
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    buf += decoder.decode(chunk.value, { stream: true })
    const parts = buf.split("\n\n")
    buf = parts.pop() ?? ""
    for (const part of parts) {
      if (part.includes("event: error")) setStatus("reconnecting")
      else if (part.includes("event: reset") || part.includes("event: changed")) await reload()
    }
  }
}

async function loop() {
  for (;;) {
    try {
      await reload()
      await stream()
    } catch { /* reconnect below */ }
    setStatus("reconnecting")
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

document.addEventListener("keydown", (event) => {
  const index = SCREENS.indexOf(screen)
  if (event.key === "ArrowRight") screen = SCREENS[(index + 1) % SCREENS.length]!
  else if (event.key === "ArrowLeft") screen = SCREENS[(index + SCREENS.length - 1) % SCREENS.length]!
  else return
  void reload()
})

if (!token) {
  setStatus("token missing")
  if (appEl) appEl.textContent = "No token. Start openboard web and open the printed URL. The token is the fragment of that URL and is shown once."
} else {
  void loop()
}
