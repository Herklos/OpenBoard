import { useEffect, useState } from "react"
import { useInstances } from "../../instances/context"
import { extractNeedsView, extractQueuedItems } from "../../needs/model"

export function useShellMeta(): { needs: number; write: boolean } {
  const { client, booted, token } = useInstances()
  const [needs, setNeeds] = useState(0)
  const [write, setWrite] = useState(false)
  useEffect(() => {
    if (!booted || !token) {
      setNeeds(0)
      setWrite(false)
      return
    }
    let live = true
    const ctrl = new AbortController()
    Promise.all([
      client.getSnapshot({ signal: ctrl.signal }),
      client.getInbox({ signal: ctrl.signal }),
    ]).then(([snapshot, inbox]) => {
      if (!live) return
      const queued = new Set(extractQueuedItems(inbox).map((row) => row.targetId).filter((id): id is string => Boolean(id)))
      const items = extractNeedsView(snapshot).items ?? []
      setNeeds(items.filter((item) => !queued.has(item.id)).length)
      setWrite(snapshot.write === true)
    }).catch(() => {})
    return () => {
      live = false
      ctrl.abort()
    }
  }, [booted, client, token])
  return { needs, write }
}
