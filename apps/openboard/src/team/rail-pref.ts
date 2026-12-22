import { useSyncExternalStore } from "react"

export const RAIL_STORAGE_KEY = "openboard-agents-rail"
export type RailMode = "hidden" | "full" | "rail" | "drawer"
export type RailStorage = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void }

const listeners = new Set<() => void>()
let defaultStorage: RailStorage | null = null
let state: { pinned: boolean | null; dismissed: boolean } = { pinned: null, dismissed: false }

export function setRailStorage(storage: RailStorage | null): void {
  defaultStorage = storage
  state = { pinned: null, dismissed: false }
  emit()
}

function resolveStorage(storage?: RailStorage | null): RailStorage | null {
  return storage ?? defaultStorage ?? (typeof window !== "undefined" ? window.localStorage : null)
}

export function resolveRailMode(open: boolean, width: number, askOpen: boolean): RailMode {
  if (!open) return "hidden"
  if (width < 600) return "drawer"
  if (width < 1100) return "rail"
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

function snapshot(): { pinned: boolean; dismissed: boolean } {
  const pinned = state.pinned ?? readRailOpen()
  if (state.pinned === null) state = { ...state, pinned }
  return { pinned, dismissed: state.dismissed }
}

let cached = { pinned: false, dismissed: false }
function getSnapshot() {
  const next = snapshot()
  if (next.pinned === cached.pinned && next.dismissed === cached.dismissed) return cached
  cached = next
  return cached
}
const serverSnapshot = { pinned: false, dismissed: false }
const subscribe = (run: () => void) => { listeners.add(run); return () => { listeners.delete(run) } }
const emit = () => { listeners.forEach((run) => run()) }

export function setAgentsRail(next: boolean): void {
  state = { pinned: next, dismissed: false }
  writeRailOpen(next)
  emit()
}

export function setAgentsDrawer(next: boolean): void {
  if (next) {
    setAgentsRail(true)
    return
  }
  state = { ...snapshot(), dismissed: true }
  emit()
}

export function toggleAgentsRailForWidth(width: number): void {
  const cur = snapshot()
  const visible = width < 600 ? (cur.pinned && !cur.dismissed) : cur.pinned
  setAgentsRail(!visible)
}

export function useAgentsRail(width = 1440, askOpen = false): { open: boolean; mode: RailMode; toggle: () => void; closeDrawer: () => void; dismissDrawer: () => void } {
  const s = useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot)
  const open = width < 600 ? (s.pinned && !s.dismissed) : s.pinned
  return {
    open,
    mode: resolveRailMode(open, width, askOpen),
    toggle: () => toggleAgentsRailForWidth(width),
    closeDrawer: () => setAgentsRail(false),
    dismissDrawer: () => setAgentsDrawer(false),
  }
}
