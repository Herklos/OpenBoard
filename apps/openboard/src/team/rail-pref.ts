import { useSyncExternalStore } from "react"
import { classifyViewport } from "../theme/viewport.ts"

export const RAIL_STORAGE_KEY = "openboard-agents-rail"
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

export function resolveRailMode(open: boolean, width: number, askOpen: boolean): RailMode {
  if (!open) return "hidden"
  const vp = classifyViewport(width)
  if (vp.isPhone) return "drawer"
  if (vp.isTablet) return "rail"
  if (askOpen && width < 1360) return "rail"
  return "full"
}

export function readRailOpen(storage?: RailStorage | null): boolean {
  const s = resolveStorage(storage)
  if (!s) return false
  try { return s.getItem(RAIL_STORAGE_KEY) === "open" } catch { return false }
}

export function writeRailOpen(next: boolean, storage?: RailStorage | null): void {
  const s = resolveStorage(storage)
  if (!s) return
  try { s.setItem(RAIL_STORAGE_KEY, next ? "open" : "closed") } catch { /* private mode */ }
}

function snapshot(): { pinned: boolean } {
  const pinned = state.pinned ?? readRailOpen()
  if (state.pinned === null) state = { pinned }
  return { pinned }
}

let cached = { pinned: false }
function getSnapshot() {
  const next = snapshot()
  if (next.pinned === cached.pinned) return cached
  cached = next
  return cached
}
const serverSnapshot = { pinned: false }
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

export function toggleAgentsRailForWidth(_width: number): void {
  setAgentsRail(!snapshot().pinned)
}

export function useAgentsRail(width = 1440, askOpen = false): { open: boolean; mode: RailMode; toggle: () => void; closeDrawer: () => void } {
  const s = useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot)
  const open = s.pinned
  return {
    open,
    mode: resolveRailMode(open, width, askOpen),
    toggle: () => toggleAgentsRailForWidth(width),
    closeDrawer: () => setAgentsRail(false),
  }
}
