import { ApiError, type ApiClient } from "@openboard/api"
import { normalizeFingerprint } from "./pairing.ts"
import { createProbeClient, onFailure, stateOf, type BoardInstance, type InstanceMeta } from "./store.ts"
import type { InstanceRegistry } from "./registry.ts"

export function isAuthStop(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.kind === "expired" || error.kind === "revoked"
}

export function isEndedError(error: unknown): boolean {
  return error instanceof ApiError && (error.kind === "revoked" || error.kind === "expired")
}

export function isMissingEndpointError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501)
}

export function applyRemoteFailure(prev: InstanceRegistry, targetId: string, error: unknown, localVersion: string): { next: InstanceRegistry; changedEnded: boolean } {
  const errStatus = error instanceof ApiError ? (error.status ?? 0) : 0
  const errKind = error instanceof ApiError ? error.kind : undefined
  const errMsg = error instanceof Error ? error.message : undefined
  let changedEnded = false
  const items = prev.items.map((item) => {
    if (item.id !== targetId) return item
    const failed = onFailure(item, errStatus, errKind)
    const rawStatus = stateOf(failed, localVersion)
    const nextStatus = rawStatus === "connected" ? "reconnecting" : rawStatus
    if (failed.ended && failed.ended !== item.ended) changedEnded = true
    return { ...failed, status: nextStatus, ...(errMsg ? { error: errMsg } : { error: undefined }) }
  })
  let credentials = prev.credentials
  if (changedEnded) {
    const failedItem = items.find((i) => i.id === targetId)
    const curCred = prev.credentials[targetId]
    if (curCred && (failedItem?.ended === "revoked" || failedItem?.ended === "expired")) {
      credentials = { ...prev.credentials, [targetId]: { ...curCred, ended: failedItem.ended } }
    }
  }
  return { next: { ...prev, items, credentials }, changedEnded }
}

export function applyInstanceProbe(
  prev: InstanceRegistry,
  targetId: string,
  targetKind: BoardInstance["kind"],
  info: Awaited<ReturnType<ApiClient["getInstance"]>> | null,
  localVersion: string,
  selfAccess?: InstanceMeta["scope"],
): InstanceRegistry {
  const items = prev.items.map((item) => {
    if (item.id !== targetId) return item
    const httpDecisions = info?.capabilities?.http_decisions ?? item.allowHttpDecisions
    const updated: InstanceMeta = {
      ...item,
      name: targetKind === "local" ? item.name : (info?.name || item.name),
      version: info?.version || item.version,
      fingerprint: info?.fingerprint || item.fingerprint,
      allowHttpDecisions: httpDecisions,
      scope: selfAccess ?? item.scope,
      misses: 0,
      ended: undefined,
    }
    const nextStatus = targetKind === "local" ? "connected" : stateOf(updated, localVersion)
    const serverCanDecide = info?.capabilities ? info.capabilities.decide === true : item.serverCanDecide
    return { ...updated, status: nextStatus, serverCanDecide, error: undefined }
  })
  let credentials = prev.credentials
  const updatedItem = items.find((i) => i.id === targetId)
  const curCred = prev.credentials[targetId]
  if (targetKind === "remote" && updatedItem && curCred) {
    const { status: _s, error: _e, ended: _end, serverCanDecide: _d, ...meta } = updatedItem
    credentials = { ...prev.credentials, [targetId]: { ...curCred, meta } }
  }
  return { ...prev, items, credentials }
}

export function identityMatches(info: { id?: string; fingerprint?: string } | null, targetId: string, expectedFp: string): boolean {
  const gotFp = normalizeFingerprint(info?.fingerprint)
  return Boolean(info && info.id === targetId && (!expectedFp || gotFp === expectedFp))
}

export async function verifyRemoteIdentity(baseUrl: string, targetId: string, expectedFp: string, signal?: AbortSignal): Promise<boolean> {
  const idInfo = await createProbeClient(baseUrl).getPairIdentity({ signal })
  return identityMatches(idInfo, targetId, expectedFp)
}
