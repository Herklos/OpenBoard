import { File, Paths } from "expo-file-system"
import type { MinimalStorage } from "./registry"

const STORE_FILE = "openboard-kv.json"
let cache: Record<string, string> | null = null

function file(): File | null {
  try {
    return new File(Paths.document, STORE_FILE)
  } catch {
    return null
  }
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
    try {
      const f = file()
      if (f) void f.write(JSON.stringify(map))
    } catch { /* ignore write failure */ }
  },
}
