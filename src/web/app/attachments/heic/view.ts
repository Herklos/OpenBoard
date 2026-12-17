import { useEffect, useState } from "preact/hooks"
import { authed } from "../upload.ts"
import type { HeicState } from "./text.ts"

export type HeicView = { state: HeicState; url?: string }

const root = globalThis as { __obHeic?: Map<string, HeicView> }
const cache = root.__obHeic ?? new Map<string, HeicView>()
root.__obHeic = cache

function showable(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    const timer = setTimeout(() => resolve(false), 1000)
    img.onload = () => { clearTimeout(timer); resolve(img.naturalWidth > 0) }
    img.onerror = () => { clearTimeout(timer); resolve(false) }
    img.src = url
  })
}

async function load(sha: string): Promise<HeicView> {
  const known = cache.get(sha)
  if (known && known.state !== "loading") return known
  const preview = await authed(`/api/attachment/${sha}/preview`)
  if (preview.ok) {
    const url = URL.createObjectURL(await preview.blob())
    const next = { state: "preview" as const, url }
    cache.set(sha, next)
    return next
  }
  const raw = await authed(`/api/attachment/${sha}`)
  if (raw.ok) {
    const url = URL.createObjectURL(new Blob([await raw.blob()], { type: "image/heic" }))
    if (await showable(url)) {
      const next = { state: "original" as const, url }
      cache.set(sha, next)
      return next
    }
    URL.revokeObjectURL(url)
  }
  const none = { state: "none" as const }
  cache.set(sha, none)
  return none
}

export function useHeicView(sha: string): HeicView {
  const [view, setView] = useState<HeicView>(sha ? cache.get(sha) ?? { state: "loading" } : { state: "none" })
  useEffect(() => {
    if (!sha) return
    let live = true
    void load(sha).then((next) => { if (live) setView(next) })
    return () => { live = false }
  }, [sha])
  return sha ? cache.get(sha) ?? view : { state: "none" }
}
