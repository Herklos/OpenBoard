import { useCallback, useMemo, useRef, type MutableRefObject } from "react"
import { ApiError, type ApiClient, type InstanceInfo } from "@openboard/api"
import { normalizeFingerprint } from "./pairing"
import { applyInstanceProbe, applyRemoteFailure, isMissingEndpointError, verifyRemoteIdentity } from "./probe-helpers"
import { saveRegistry, type InstanceRegistry } from "./registry"
import { createLocalClient, createRemoteClient, mapStatusFromError, stateOf, type BoardInstance } from "./store"

export type InstanceAccess = {
  clientFor: (id: string, signal?: AbortSignal) => Promise<ApiClient | null>
  reportInstanceOk: (id: string, info?: InstanceInfo | null) => void
  reportInstanceError: (id: string, error: unknown, expectedToken?: string) => void
}

type Deps = {
  registryRef: MutableRefObject<InstanceRegistry>
  bootToken: string
  versionRef: MutableRefObject<string>
  commitRegistry: (updater: (cur: InstanceRegistry) => InstanceRegistry, persist?: Parameters<typeof saveRegistry>[3]) => InstanceRegistry
  updateInstance: (id: string, patch: Partial<BoardInstance>) => void
}

const IDENTITY_TTL_MS = 60_000
const SHARED_KEYS = ["status", "misses", "error", "scope", "allowHttpDecisions", "serverCanDecide", "ended", "name", "version", "fingerprint"] as const
const AUTH_OR_PERMISSION = new Set(["revoked", "expired", "unauthorized", "scope", "http_read_only", "http_decisions_disabled"])

const unchanged = (a: BoardInstance, b: BoardInstance) => SHARED_KEYS.every((key) => a[key] === b[key])

export function useInstanceAccess({ registryRef, bootToken, versionRef, commitRegistry, updateInstance }: Deps): InstanceAccess {
  const identityRef = useRef(new Map<string, { key: string; until: number }>())

  const clientFor = useCallback(async (id: string, signal?: AbortSignal): Promise<ApiClient | null> => {
    const cur = registryRef.current
    const target = cur.items.find((i) => i.id === id)
    if (!target) return null
    if (target.kind === "local") return bootToken ? createLocalClient("", bootToken) : null
    const token = cur.tokens[id] ?? ""
    if (!token || target.ended) return null
    const fingerprint = normalizeFingerprint(target.fingerprint)
    const key = `${target.baseUrl}|${fingerprint}|${token}`
    const seen = identityRef.current.get(id)
    if (seen?.key !== key || seen.until < Date.now()) {
      identityRef.current.delete(id)
      try {
        if (!(await verifyRemoteIdentity(target.baseUrl, id, fingerprint, signal))) {
          updateInstance(id, { status: "unreachable", error: "Instance identity mismatch" })
          return null
        }
      } catch (error) {
        if (isMissingEndpointError(error)) {
          updateInstance(id, { status: "version_mismatch", error: "Board needs an update to connect" })
          return null
        }
        throw error
      }
      identityRef.current.set(id, { key, until: Date.now() + IDENTITY_TTL_MS })
    }
    return createRemoteClient(target.baseUrl, token)
  }, [registryRef, updateInstance, bootToken])

  const reportInstanceOk = useCallback((id: string, info?: InstanceInfo | null) => {
    const cur = registryRef.current
    const item = cur.items.find((i) => i.id === id)
    if (!item) return
    const after = applyInstanceProbe(cur, id, item.kind, info ?? null, versionRef.current).items.find((i) => i.id === id)
    if (!after || unchanged(item, after)) return
    commitRegistry((prev) => applyInstanceProbe(prev, id, item.kind, info ?? null, versionRef.current), item.kind === "remote" ? { upsertId: id, onlyIfPresent: true } : undefined)
  }, [registryRef, versionRef, commitRegistry])

  const reportInstanceError = useCallback((id: string, error: unknown, expectedToken?: string) => {
    const cur = registryRef.current
    const item = cur.items.find((i) => i.id === id)
    if (!item) return
    if (expectedToken !== undefined && item.kind === "remote" && (cur.tokens[id] ?? "") !== expectedToken) return
    const kind = error instanceof ApiError ? error.kind : ""
    const status = error instanceof ApiError ? error.status : 0
    if (id === cur.activeId && !AUTH_OR_PERMISSION.has(kind) && status !== 401 && status !== 403) return
    const message = error instanceof Error ? error.message : undefined
    if (item.kind === "local") {
      const mapped = mapStatusFromError(error)
      if (mapped !== item.status) updateInstance(id, { status: mapped, error: message })
      return
    }
    if (kind === "http_read_only" || kind === "http_decisions_disabled") {
      const patched = { ...item, allowHttpDecisions: false }
      const next = { ...patched, status: stateOf(patched, versionRef.current), error: message }
      if (!unchanged(item, next)) commitRegistry((prev) => ({ ...prev, items: prev.items.map((i) => i.id === id ? next : i) }), { upsertId: id, onlyIfPresent: true })
      return
    }
    let ended = false
    const next = commitRegistry((prev) => {
      const before = prev.items.find((i) => i.id === id)
      const result = applyRemoteFailure(prev, id, error, versionRef.current)
      const after = result.next.items.find((i) => i.id === id)
      if (!before || !after || unchanged(before, after)) return prev
      ended = result.changedEnded
      return result.next
    })
    if (ended) saveRegistry(next, undefined, undefined, { skipShared: true })
  }, [registryRef, versionRef, commitRegistry, updateInstance])

  return useMemo(() => ({ clientFor, reportInstanceOk, reportInstanceError }), [clientFor, reportInstanceOk, reportInstanceError])
}
