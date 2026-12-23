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

const STATUS_READ_ONLY: Partial<Record<InstanceStatus, ReadOnlyReason>> = {
  read_only_http: "http_read_only",
  read_only_scope: "scope",
  reconnecting: "reconnecting",
  unreachable: "unreachable",
  version_mismatch: "version_mismatch",
  connecting: "connecting",
}

export const mergedNeedKey = (instanceId: string, itemId: string): string => `${instanceId}:${itemId}`

export function resolveReadOnlyReason(instance: BoardInstance, writeMode: boolean): ReadOnlyReason | null {
  const fromStatus = STATUS_READ_ONLY[instance.status]
  if (fromStatus) return fromStatus
  if (instance.kind === "remote") {
    if (instance.scope === "read" || instance.serverCanDecide === false) return "scope"
    if (!instance.https && !instance.allowHttpDecisions) return "http_read_only"
  }
  if (instance.kind === "local" && !writeMode) return "local_read_only"
  return null
}

export const describeReadOnlyReason = (reason: ReadOnlyReason): string => READ_ONLY_COPY[reason]

export const isWarnReadOnly = (reason: ReadOnlyReason | null | undefined): boolean =>
  reason === "reconnecting" || reason === "unreachable" || reason === "version_mismatch"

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
    const base = { instanceId: instance.id, instanceName: instance.name, instanceTag: instance.tag, writeMode }
    for (let itemIdx = 0; itemIdx < slice.items.length; itemIdx += 1) {
      const item = slice.items[itemIdx]!
      sortable.push({
        sliceIdx,
        itemIdx,
        entry: {
          ...base,
          key: mergedNeedKey(instance.id, item.id),
          instanceStatus: instance.status,
          item,
          decideMode,
          readOnlyReason,
          queued: queuedByTarget.get(item.id) ?? null,
        },
      })
    }
    for (const row of slice.refused) refused.push({ ...base, item: row })
    if (slice.settled && (slice.settled.rows?.length ?? 0) > 0) settled.push({ ...base, view: slice.settled })
    if (slice.suggestions && (slice.suggestions.count ?? 0) > 0) {
      suggestions.push({ instanceId: instance.id, instanceName: instance.name, instanceTag: instance.tag, view: slice.suggestions })
    }
    if (slice.error) errors.push({ instanceId: instance.id, instanceName: instance.name, message: slice.error })
  }

  const sinceOf = (item: NeedItem) => typeof item.sinceUtc === "string" ? item.sinceUtc : ""
  const ageOf = (item: NeedItem) => typeof item.ageSeconds === "number" ? item.ageSeconds : Number.POSITIVE_INFINITY
  sortable.sort((a, b) => {
    const as = sinceOf(a.entry.item), bs = sinceOf(b.entry.item)
    if (as !== bs) return as && bs ? bs.localeCompare(as) : as ? -1 : 1
    const aa = ageOf(a.entry.item), ba = ageOf(b.entry.item)
    return aa !== ba ? aa - ba : a.sliceIdx - b.sliceIdx || a.itemIdx - b.itemIdx
  })

  return { items: sortable.map((row) => row.entry), excluded, refused, settled, suggestions, errors }
}

export function buildInstanceChips(instances: BoardInstance[], mergedItems: MergedNeedEntry[]): InstanceFilterChip[] {
  const included = instances.filter((instance) => showsData(instance.status))
  if (included.length <= 1) return []
  const counts = new Map<string, number>()
  for (const entry of mergedItems) counts.set(entry.instanceId, (counts.get(entry.instanceId) ?? 0) + 1)
  return [
    { id: "all", label: "All", tag: "", count: mergedItems.length },
    ...included.map((instance) => ({
      id: instance.id, label: instance.name, tag: instance.tag, status: instance.status, count: counts.get(instance.id) ?? 0,
    })),
  ]
}

export function filterMergedNeeds<T extends { instanceId: string }>(items: T[], instanceFilter: string): T[] {
  if (!instanceFilter || instanceFilter === "all") return items
  return items.filter((entry) => entry.instanceId === instanceFilter)
}

export function syncNeedsSlice(instance: BoardInstance, existing?: InstanceNeedsSlice | null): InstanceNeedsSlice {
  if (!existing) return emptySlice(instance)
  const keepFail = !!existing.error && showsData(instance.status) && existing.instance.status !== instance.status
    && (canDecide(instance.status) || instance.status === "connecting")
  return {
    ...existing,
    instance: keepFail
      ? { ...instance, status: existing.instance.status, ...(existing.instance.ended ? { ended: existing.instance.ended } : {}) }
      : instance,
  }
}

export const unverifiedActiveLoadMode = (
  activeId: string,
  instance: { id: string; kind: "local" | "remote"; status: string },
  verified: boolean,
): "fetch" | "wait" | "unreadable" =>
  instance.id !== activeId || instance.kind !== "remote" || verified ? "fetch"
    : instance.status.startsWith("connect") ? "wait" : "unreadable"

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

const DISCONNECTED = "Instance is not connected."
const NEEDS_UPDATE = "Board needs an update to connect"
const IDENTITY_MISMATCH = "Instance identity mismatch"
const abortErr = (kind = "aborted") => Object.assign(new Error(kind), { kind })

export function emptySlice(instance: BoardInstance, error: string | null = null): InstanceNeedsSlice {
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
    if (aborted(reason) || local.signal.aborted) throw abortErr("timeout")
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
        if (!client) return emptySlice(instance, DISCONNECTED)
        let info: InstanceInfo | null = null
        if (instance.kind === "remote") {
          if (typeof client.getSelfStatus === "function") {
            try { await client.getSelfStatus({ signal: boardSignal }) }
            catch (reason: unknown) {
              if (isAuthStop(reason)) throw reason
              if (isMissingEndpointError(reason)) return emptySlice({ ...instance, status: "version_mismatch" }, NEEDS_UPDATE)
              throw reason
            }
          }
          if (typeof client.getInstance === "function") {
            try { info = await client.getInstance({ signal: boardSignal }) }
            catch (reason: unknown) {
              if (isAuthStop(reason)) throw reason
              if (reason instanceof ApiError && reason.retryable) throw reason
              info = null
            }
            if (boardSignal.aborted) throw abortErr()
            if (!identityMatches(info, instance.id, normalizeFingerprint(instance.fingerprint))) {
              if (info) {
                onInstanceOk?.(instance.id, info, requestToken)
                return emptySlice({ ...instance, status: "unreachable" }, IDENTITY_MISMATCH)
              }
              const prev = previousSlices?.get(instance.id)
              return prev
                ? { ...prev, instance: { ...instance, status: "unreachable" }, error: DISCONNECTED }
                : emptySlice({ ...instance, status: "unreachable" }, DISCONNECTED)
            }
          }
        }
        let snapshot: Awaited<ReturnType<ApiClient["getSnapshot"]>>
        let inbox: Awaited<ReturnType<ApiClient["getInbox"]>>
        try {
          ;[snapshot, inbox] = await Promise.all([
            client.getSnapshot({ signal: boardSignal }),
            client.getInbox({ signal: boardSignal }),
          ])
        } catch (reason: unknown) {
          if (instance.kind === "remote" && !boardSignal.aborted && typeof client.getSelfStatus === "function" && !isAuthStop(reason)) {
            try { await client.getSelfStatus({ signal: boardSignal }) }
            catch (statusErr) { if (isAuthStop(statusErr)) throw statusErr }
          }
          throw reason
        }
        if (boardSignal.aborted) throw abortErr()
        if (staleCred()) return previousSlices?.get(instance.id) ?? emptySlice(instance)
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
      if (aborted(reason) || signal?.aborted) throw aborted(reason) ? reason : abortErr()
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
