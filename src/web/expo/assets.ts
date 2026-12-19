import { readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

export type ExpoAsset = { type: string; encoding: "utf8" | "base64"; body: string }
export type ExpoCsp = { scriptHashes: string[]; styleHashes: string[] }
export type ExpoBundle = { inputHash: string; csp: ExpoCsp; assets: Record<string, ExpoAsset> }

let cache: { key: string; bundle: ExpoBundle } | null = null

const read = (path: string): ExpoBundle | null => {
  let mtime = 0
  try { mtime = statSync(path).mtimeMs } catch { return null }
  const key = `${path}\0${mtime}`
  if (cache?.key === key) return cache.bundle
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as ExpoBundle
    if (!parsed?.assets || !parsed.csp) return null
    cache = { key, bundle: parsed }
    return parsed
  } catch {
    return null
  }
}

export function loadExpoBundle(dir = dirname(fileURLToPath(import.meta.url))): ExpoBundle | null {
  for (const path of [join(dir, "expo-app.json"), join(dir, "../../../dist/expo-app.json")]) {
    const bundle = read(path)
    if (bundle) return bundle
  }
  return null
}
