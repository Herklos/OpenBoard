import { useEffect, useState } from "react"
import { useInstances } from "../../instances/context"
import { refreshShellMeta, subscribeBoardLive, subscribeShellRefresh } from "../../instances/recovery"
import { extractNeedsView, extractQueuedItems } from "../../needs/model"

const skippedNeeds = new Set<string>()
const skipEars = new Set<() => void>()

export function skipShellNeed(id: string) {
  if (!id || skippedNeeds.has(id)) return
  skippedNeeds.add(id)
  for (const fn of skipEars) fn()
  refreshShellMeta()
}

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
    let request = new AbortController()
    setWrite(false)
    const load = () => {
      request.abort()
      request = new AbortController()
      const signal = request.signal
      Promise.all([
        client.getSnapshot({ signal }),
        client.getInbox({ signal }),
      ]).then(([snapshot, inbox]) => {
        if (!live || signal.aborted) return
        const queued = new Set(extractQueuedItems(inbox).map((row) => row.targetId).filter((id): id is string => Boolean(id)))
        const items = extractNeedsView(snapshot).items ?? []
        const next = items.filter((item) => !queued.has(item.id) && !skippedNeeds.has(item.id)).length
        setNeeds(next)
        setWrite(snapshot.write === true)
      }).catch(() => {
        if (!live || signal.aborted) return
        setWrite(false)
      })
    }
    load()
    const offLive = subscribeBoardLive((event) => {
      if (event.type === "changed" || event.type === "reset" || event.type === "inbox" || event.type === "poll") load()
    })
    const onSkip = () => setNeeds((count) => Math.max(0, count - 1))
    skipEars.add(onSkip)
    const offLocal = subscribeShellRefresh(load)
    return () => {
      live = false
      request.abort()
      offLive()
      offLocal()
      skipEars.delete(onSkip)
    }
  }, [booted, client, token])
  return { needs, write }
}
