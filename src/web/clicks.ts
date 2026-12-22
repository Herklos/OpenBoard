export const CLICK_TTL_MS = 10 * 60 * 1000
export const CLICK_MAX = 256

export type ClickDone = { status: number; body?: unknown; empty?: boolean }

type Slot = { at: number; done?: ClickDone & { at: number }; wait?: Promise<ClickDone>; resolve?: (done: ClickDone) => void }

export function createClicks(now: () => number, max = CLICK_MAX) {
  const map = new Map<string, Slot>()
  const prune = (t: number) => {
    for (const [key, slot] of map) {
      if (slot.done && t - slot.at > CLICK_TTL_MS) map.delete(key)
    }
    const done = [...map.entries()].filter(([, slot]) => slot.done).sort((a, b) => a[1].at - b[1].at)
    while (map.size > max && done.length) {
      const [key] = done.shift()!
      map.delete(key)
    }
  }
  return {
    take(id: string): Promise<ClickDone> | undefined {
      const t = now()
      prune(t)
      const hit = map.get(id)
      if (hit?.done) {
        if (t - hit.at <= CLICK_TTL_MS) return Promise.resolve({ status: hit.done.status, body: hit.done.body, empty: hit.done.empty })
        map.delete(id)
      } else if (hit?.wait) return hit.wait
      let resolve!: (done: ClickDone) => void
      const wait = new Promise<ClickDone>((settle) => { resolve = settle })
      map.set(id, { at: t, wait, resolve })
      prune(t)
      return undefined
    },
    finish(id: string, done: ClickDone) {
      const hit = map.get(id)
      hit?.resolve?.(done)
      if (done.status === 401 || done.status === 403) {
        map.delete(id)
        return
      }
      const stored = { ...done, at: now() }
      map.set(id, { at: stored.at, done: stored })
      prune(now())
    },
  }
}
