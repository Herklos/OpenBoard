import { useEffect, useState } from "preact/hooks"
import type { ComponentType } from "preact"
import { logBones } from "../ui/drawer.tsx"

type P = { session: string; card: string; onClose: () => void; onReady?: () => void }

let css: Promise<void> | undefined
export function armCss(): Promise<void> {
  const cur = document.getElementById("lc") as HTMLLinkElement | null
  if (cur?.sheet) return Promise.resolve()
  if (css && cur) return css
  cur?.remove()
  const node = Object.assign(document.createElement("link"), { id: "lc", rel: "stylesheet", href: "/log.css" }) as HTMLLinkElement
  return css = new Promise((ok, fail) => {
    node.onload = () => ok()
    node.onerror = () => { css = undefined; node.remove(); fail(new Error("css")) }
    document.head.appendChild(node)
    if (node.sheet) ok()
  })
}

export function LogEntry(p: P) {
  const [View, setView] = useState<ComponentType<{ session: string; card: string; onClose: () => void }> | null>(null)
  const [bad, setBad] = useState(false)
  const [n, setN] = useState(0)
  useEffect(() => {
    let on = true
    void Promise.all([import("./log-view.tsx"), armCss()]).then(([m]) => { if (!on) return; setView(() => m.LogView); p.onReady?.() }).catch(() => { if (on) setBad(true) })
    return () => { on = false }
  }, [n])
  if (bad) return <p>Couldn't load this log. The board server didn't answer. <button type="button" onClick={() => { setBad(false); setN(n + 1) }}>Retry</button></p>
  return View ? <View key={p.session} {...p} /> : logBones()
}
