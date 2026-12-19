import { useEffect, useState } from "preact/hooks"
import type { ComponentType } from "preact"
import { Drawer, logBones } from "../ui/drawer.tsx"

type P = { session: string; card: string; onClose: () => void }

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
  const [View, setView] = useState<ComponentType<P> | null>(null)
  const [bad, setBad] = useState(false)
  const [n, setN] = useState(0)
  useEffect(() => {
    let on = true
    void Promise.all([import("./log-view.tsx"), armCss()]).then(([m]) => { if (on) setView(() => m.LogView) }).catch(() => { if (on) setBad(true) })
    return () => { on = false }
  }, [n])
  if (View) return <View key={p.session} {...p} />
  return <Drawer title="Session log" onClose={p.onClose}>{bad ? <p>Couldn't load this log. The board server didn't answer. <button type="button" onClick={() => { setBad(false); setN(n + 1) }}>Retry</button></p> : logBones()}</Drawer>
}
