import { useSyncExternalStore } from "react"

export const RAIL_STORAGE_KEY = "openboard-agents-rail"
export type RailMode = "hidden" | "full" | "rail" | "drawer"
export type RailStorage = { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void }

const listeners = new Set<() => void>()
let state: { pinned: boolean | null; drawer: boolean } = { pinned: null, drawer: false }

export function resolveRailMode(open: boolean, width: number, askOpen: boolean): RailMode {
  if (!open) return "hidden"
  if (width < 600) return "drawer"
  if (width < 1100) return "rail"
  if (askOpen && width < 1360) return "rail"
  return "full"
}

export function readRailOpen(storage?: RailStorage | null): boolean {
  const s = storage ?? (typeof window !== "undefined" ? window.localStorage : null)
  if (!s) return false
  try { return s.getItem(RAIL_STORAGE_KEY) === "open" } catch { return false }
}

export function writeRailOpen(next: boolean, storage?: RailStorage | null): void {
  const s = storage ?? (typeof window !== "undefined" ? window.localStorage : null)
  if (!s) return
  try { s.setItem(RAIL_STORAGE_KEY, next ? "open" : "closed") } catch { /* private mode */ }
}

function snapshot(): { pinned: boolean; drawer: boolean } {
  const pinned = state.pinned ?? readRailOpen()
  if (state.pinned === null) state = { ...state, pinned }
  return { pinned, drawer: state.drawer }
}

let cached = { pinned: false, drawer: false }
function getSnapshot() {
  const next = snapshot()
  if (next.pinned === cached.pinned && next.drawer === cached.drawer) return cached
  cached = next
  return cached
}
const serverSnapshot = { pinned: false, drawer: false }
const subscribe = (run: () => void) => { listeners.add(run); return () => { listeners.delete(run) } }
const emit = () => { listeners.forEach((run) => run()) }

export function setAgentsRail(next: boolean): void {
  state = { ...state, pinned: next }
  writeRailOpen(next)
  emit()
}

export function setAgentsDrawer(next: boolean): void {
  state = { ...state, drawer: next }
  emit()
}

export function toggleAgentsRailForWidth(width: number): void {
  const cur = snapshot()
  if (width < 600) setAgentsDrawer(!cur.drawer)
  else setAgentsRail(!cur.pinned)
}

export function useAgentsRail(width = 1440, askOpen = false): { open: boolean; mode: RailMode; toggle: () => void; closeDrawer: () => void } {
  const s = useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot)
  const phone = width < 600
  const open = phone ? s.drawer : s.pinned
  return {
    open,
    mode: resolveRailMode(open, width, askOpen),
    toggle: () => toggleAgentsRailForWidth(width),
    closeDrawer: () => setAgentsDrawer(false),
  }
}
