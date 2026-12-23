import { useSyncExternalStore } from "react"
import { classifyViewport } from "../theme/viewport.ts"

export const RAIL_STORAGE_KEY = "openboard-agents-rail"
export const RAIL_DEFAULT_OPEN_MIN_WIDTH = 1040
export type RailMode = "hidden" | "full" | "rail" | "drawer"
export type RailStorage = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void }

const listeners = new Set<() => void>()
let defaultStorage: RailStorage | null = null
let state: { pinned: boolean | null } = { pinned: null }

export function setRailStorage(storage: RailStorage | null): void {
  defaultStorage = storage
  state = { pinned: null }
  emit()
}

function resolveStorage(storage?: RailStorage | null): RailStorage | null {
  if (storage !== undefined) return storage
  if (defaultStorage) return defaultStorage
  try { return typeof window !== "undefined" ? window.localStorage : null } catch { return null }
}

function resolveWidth(width?: number): number {
  if (typeof width === "number") return width
  try { return typeof window !== "undefined" && typeof window.innerWidth === "number" ? window.innerWidth : 0 } catch { return 0 }
}

function readStoredPref(storage?: RailStorage | null): boolean | null {
  const s = resolveStorage(storage)
  if (!s) return null
  try {
    const raw = s.getItem(RAIL_STORAGE_KEY)
    if (raw === "open") return true
    if (raw === "closed") return false
    return null
  } catch {
    return null
  }
}

export function resolveRailMode(open: boolean, width: number, askOpen: boolean): RailMode {
  if (!open) return "hidden"
  const vp = classifyViewport(width)
  if (vp.isPhone) return "drawer"
  if (vp.isTablet) return "rail"
  if (askOpen && width < 1360) return "rail"
  return "full"
}

export function readRailOpen(storage?: RailStorage | null, width?: number): boolean {
  const stored = readStoredPref(storage)
  if (stored !== null) return stored
  return resolveWidth(width) >= RAIL_DEFAULT_OPEN_MIN_WIDTH
}

export function writeRailOpen(next: boolean, storage?: RailStorage | null): void {
  const s = resolveStorage(storage)
  if (!s) return
  try { s.setItem(RAIL_STORAGE_KEY, next ? "open" : "closed") } catch { /* private mode */ }
}

function snapshot(): { pinned: boolean | null } {
  if (state.pinned !== null) return state
  const stored = readStoredPref()
  if (stored !== null) state = { pinned: stored }
  return state
}

let cached: { pinned: boolean | null } = { pinned: null }
function getSnapshot() {
  const next = snapshot()
  if (next.pinned === cached.pinned) return cached
  cached = { pinned: next.pinned }
  return cached
}
const serverSnapshot: { pinned: boolean | null } = { pinned: null }
const subscribe = (run: () => void) => { listeners.add(run); return () => { listeners.delete(run) } }
const emit = () => { listeners.forEach((run) => run()) }

export function setAgentsRail(next: boolean): void {
  state = { pinned: next }
  writeRailOpen(next)
  emit()
}

export function setAgentsDrawer(next: boolean): void {
  setAgentsRail(next)
}

export function toggleAgentsRailForWidth(width: number): void {
  const current = snapshot().pinned ?? (resolveWidth(width) >= RAIL_DEFAULT_OPEN_MIN_WIDTH)
  setAgentsRail(!current)
}

export function useAgentsRail(width = 1440, askOpen = false): { open: boolean; mode: RailMode; toggle: () => void; closeDrawer: () => void } {
  const s = useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot)
  const open = s.pinned ?? (width >= RAIL_DEFAULT_OPEN_MIN_WIDTH)
  return {
    open,
    mode: resolveRailMode(open, width, askOpen),
    toggle: () => setAgentsRail(!open),
    closeDrawer: () => setAgentsRail(false),
  }
}
