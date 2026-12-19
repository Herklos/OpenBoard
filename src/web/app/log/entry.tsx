import { useEffect, useState } from "preact/hooks"
import type { ComponentType } from "preact"

type Props = { session: string; card: string; onClose: () => void }

export function LogEntry(props: Props) {
  const [View, setView] = useState<ComponentType<Props> | null>(null)
  useEffect(() => {
    let stop = false
    void import("./log-view.tsx").then((mod) => { if (!stop) setView(() => mod.LogView) })
    return () => { stop = true }
  }, [])
  return View ? <View key={props.session} {...props} /> : <p role="status">Loading log</p>
}
