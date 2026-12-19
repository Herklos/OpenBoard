import { useEffect, useState } from "preact/hooks"
import type { ComponentType } from "preact"
import { armCss } from "./open.ts"
import { Drawer, logBones } from "../ui/drawer.tsx"

type Props = { session: string; card: string; onClose: () => void }

export function LogEntry(props: Props) {
  const [View, setView] = useState<ComponentType<Props> | null>(null)
  useEffect(() => {
    let stop = false
    void Promise.all([import("./log-view.tsx"), armCss()]).then(([mod]) => { if (!stop) setView(() => mod.LogView) })
    return () => { stop = true }
  }, [])
  return View ? <View key={props.session} {...props} /> : <Drawer title="Session log" view="log" onClose={props.onClose}>{logBones()}</Drawer>
}
