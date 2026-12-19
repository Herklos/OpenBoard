import { useEffect, useState } from "preact/hooks"
import type { ComponentType } from "preact"
import { armCss } from "./open.ts"
import { Drawer, logBones } from "../ui/drawer.tsx"
import { Btn } from "./dom.tsx"

type Props = { session: string; card: string; onClose: () => void }

export function LogEntry(props: Props) {
  const [View, setView] = useState<ComponentType<Props> | null>(null)
  const [bad, setBad] = useState(0)
  useEffect(() => {
    let stop = false
    void Promise.all([import("./log-view.tsx"), armCss()]).then(([mod]) => { if (!stop) setView(() => mod.LogView) }).catch(() => { if (!stop) setBad(1) })
    return () => { stop = true }
  }, [bad])
  if (View) return <View key={props.session} {...props} />
  return <Drawer title="Session log" view="log" onClose={props.onClose}>{bad ? <p>Couldn't load this log. The board server didn't answer. <Btn onClick={() => setBad(bad + 1)}>Retry</Btn></p> : logBones()}</Drawer>
}
