import { normalizeFingerprint } from "./pairing.ts"
import { createLocalInstance, type BoardInstance, type InstanceMeta } from "./store.ts"

export const REGISTRY_STORAGE_KEY = "ob.instances.v1"
export const TOKEN_STORAGE_KEY = "ob.instance.tokens.v1"
export const ACTIVE_STORAGE_KEY = "ob.active.instance.v1"

export type StoredCredential = {
  token: string
  baseUrl: string
  fingerprint: string
  ended?: "revoked" | "expired"
}

export type InstanceRegistry = {
  activeId: string
  items: BoardInstance[]
  tokens: Record<string, string>
  credentials: Record<string, StoredCredential>
}

export type MinimalStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

let defaultStore: MinimalStorage | null = null
let defaultTokenStore: MinimalStorage | null = null
export function setRegistryStorage(storage: MinimalStorage | null): void { defaultStore = storage }
export function setTokenStorage(storage: MinimalStorage | null): void { defaultTokenStore = storage }

function resolveStorage(storage?: MinimalStorage | null): MinimalStorage | null {
  try { return storage ?? defaultStore ?? (typeof window !== "undefined" ? window.localStorage : null) } catch { return null }
}
function resolveTokenStorage(storage?: MinimalStorage | null): MinimalStorage | null {
  try { return storage ?? defaultTokenStore ?? (typeof window !== "undefined" ? window.sessionStorage : null) } catch { return null }
}

function credMatchesMeta(cred: StoredCredential | undefined, meta: Pick<InstanceMeta, "baseUrl" | "fingerprint">): boolean {
  if (!cred || !cred.token) return false
  if (cred.baseUrl !== meta.baseUrl) return false
  const cfp = normalizeFingerprint(cred.fingerprint), mfp = normalizeFingerprint(meta.fingerprint)
  if (cfp && mfp && cfp !== mfp) return false
  return true
}

export function createRegistry(localBaseUrl = ""): InstanceRegistry {
  return { activeId: "local", items: [createLocalInstance(localBaseUrl)], tokens: {}, credentials: {} }
}

export function addRemoteInstance(reg: InstanceRegistry, meta: InstanceMeta, token: string): InstanceRegistry {
  if (!meta.id || meta.id === "local" || !token) return reg
  const fp = normalizeFingerprint(meta.fingerprint)
  const cleanMeta: InstanceMeta = { ...meta, fingerprint: fp || meta.fingerprint, ended: undefined }
  const next: BoardInstance = { ...cleanMeta, kind: "remote", status: "connecting" }
  const items = reg.items.some((i) => i.id === meta.id)
    ? reg.items.map((i) => (i.id === meta.id ? next : i))
    : [...reg.items, next]
  const cred: StoredCredential = { token, baseUrl: meta.baseUrl, fingerprint: fp }
  return {
    activeId: meta.id,
    items,
    tokens: { ...reg.tokens, [meta.id]: token },
    credentials: { ...reg.credentials, [meta.id]: cred },
  }
}

export function switchActiveInstance(reg: InstanceRegistry, id: string): InstanceRegistry {
  if (!reg.items.some((i) => i.id === id)) return reg
  return { ...reg, activeId: id }
}

export function removeRemoteInstance(reg: InstanceRegistry, id: string, expectedToken?: string): InstanceRegistry {
  if (id === "local") return reg
  if (expectedToken !== undefined && (reg.tokens[id] ?? "") !== expectedToken) return reg
  const items = reg.items.filter((i) => i.id !== id)
  const tokens = { ...reg.tokens }; delete tokens[id]
  const credentials = { ...reg.credentials }; delete credentials[id]
  const activeId = reg.activeId === id ? (items[0]?.id ?? "local") : reg.activeId
  return { activeId, items, tokens, credentials }
}

function readSharedRemotes(store: MinimalStorage | null): InstanceMeta[] {
  if (!store) return []
  try {
    const raw = store.getItem(REGISTRY_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as { remotes?: InstanceMeta[] }
    return Array.isArray(parsed?.remotes)
      ? parsed.remotes.filter((r) => r && typeof r.id === "string" && r.id !== "local").map(({ ended: _e, ...rest }) => rest)
      : []
  } catch { return [] }
}

function readCredentials(tStore: MinimalStorage | null): Record<string, StoredCredential> {
  const out: Record<string, StoredCredential> = {}
  if (!tStore) return out
  try {
    const raw = tStore.getItem(TOKEN_STORAGE_KEY)
    if (!raw) return out
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k === "local" || !v || typeof v !== "object" || Array.isArray(v)) continue
      const c = v as Partial<StoredCredential>
      if (typeof c.token === "string" && c.token && typeof c.baseUrl === "string") {
        out[k] = {
          token: c.token,
          baseUrl: c.baseUrl,
          fingerprint: typeof c.fingerprint === "string" ? normalizeFingerprint(c.fingerprint) : "",
          ...(c.ended === "revoked" || c.ended === "expired" ? { ended: c.ended } : {}),
        }
      }
    }
  } catch { /* ignore */ }
  return out
}

export function loadRegistry(localBaseUrl = "", storage?: MinimalStorage | null, tokStorage?: MinimalStorage | null): InstanceRegistry {
  const fallback = createRegistry(localBaseUrl)
  const store = resolveStorage(storage)
  const tStore = resolveTokenStorage(tokStorage)
  if (!store) return fallback
  try {
    const rawCreds = readCredentials(tStore)
    const tokens: Record<string, string> = {}
    const credentials: Record<string, StoredCredential> = {}
    const remotes: BoardInstance[] = readSharedRemotes(store).map((r) => {
      const cred = rawCreds[r.id]
      if (credMatchesMeta(cred, r)) {
        credentials[r.id] = cred!
        tokens[r.id] = cred!.token
        return { ...r, ended: cred!.ended, kind: "remote" as const, status: (cred!.ended ?? "connecting") as BoardInstance["status"] }
      }
      return { ...r, ended: undefined, kind: "remote" as const, status: "expired" as const }
    })
    const items = [createLocalInstance(localBaseUrl), ...remotes]
    let savedActive: string | null = null
    try { savedActive = tStore?.getItem(ACTIVE_STORAGE_KEY) ?? null } catch { /* ignore */ }
    const activeId = savedActive && items.some((i) => i.id === savedActive) ? savedActive : "local"
    return { activeId, items, tokens, credentials }
  } catch {
    return fallback
  }
}

export function reconcileSharedRemotes(reg: InstanceRegistry, storage?: MinimalStorage | null): InstanceRegistry {
  const store = resolveStorage(storage)
  if (!store) return reg
  const shared = readSharedRemotes(store)
  const byId = new Map(reg.items.filter((i) => i.kind === "remote").map((i) => [i.id, i]))
  const local = reg.items.find((i) => i.id === "local") ?? createLocalInstance("")
  const merged: BoardInstance[] = [local]
  const tokens: Record<string, string> = {}
  const credentials: Record<string, StoredCredential> = {}
  for (const meta of shared) {
    const cur = byId.get(meta.id)
    const cred = reg.credentials[meta.id]
    if (credMatchesMeta(cred, meta)) {
      credentials[meta.id] = cred!
      tokens[meta.id] = cred!.token
      merged.push(cur ? { ...cur, ...meta, ended: cred!.ended, kind: "remote" } : { ...meta, ended: cred!.ended, kind: "remote", status: (cred!.ended ?? "connecting") as BoardInstance["status"] })
    } else {
      merged.push({ ...meta, ended: undefined, kind: "remote", status: "expired" })
    }
  }
  const activeId = merged.some((i) => i.id === reg.activeId) ? reg.activeId : "local"
  return { activeId, items: merged, tokens, credentials }
}

export function saveActiveInstanceId(activeId: string, tokStorage?: MinimalStorage | null): void {
  const tStore = resolveTokenStorage(tokStorage)
  if (!tStore) return
  try { tStore.setItem(ACTIVE_STORAGE_KEY, activeId) } catch { /* ignore */ }
}

export function saveRegistry(
  reg: InstanceRegistry,
  storage?: MinimalStorage | null,
  tokStorage?: MinimalStorage | null,
  opts?: { upsertId?: string; onlyIfPresent?: boolean; removeId?: string; strictTokens?: boolean; skipShared?: boolean },
): void {
  if (!opts?.skipShared) {
    const store = resolveStorage(storage)
    if (store) {
      try {
        const existing = readSharedRemotes(store)
        const map = new Map(existing.map((r) => [r.id, r]))
        let changed = false
        if (opts?.removeId) {
          changed = map.delete(opts.removeId)
        } else if (opts?.upsertId) {
          const hit = reg.items.find((i) => i.kind === "remote" && i.id === opts.upsertId)
          if (hit && (!opts.onlyIfPresent || map.has(hit.id))) {
            const { status: _s, error: _e, ended: _end, ...meta } = hit
            map.set(hit.id, meta)
            changed = true
          }
        } else {
          for (const item of reg.items) {
            if (item.kind !== "remote") continue
            const { status: _s, error: _e, ended: _end, ...meta } = item
            map.set(item.id, meta)
            changed = true
          }
        }
        if (changed) store.setItem(REGISTRY_STORAGE_KEY, JSON.stringify({ remotes: [...map.values()] }))
      } catch { /* ignore private mode */ }
    }
  }
  const tStore = resolveTokenStorage(tokStorage)
  if (tStore) {
    try {
      tStore.setItem(TOKEN_STORAGE_KEY, JSON.stringify(reg.credentials))
      tStore.setItem(ACTIVE_STORAGE_KEY, reg.activeId)
    } catch (err) {
      if (opts?.strictTokens) throw err
    }
  }
}
