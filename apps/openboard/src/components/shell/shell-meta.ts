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
    let snapCtrl = new AbortController()
    let inboxCtrl = new AbortController()
    const load = () => {
      snapCtrl.abort()
      inboxCtrl.abort()
      snapCtrl = new AbortController()
      inboxCtrl = new AbortController()
      const snapSignal = snapCtrl.signal
      const inboxSignal = inboxCtrl.signal
      // Resolve write as soon as snapshot returns so drawer Remove is ready with thumbs.
      client.getSnapshot({ signal: snapSignal }).then((snapshot) => {
        if (!live || snapSignal.aborted) return
        noteShellWrite(snapshot.write === true)
        return client.getInbox({ signal: inboxSignal }).then((inbox) => {
          if (!live || inboxSignal.aborted) return
          const queued = new Set(extractQueuedItems(inbox).map((row) => row.targetId).filter((id): id is string => Boolean(id)))
          const items = extractNeedsView(snapshot).items ?? []
          setNeeds(items.filter((item) => !queued.has(item.id) && !skippedNeeds.has(item.id)).length)
        })
      }).catch(() => {
        if (!live || snapSignal.aborted) return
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
      snapCtrl.abort()
      inboxCtrl.abort()
      offLive()
      offLocal()
      skipEars.delete(onSkip)
    }
  }, [booted, client, token])
  return { needs, write }
}
