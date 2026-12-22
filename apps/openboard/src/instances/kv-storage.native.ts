import { File, Paths } from "expo-file-system"
import type { MinimalStorage } from "./registry"

const STORE_FILE = "openboard-kv.json"
let cache: Record<string, string> | null = null
let writeQueue: Promise<void> = Promise.resolve()

function file(): File | null {
  try { return new File(Paths.document, STORE_FILE) } catch { return null }
}

function load(): Record<string, string> {
  if (cache) return cache
  try {
    const f = file()
    if (f && f.exists) {
      const parsed = JSON.parse(f.textSync()) as unknown
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cache = { ...(parsed as Record<string, string>) }
        return cache
      }
    }
  } catch { /* corrupt or unavailable */ }
  cache = {}
  return cache
}

export const platformStorage: MinimalStorage = {
  getItem(key: string): string | null {
    const map = load()
    return Object.prototype.hasOwnProperty.call(map, key) ? (map[key] ?? null) : null
  },
  setItem(key: string, value: string): void {
    const map = load()
    map[key] = value
    const snapshot = JSON.stringify(map)
    writeQueue = writeQueue
      .then(() => { const f = file(); if (f) return f.write(snapshot) })
      .catch(() => { /* ignore write failure */ })
  },
}

const memTokens = new Map<string, string>()
type SecureStoreLike = { getItem?: (k: string) => string | null; setItem?: (k: string, v: string) => void }
function secureStore(): SecureStoreLike | null {
  try {
    const req = (globalThis as unknown as { require?: (id: string) => unknown }).require
    if (!req) return null
    const mod = req("expo-secure-store") as SecureStoreLike | undefined
    return mod && typeof mod.getItem === "function" && typeof mod.setItem === "function" ? mod : null
  } catch { return null }
}

export const tokenStorage: MinimalStorage = {
  getItem(key: string): string | null {
    const sec = secureStore()
    if (sec?.getItem) { try { return sec.getItem(key) } catch { /* fallback */ } }
    return memTokens.get(key) ?? null
  },
  setItem(key: string, value: string): void {
    memTokens.set(key, value)
    const sec = secureStore()
    if (sec?.setItem) { try { sec.setItem(key, value) } catch { /* fallback */ } }
  },
}
