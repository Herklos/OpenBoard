import { createLocalInstance, type BoardInstance, type InstanceMeta } from "./store.ts"

export const REGISTRY_STORAGE_KEY = "ob.instances.v1"

export type InstanceRegistry = {
  activeId: string
  items: BoardInstance[]
  tokens: Record<string, string>
}

export type MinimalStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

let defaultStore: MinimalStorage | null = null
export function setRegistryStorage(storage: MinimalStorage | null): void { defaultStore = storage }
function resolveStorage(storage?: MinimalStorage | null): MinimalStorage | null {
  return storage ?? defaultStore ?? (typeof window !== "undefined" ? window.localStorage : null)
}

export function createRegistry(localBaseUrl = ""): InstanceRegistry {
  return { activeId: "local", items: [createLocalInstance(localBaseUrl)], tokens: {} }
}

export function addRemoteInstance(reg: InstanceRegistry, meta: InstanceMeta, token: string): InstanceRegistry {
  const next: BoardInstance = { ...meta, kind: "remote", status: "connecting" }
  const items = reg.items.some((i) => i.id === meta.id)
    ? reg.items.map((i) => (i.id === meta.id ? next : i))
    : [...reg.items, next]
  return { activeId: meta.id, items, tokens: { ...reg.tokens, [meta.id]: token } }
}

export function switchActiveInstance(reg: InstanceRegistry, id: string): InstanceRegistry {
  if (!reg.items.some((i) => i.id === id)) return reg
  return { ...reg, activeId: id }
}

export function removeRemoteInstance(reg: InstanceRegistry, id: string): InstanceRegistry {
  if (id === "local") return reg
  const items = reg.items.filter((i) => i.id !== id)
  const tokens = { ...reg.tokens }
  delete tokens[id]
  const activeId = reg.activeId === id ? (items[0]?.id ?? "local") : reg.activeId
  return { activeId, items, tokens }
}

export function loadRegistry(localBaseUrl = "", storage?: MinimalStorage | null): InstanceRegistry {
  const fallback = createRegistry(localBaseUrl)
  const store = resolveStorage(storage)
  if (!store) return fallback
  try {
    const raw = store.getItem(REGISTRY_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as { activeId?: string; remotes?: InstanceMeta[]; tokens?: Record<string, string> }
    if (!parsed || typeof parsed !== "object") return fallback
    const remotes: BoardInstance[] = Array.isArray(parsed.remotes)
      ? parsed.remotes.filter((r) => r && typeof r.id === "string" && r.id !== "local").map((r) => ({ ...r, kind: "remote" as const, status: (r.ended ?? "connecting") as BoardInstance["status"] }))
      : []
    const items = [createLocalInstance(localBaseUrl), ...remotes]
    const tokens = parsed.tokens && typeof parsed.tokens === "object" ? { ...parsed.tokens } : {}
    const activeId = typeof parsed.activeId === "string" && items.some((i) => i.id === parsed.activeId) ? parsed.activeId : "local"
    return { activeId, items, tokens }
  } catch {
    return fallback
  }
}

export function saveRegistry(
  reg: InstanceRegistry,
  storage?: MinimalStorage | null,
  opts?: { persistTokens?: boolean },
): void {
  const store = resolveStorage(storage)
  if (!store) return
  try {
    const remotes = reg.items.filter((i) => i.kind === "remote").map(({ status: _s, error: _e, ...meta }) => meta)
    const payload = opts?.persistTokens === false
      ? { activeId: reg.activeId, remotes }
      : { activeId: reg.activeId, remotes, tokens: reg.tokens }
    store.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(payload))
  } catch { /* ignore private mode */ }
}
