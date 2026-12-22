export type HeicState = "loading" | "preview" | "original" | "none"
export type HeicView = { state: HeicState; url?: string }

const MB = 1024 * 1024
const cache = new Map<string, HeicView>()

export const isHeicName = (name: string) => /\.(heic|heif)$/i.test(name)

export function formatBytes(bytes: number): string {
  if (bytes < MB) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / MB).toFixed(1)} MB`
}

export function tileLabel(name: string, bytes: number, state: HeicState): string {
  if (state === "loading") return name
  const size = formatBytes(bytes)
  if (state === "none") return `${name}, HEIC photo, ${size}, no preview. Open.`
  return `${name}, HEIC photo, ${size}. Open preview.`
}

export function lightboxCaption(name: string, bytes: number, state: HeicState): {
  alt: string
  line?: string
  download?: string
  heading?: string
  body?: string
} {
  const size = formatBytes(bytes)
  if (state === "preview") return { alt: `Preview of ${name}`, line: `Preview of the original HEIC (${size})`, download: "Download original" }
  if (state === "original") return { alt: name, line: `Original HEIC · ${size}` }
  return {
    alt: name,
    heading: "No preview for this photo",
    body: "Can't preview HEIC here. Download to open it.",
    download: `Download photo · ${size}`,
  }
}

function showable(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image()
    const timer = setTimeout(() => resolve(false), 1000)
    img.onload = () => { clearTimeout(timer); resolve(img.naturalWidth > 0) }
    img.onerror = () => { clearTimeout(timer); resolve(false) }
    img.src = url
  })
}

async function authed(path: string, token: string): Promise<Response> {
  return fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
}

export async function loadHeicView(sha: string, token: string, base = ""): Promise<HeicView> {
  const key = `${base}:${sha}`
  const known = cache.get(key)
  if (known && known.state !== "loading") return known
  cache.set(key, { state: "loading" })
  const soft = (s: number) => s >= 500 || s === 429
  try {
    const preview = await authed(`${base}/api/attachment/${encodeURIComponent(sha)}/preview`, token)
    if (preview.ok) {
      const url = URL.createObjectURL(await preview.blob())
      const next = { state: "preview" as const, url }
      cache.set(key, next)
      return next
    }
    if (soft(preview.status)) { cache.delete(key); return { state: "none" } }
    const raw = await authed(`${base}/api/attachment/${encodeURIComponent(sha)}`, token)
    if (raw.ok) {
      const url = URL.createObjectURL(new Blob([await raw.blob()], { type: "image/heic" }))
      if (await showable(url)) {
        const next = { state: "original" as const, url }
        cache.set(key, next)
        return next
      }
      URL.revokeObjectURL(url)
    }
    if (soft(raw.status)) { cache.delete(key); return { state: "none" } }
    const none = { state: "none" as const }
    cache.set(key, none)
    return none
  } catch {
    cache.delete(key)
    return { state: "none" }
  }
}

export function clearHeicCache(sha?: string, base = "") {
  if (sha) cache.delete(`${base}:${sha}`)
  else cache.clear()
}

export function heicCached(sha: string, base = ""): HeicView | undefined {
  return cache.get(`${base}:${sha}`)
}
