import { ApiError, type ApiClient, type InboxItem, type InstanceInfo, type NeedItem, type NeedsSuggestions, type SettledView } from "@openboard/api"
import { normalizeFingerprint } from "../instances/pairing.ts"
import { identityMatches, isAuthStop, isMissingEndpointError } from "../instances/probe-helpers.ts"
import { canDecide, mapStatusFromError, showsData, type BoardInstance, type InstanceStatus } from "../instances/store.ts"
import { aborted, errMsg } from "../instances/recovery.ts"
import { extractNeedsView, extractQueuedItems, extractRefusedItems, type RefusedItem } from "./model.ts"

export type ReadOnlyReason =
  | "http_read_only"
  | "scope"
  | "reconnecting"
  | "unreachable"
  | "version_mismatch"
  | "connecting"
  | "local_read_only"

export type InstanceNeedsSlice = {
  instance: BoardInstance
  writeMode: boolean
  items: NeedItem[]
  queued: InboxItem[]
  refused: RefusedItem[]
  settled: SettledView | null
  suggestions: NeedsSuggestions | null
  error: string | null
}

export type MergedNeedEntry = {
  key: string
  instanceId: string
  instanceName: string
  instanceTag: string
  instanceStatus: InstanceStatus
  item: NeedItem
  writeMode: boolean
  decideMode: boolean
  readOnlyReason: ReadOnlyReason | null
  queued: InboxItem | null
}

export type ExcludedInstanceNotice = {
  instanceId: string
  instanceName: string
  instanceTag: string
  status: "revoked" | "expired"
  message: string
  actionLabel: string
}

export type InstanceFilterChip = {
  id: string
  label: string
  tag: string
  status?: InstanceStatus
  count: number
}

export type MergedRefusedEntry = {
  instanceId: string
  instanceName: string
  instanceTag: string
  writeMode: boolean
  item: RefusedItem
}

export type MergedSettledEntry = {
  instanceId: string
  instanceName: string
  instanceTag: string
  writeMode: boolean
  view: SettledView
}

export type MergedSuggestionEntry = {
  instanceId: string
  instanceName: string
  instanceTag: string
  view: NeedsSuggestions
}

export type MergedNeedsResult = {
  items: MergedNeedEntry[]
  excluded: ExcludedInstanceNotice[]
  refused: MergedRefusedEntry[]
  settled: MergedSettledEntry[]
  suggestions: MergedSuggestionEntry[]
  errors: Array<{ instanceId: string; instanceName: string; message: string }>
}

const READ_ONLY_COPY: Record<ReadOnlyReason, string> = {
  http_read_only: "Read-only · reached over http",
  scope: "Read-only · read-only access",
  reconnecting: "Reconnecting… may be out of date",
  unreachable: "Unreachable · may be out of date",
  version_mismatch: "Version mismatch · update OpenBoard to decide",
  connecting: "Connecting…",
  local_read_only: "Read-only. Actions are unavailable.",
}

export const mergedNeedKey = (instanceId: string, itemId: string): string => `${instanceId}:${itemId}`

export function resolveReadOnlyReason(instance: BoardInstance, writeMode: boolean): ReadOnlyReason | null {
  switch (instance.status) {
    case "read_only_http": return "http_read_only"
    case "read_only_scope": return "scope"
    case "reconnecting": return "reconnecting"
    case "unreachable": return "unreachable"
    case "version_mismatch": return "version_mismatch"
    case "connecting": return "connecting"
    default: break
  }
  if (instance.kind === "remote") {
    if (instance.scope === "read" || instance.serverCanDecide === false) return "scope"
    if (!instance.https && !instance.allowHttpDecisions) return "http_read_only"
  }
  if (instance.kind === "local" && !writeMode) return "local_read_only"
  return null
}

export function describeReadOnlyReason(reason: ReadOnlyReason): string {
  return READ_ONLY_COPY[reason]
}

function excludedNotice(instance: BoardInstance): ExcludedInstanceNotice {
  const status = instance.status === "expired" ? "expired" : "revoked"
  const detail = status === "expired"
    ? "this browser's token expired."
    : "this browser's access was revoked."
  return {
    instanceId: instance.id,
    instanceName: instance.name,
    instanceTag: instance.tag,
    status,
    message: `${instance.name} isn't included: ${detail}`,
    actionLabel: "Pair again",
  }
}

export function mergeInstanceNeeds(slices: InstanceNeedsSlice[]): MergedNeedsResult {
  const sortable: Array<{ entry: MergedNeedEntry; sliceIdx: number; itemIdx: number }> = []
  const excluded: ExcludedInstanceNotice[] = []
  const refused: MergedRefusedEntry[] = []
  const settled: MergedSettledEntry[] = []
  const suggestions: MergedSuggestionEntry[] = []
  const errors: Array<{ instanceId: string; instanceName: string; message: string }> = []

  for (let sliceIdx = 0; sliceIdx < slices.length; sliceIdx += 1) {
    const slice = slices[sliceIdx]!
    const { instance } = slice
    if (!showsData(instance.status)) {
      if (instance.kind !== "local") excluded.push(excludedNotice(instance))
      continue
    }
    const readOnlyReason = resolveReadOnlyReason(instance, instance.kind === "local" && slice.writeMode)
    const writeMode = instance.kind === "local" && slice.writeMode && readOnlyReason === null
    const decideMode = readOnlyReason === null && (writeMode || (instance.kind === "remote" && canDecide(instance.status)))
    const queuedByTarget = new Map<string, InboxItem>()
    for (const row of slice.queued) {
      if (row.targetId && !queuedByTarget.has(row.targetId)) queuedByTarget.set(row.targetId, row)
    }
    for (let itemIdx = 0; itemIdx < slice.items.length; itemIdx += 1) {
      const item = slice.items[itemIdx]!
      sortable.push({
        sliceIdx,
        itemIdx,
        entry: {
          key: mergedNeedKey(instance.id, item.id),
          instanceId: instance.id,
          instanceName: instance.name,
          instanceTag: instance.tag,
          instanceStatus: instance.status,
          item,
          writeMode,
          decideMode,
          readOnlyReason,
          queued: queuedByTarget.get(item.id) ?? null,
        },
      })
    }
    for (const row of slice.refused) {
      refused.push({ instanceId: instance.id, instanceName: instance.name, instanceTag: instance.tag, writeMode, item: row })
    }
    if (slice.settled && (slice.settled.rows?.length ?? 0) > 0) {
      settled.push({ instanceId: instance.id, instanceName: instance.name, instanceTag: instance.tag, writeMode, view: slice.settled })
    }
    if (slice.suggestions && (slice.suggestions.count ?? 0) > 0) {
      suggestions.push({ instanceId: instance.id, instanceName: instance.name, instanceTag: instance.tag, view: slice.suggestions })
    }
    if (slice.error) {
      errors.push({ instanceId: instance.id, instanceName: instance.name, message: slice.error })
    }
  }

  sortable.sort((a, b) => {
    const aSince = typeof a.entry.item.sinceUtc === "string" ? a.entry.item.sinceUtc : ""
    const bSince = typeof b.entry.item.sinceUtc === "string" ? b.entry.item.sinceUtc : ""
    if (aSince && bSince && aSince !== bSince) return bSince.localeCompare(aSince)
    if (aSince !== bSince) return aSince ? -1 : 1
    const aAge = typeof a.entry.item.ageSeconds === "number" ? a.entry.item.ageSeconds : Number.POSITIVE_INFINITY
    const bAge = typeof b.entry.item.ageSeconds === "number" ? b.entry.item.ageSeconds : Number.POSITIVE_INFINITY
    if (aAge !== bAge) return aAge - bAge
    if (a.sliceIdx !== b.sliceIdx) return a.sliceIdx - b.sliceIdx
    return a.itemIdx - b.itemIdx
  })

  return {
    items: sortable.map((row) => row.entry),
    excluded,
    refused,
    settled,
    suggestions,
    errors,
  }
}

export function buildInstanceChips(instances: BoardInstance[], mergedItems: MergedNeedEntry[]): InstanceFilterChip[] {
  const included = instances.filter((instance) => showsData(instance.status))
  if (included.length <= 1) return []
  const counts = new Map<string, number>()
  for (const entry of mergedItems) counts.set(entry.instanceId, (counts.get(entry.instanceId) ?? 0) + 1)
  return [
    { id: "all", label: "All", tag: "", count: mergedItems.length },
    ...included.map((instance) => ({
      id: instance.id,
      label: instance.name,
      tag: instance.tag,
      status: instance.status,
      count: counts.get(instance.id) ?? 0,
    })),
  ]
}

export function filterMergedNeeds(items: MergedNeedEntry[], instanceFilter: string): MergedNeedEntry[] {
  if (!instanceFilter || instanceFilter === "all") return items
  return items.filter((entry) => entry.instanceId === instanceFilter)
}

export function syncNeedsSlice(instance: BoardInstance, existing?: InstanceNeedsSlice | null): InstanceNeedsSlice {
  if (!existing) return { instance, writeMode: false, items: [], queued: [], refused: [], settled: null, suggestions: null, error: null }
  if (!existing.error || !showsData(instance.status) || !canDecide(instance.status) || existing.instance.status === instance.status) {
    return { ...existing, instance }
  }
  return {
    ...existing,
    instance: {
      ...instance,
      status: existing.instance.status,
      ...(existing.instance.ended ? { ended: existing.instance.ended } : {}),
    },
  }
}

export const NEEDS_FETCH_TIMEOUT_MS = 10_000
export const NEEDS_IDLE_REFRESH_MS = 15_000

export function includedBoardsPending(includedIds: readonly string[], ready: ReadonlySet<string>): boolean {
  return includedIds.some((id) => !ready.has(id))
}

export type FetchMergedNeedsOptions = {
  instances: BoardInstance[]
  clientFor: (id: string, signal?: AbortSignal) => ApiClient | null | Promise<ApiClient | null>
  signal?: AbortSignal
  previousSlices?: ReadonlyMap<string, InstanceNeedsSlice>
  onInstanceOk?: (id: string, info: InstanceInfo | null, token?: string) => void
  onInstanceError?: (id: string, error: unknown, token?: string) => void
  onSlice?: (slice: InstanceNeedsSlice) => void
  tokenFor?: (id: string) => string | undefined
  timeoutMs?: number
}

function emptySlice(instance: BoardInstance, error: string | null = null): InstanceNeedsSlice {
  return { instance, writeMode: false, items: [], queued: [], refused: [], settled: null, suggestions: null, error }
}

function withBoardTimeout<T>(ms: number, parent: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const local = new AbortController()
  const timer = setTimeout(() => local.abort(), ms)
  const onParent = () => local.abort()
  parent?.addEventListener("abort", onParent)
  if (parent?.aborted) local.abort()
  return run(local.signal).finally(() => {
    clearTimeout(timer)
    parent?.removeEventListener("abort", onParent)
  }).catch((reason: unknown) => {
    if (parent?.aborted) throw reason
    if (aborted(reason) || local.signal.aborted) throw Object.assign(new Error("timeout"), { kind: "timeout" })
    throw reason
  })
}

export async function fetchMergedNeeds(options: FetchMergedNeedsOptions): Promise<InstanceNeedsSlice[]> {
  const { instances, clientFor, signal, previousSlices, onInstanceOk, onInstanceError, onSlice, tokenFor, timeoutMs = NEEDS_FETCH_TIMEOUT_MS } = options
  return Promise.all(instances.map(async (instance): Promise<InstanceNeedsSlice> => {
    const publish = (slice: InstanceNeedsSlice) => { onSlice?.(slice); return slice }
    if (!showsData(instance.status)) return publish(emptySlice(instance))
    const requestToken = tokenFor?.(instance.id)
    const staleCred = () => requestToken !== undefined && tokenFor?.(instance.id) !== requestToken
    try {
      return publish(await withBoardTimeout(timeoutMs, signal, async (boardSignal) => {
        const client = await clientFor(instance.id, boardSignal)
        if (!client) return emptySlice(instance, "Instance is not connected.")
        const needsProbe = instance.kind === "remote"
        const probeIdentity = needsProbe && typeof client.getInstance === "function"
        const probeSelf = needsProbe && typeof client.getSelfStatus === "function"
        let snapshot: Awaited<ReturnType<ApiClient["getSnapshot"]>>
        let inbox: Awaited<ReturnType<ApiClient["getInbox"]>>
        let info: InstanceInfo | null
        let selfMissing = false
        try {
          ;[snapshot, inbox, info, selfMissing] = await Promise.all([
            client.getSnapshot({ signal: boardSignal }),
            client.getInbox({ signal: boardSignal }),
            probeIdentity
              ? client.getInstance({ signal: boardSignal }).catch((reason: unknown) => {
                  if (isAuthStop(reason)) throw reason
                  if (reason instanceof ApiError && reason.retryable) throw reason
                  return null
                })
              : Promise.resolve(null),
            probeSelf
              ? client.getSelfStatus({ signal: boardSignal }).then(
                () => false,
                (reason: unknown) => {
                  if (isAuthStop(reason)) throw reason
                  if (isMissingEndpointError(reason)) return true
                  throw reason
                },
              )
              : Promise.resolve(false),
          ])
        } catch (reason: unknown) {
          if (!aborted(reason) && !boardSignal.aborted && needsProbe && typeof client.getSelfStatus === "function" && !isAuthStop(reason)) {
            try { await client.getSelfStatus({ signal: boardSignal }) }
            catch (statusErr) { if (isAuthStop(statusErr)) throw statusErr }
          }
          throw reason
        }
        if (boardSignal.aborted) throw Object.assign(new Error("aborted"), { kind: "aborted" })
        if (staleCred()) return previousSlices?.get(instance.id) ?? emptySlice(instance)
        if (selfMissing) {
          return emptySlice({ ...instance, status: "version_mismatch" }, "Board needs an update to connect")
        }
        if (probeIdentity && !identityMatches(info, instance.id, normalizeFingerprint(instance.fingerprint))) {
          if (info) {
            onInstanceOk?.(instance.id, info, requestToken)
            return emptySlice({ ...instance, status: "unreachable" }, "Instance identity mismatch")
          }
          const prev = previousSlices?.get(instance.id)
          if (prev) {
            return { ...prev, instance: { ...instance, status: "unreachable" }, error: "Instance is not connected." }
          }
          return emptySlice({ ...instance, status: "unreachable" }, "Instance is not connected.")
        }
        onInstanceOk?.(instance.id, info, requestToken)
        const view = extractNeedsView(snapshot)
        return {
          instance,
          writeMode: instance.kind === "local" ? snapshot.write === true : false,
          items: view.items ?? [],
          queued: extractQueuedItems(inbox),
          refused: extractRefusedItems(inbox),
          settled: view.settled ?? null,
          suggestions: view.suggestions ?? null,
          error: null,
        }
      }))
    } catch (reason: unknown) {
      if (aborted(reason) || signal?.aborted) throw aborted(reason) ? reason : Object.assign(new Error("aborted"), { kind: "aborted" })
      if (staleCred()) return publish(previousSlices?.get(instance.id) ?? emptySlice(instance))
      onInstanceError?.(instance.id, reason, requestToken)
      const mapped = mapStatusFromError(reason)
      if (mapped === "revoked" || mapped === "expired") {
        return publish(emptySlice({ ...instance, status: mapped, ended: mapped }))
      }
      const prev = previousSlices?.get(instance.id)
      if (prev && showsData(mapped)) {
        return publish({ ...prev, instance: { ...instance, status: mapped }, error: errMsg(reason) })
      }
      return publish(emptySlice({ ...instance, status: mapped }, errMsg(reason)))
    }
  }))
}
