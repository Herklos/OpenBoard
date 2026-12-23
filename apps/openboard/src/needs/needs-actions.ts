import { ApiError, type ApiClient } from "@openboard/api"
import { actionErrorMessage } from "../board/card-model.ts"
import { aborted, errMsg } from "../instances/recovery.ts"
import { shouldKeepClickId } from "./model.ts"
import { mergedNeedKey, type InstanceNeedsSlice } from "./merged.ts"

export type ActionGuardLike = {
  start(current: string | null): string | null
  finish(startedFor: string | null, current: string | null): void
}

export async function runGuardedNeedsAction<TResolved>(options: {
  guard: ActionGuardLike
  key: string
  resolve: () => Promise<TResolved | null>
  isCurrent: () => boolean
  execute: (resolved: TResolved) => Promise<boolean>
}): Promise<boolean> {
  const started = options.guard.start(options.key)
  if (!started) return false
  try {
    if (!options.isCurrent()) return false
    const resolved = await options.resolve()
    if (!resolved || !options.isCurrent()) return false
    return await options.execute(resolved)
  } finally {
    options.guard.finish(started, options.key)
  }
}

export function createCoalescedFetches(timeoutMs = 10_000) {
  const slots = new Map<string, { ctl: AbortController; t: number; p: Promise<unknown> }>()
  return {
    run<T>(id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const cur = slots.get(id)
      if (cur && Date.now() - cur.t < timeoutMs) return cur.p as Promise<T>
      cur?.ctl.abort()
      const ctl = new AbortController()
      const p = work(ctl.signal).finally(() => { if (slots.get(id)?.p === p) slots.delete(id) })
      slots.set(id, { ctl, t: Date.now(), p })
      return p as Promise<T>
    },
    cancel(id?: string) {
      for (const key of id ? [id] : [...slots.keys()]) {
        const cur = slots.get(key)
        if (!cur) continue
        cur.ctl.abort()
        slots.delete(key)
      }
    },
  }
}

export type SliceCache = { slices: Map<string, InstanceNeedsSlice>; ready: Set<string> }

export function applyBoardInvalidation(cache: SliceCache, dropIds: readonly string[]): SliceCache {
  if (!dropIds.length) return cache
  const slices = new Map(cache.slices)
  const ready = new Set(cache.ready)
  for (const id of dropIds) { slices.delete(id); ready.delete(id) }
  return { slices, ready }
}

export function applyVerificationLossToCache(cache: SliceCache, boardId: string, reason: string | null | undefined): SliceCache {
  return typeof reason === "string" && /identity/i.test(reason) ? applyBoardInvalidation(cache, [boardId]) : cache
}

export function activeRefreshFollowUp(slice: { error: string | null } | null | undefined, asRecovery: boolean) {
  if (!slice) return "idle"
  return slice.error ? (asRecovery ? "refresh_failed" : "idle") : "recovered"
}

const newClickId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

export type NeedsActionClient = Pick<ApiClient, "postAction" | "postSettingsPause" | "getSettings" | "putSettings" | "retryRejected" | "dismissRejected" | "cancelQueued">

export type NeedsActionHost = {
  guard: ActionGuardLike
  setBusyKey: (key: string | null | ((current: string | null) => string | null)) => void
  setActionError: (message: string | null) => void
  resolveClient: (instanceId: string) => Promise<{ client: NeedsActionClient; token: string } | null>
  tokenOf: (instanceId: string) => string
  canAct: (instanceId: string, action: string) => boolean
  isStillCurrent: (instanceId: string, epoch: number, token: string) => boolean
  refreshAfter: (instanceId: string) => Promise<unknown>
  refreshShellMeta: () => void
  reportInstanceError: (instanceId: string, reason: unknown, expectedToken?: string) => void
  clickIds: Map<string, string>
  epochRef: { current: number }
}

async function runWork(host: NeedsActionHost, instanceId: string, expectedToken: string | undefined, work: () => Promise<unknown>): Promise<boolean> {
  const epoch = host.epochRef.current
  try {
    const result = await work()
    if (result && typeof result === "object" && "status" in result) {
      const action = result as { status: number; sentence?: string; outcome: string; code?: string }
      const failed = actionErrorMessage(action)
      if (failed) {
        const kind = (["expired", "revoked"] as const).find((k) => action.code === k || action.outcome === k)
        if (action.status === 401 && kind) host.reportInstanceError(instanceId, new ApiError(kind, false, failed, 401), expectedToken)
        if (host.epochRef.current !== epoch) return false
        host.setActionError(failed)
        return false
      }
    }
    return host.epochRef.current === epoch
  } catch (reason) {
    if (aborted(reason)) return false
    const authStop = reason instanceof ApiError && (reason.kind === "revoked" || reason.kind === "expired")
    if (authStop || host.epochRef.current === epoch) {
      host.reportInstanceError(instanceId, reason, expectedToken)
      if (host.epochRef.current === epoch) host.setActionError(errMsg(reason))
    }
    return false
  }
}

async function withGuard(
  host: NeedsActionHost,
  instanceId: string,
  key: string,
  action: string,
  execute: (client: NeedsActionClient, token: string) => Promise<boolean>,
): Promise<boolean> {
  const composite = mergedNeedKey(instanceId, key)
  const epoch = host.epochRef.current
  const tokenAtStart = host.tokenOf(instanceId)
  let ok = false
  try {
    ok = await runGuardedNeedsAction({
      guard: host.guard,
      key: composite,
      resolve: async () => {
        host.setBusyKey(composite)
        host.setActionError(null)
        return host.resolveClient(instanceId)
      },
      isCurrent: () => host.isStillCurrent(instanceId, epoch, tokenAtStart),
      execute: async ({ client, token }) => host.canAct(instanceId, action) ? execute(client, token) : false,
    })
  } finally {
    host.setBusyKey((current) => current === composite ? null : current)
  }
  if (!ok || host.epochRef.current !== epoch) return ok
  await host.refreshAfter(instanceId)
  if (host.epochRef.current === epoch) host.refreshShellMeta()
  return host.epochRef.current === epoch
}

export function runNeedsAction(
  host: NeedsActionHost,
  instanceId: string,
  key: string,
  payload: Record<string, unknown>,
  channel?: "pause",
): Promise<boolean> {
  const action = channel === "pause" ? "resume" : typeof payload.action === "string" ? payload.action : ""
  return withGuard(host, instanceId, key, action, async (client, token) => {
    if (channel === "pause") {
      return runWork(host, instanceId, token, async () => {
        const pause = await client.postSettingsPause({ paused: false })
        const settings = await client.getSettings()
        const record = settings && typeof settings === "object" ? settings as { path?: string; version?: string; values?: Record<string, unknown> } : null
        if (record?.values?.["runner.enabled"] !== false) return pause
        await client.putSettings({ files: { [record.path ?? ""]: record.version ?? "" }, changes: [{ key: "runner.enabled", value: true }] })
        return pause
      })
    }
    const idempotent = action === "approve" || action === "reject" || action === "choose"
    const clickKey = mergedNeedKey(instanceId, key)
    return runWork(host, instanceId, token, async () => {
      const actionEpoch = host.epochRef.current
      let body = payload
      if (idempotent) {
        const given = typeof payload.clickId === "string" && payload.clickId ? payload.clickId : ""
        const clickId = given || host.clickIds.get(clickKey) || newClickId()
        host.clickIds.set(clickKey, clickId)
        if (!given) body = { ...payload, clickId }
      }
      try {
        const result = await client.postAction(body)
        if (host.epochRef.current === actionEpoch && idempotent && !shouldKeepClickId(result.status)) host.clickIds.delete(clickKey)
        return result
      } catch (error) {
        if (host.epochRef.current === actionEpoch && idempotent && !shouldKeepClickId(error)) host.clickIds.delete(clickKey)
        throw error
      }
    })
  })
}

export function runNeedsInboxAction(
  host: NeedsActionHost,
  instanceId: string,
  key: string,
  work: (client: NeedsActionClient) => Promise<unknown>,
): Promise<boolean> {
  return withGuard(host, instanceId, key, key.split(":")[0] || "retry", (client, token) => runWork(host, instanceId, token, () => work(client)))
}
