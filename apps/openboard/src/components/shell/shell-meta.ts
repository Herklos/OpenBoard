import { useEffect, useState } from "react"
import { useInstances } from "../../instances/context"
import { noteShellWrite, readShellWrite, refreshShellMeta, subscribeBoardLive, subscribeShellRefresh, subscribeShellWrite } from "../../instances/recovery"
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
  const [write, setWrite] = useState(() => readShellWrite() === true)
  useEffect(() => subscribeShellWrite(setWrite), [])
  useEffect(() => {
    if (!booted || !token) {
      setNeeds(0)
      noteShellWrite(false)
      return
    }
    let live = true
    let reqId = 0
    let inFlight: AbortController | null = null
    const load = () => {
      const id = ++reqId
      inFlight?.abort()
      const request = new AbortController()
      inFlight = request
      // Snapshot first so write mode (drawer Remove) is ready with thumbs, then inbox for the badge.
      void client.getSnapshot({ signal: request.signal }).then((snapshot) => {
        if (!live || id !== reqId) return
        noteShellWrite(snapshot.write === true)
        return client.getInbox({ signal: request.signal }).then((inbox) => {
          if (!live || id !== reqId) return
          const queued = new Set(extractQueuedItems(inbox).map((row) => row.targetId).filter((id): id is string => Boolean(id)))
          const items = extractNeedsView(snapshot).items ?? []
          const itemIds = new Set(items.map((item) => item.id))
          setNeeds(items.filter((item) => !queued.has(item.id) && !skippedNeeds.has(item.id)).length)
          for (const id of [...skippedNeeds]) {
            if (queued.has(id) || !itemIds.has(id) || !queued.has(id)) skippedNeeds.delete(id)
          }
        })
      }).catch(() => {
        if (!live || id !== reqId) return
        noteShellWrite(false)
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
      inFlight?.abort()
      offLive()
      offLocal()
      skipEars.delete(onSkip)
    }
  }, [booted, client, token])
  return { needs, write }
}
