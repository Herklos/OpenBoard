import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { ApiError, type ApiClient, type Inbox, type NeedItem, type Snapshot } from "@openboard/api"
import type { BoardInstance } from "../../../apps/openboard/src/instances/store.ts"
import {
  fetchMergedNeeds,
  mergeInstanceNeeds,
  syncNeedsSlice,
  type InstanceNeedsSlice,
} from "../../../apps/openboard/src/needs/merged.ts"
import { applyBoardInvalidation } from "../../../apps/openboard/src/needs/needs-actions.ts"

const makeInstance = (over: Partial<BoardInstance> = {}): BoardInstance => ({
  id: "local",
  name: "Mac mini",
  tag: "MM",
  kind: "local",
  baseUrl: "",
  host: "localhost",
  https: true,
  scope: "decide",
  allowHttpDecisions: true,
  version: "0.13.0",
  misses: 0,
  status: "connected",
  ...over,
})

const makeNeed = (id: string, ageSeconds = 30): NeedItem => ({
  id,
  title: `Title ${id}`,
  gate: true,
  ageSeconds,
})

const snap = (items: NeedItem[], write = true): Snapshot => ({ write, views: { needs: { items } } } as unknown as Snapshot)
const emptyInbox: Inbox = { items: [] }

test("shells keep Needs mounted and gate credential-dependent routes when active board ends", async () => {
  const { hidesContent } = await import("../../../apps/openboard/src/components/shell/content-gate.ts")
  assert.equal(hidesContent("revoked", "/board"), true)
  assert.equal(hidesContent("expired", "/activity"), true)
  assert.equal(hidesContent("revoked", "/needs"), false)
  assert.equal(hidesContent("expired", "/pair"), false)
  assert.equal(hidesContent("connected", "/board"), false)
  const web = readFileSync(new URL("../../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
  const native = readFileSync(new URL("../../../apps/openboard/src/components/shell/AppShell.native.tsx", import.meta.url), "utf8")
  assert.match(web, /hidesContent\(status,\s*pathname\)/)
  assert.match(native, /hidesContent\(status,\s*pathname\)/)
  assert.doesNotMatch(web, /status === "revoked" \|\| status === "expired" \? null/)
  assert.doesNotMatch(native, /status === "revoked" \|\| status === "expired" \? null/)
})

test("useNeedsData gives each board its own abort lifecycle so live refresh cannot cancel peers", () => {
  const src = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.doesNotMatch(src, /let inFlight: AbortController \| null = null/)
  assert.doesNotMatch(src, /inFlight\?\.abort\(\)/)
  assert.match(src, /AbortController/)
  assert.match(src, /activeId/)
})

test("active-board refresh aborts only that board's in-flight fetch", async () => {
  const local = makeInstance({ id: "local", name: "Mac mini", tag: "MM" })
  const remote = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const waitAbort = (signal?: AbortSignal) => new Promise<never>((_, reject) => {
    if (signal?.aborted) {
      reject(new ApiError("aborted", false, "aborted"))
      return
    }
    signal?.addEventListener("abort", () => reject(new ApiError("aborted", false, "aborted")), { once: true })
  })
  let remoteCalls = 0
  let remoteAborted = 0
  const clients: Record<string, ApiClient> = {
    local: {
      getSnapshot: async () => snap([makeNeed("T-1")]),
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
    hz: {
      getSelfStatus: async ({ signal }: { signal?: AbortSignal }) => {
        remoteCalls += 1
        try {
          return await waitAbort(signal)
        } catch (error) {
          remoteAborted += 1
          throw error
        }
      },
      getSnapshot: async ({ signal }: { signal?: AbortSignal }) => waitAbort(signal),
      getInbox: async ({ signal }: { signal?: AbortSignal }) => waitAbort(signal),
      getInstance: async ({ signal }: { signal?: AbortSignal }) => waitAbort(signal),
    } as unknown as ApiClient,
  }

  const remoteCtl = new AbortController()
  const remotePending = fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    signal: remoteCtl.signal,
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(remoteCalls, 1)

  const localCtl = new AbortController()
  const localSlices = await fetchMergedNeeds({
    instances: [local],
    clientFor: (id) => clients[id] ?? null,
    signal: localCtl.signal,
  })
  assert.deepEqual(localSlices[0]?.items.map((item) => item.id), ["T-1"])
  assert.equal(remoteAborted, 0)

  localCtl.abort()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(remoteAborted, 0)

  remoteCtl.abort()
  await assert.rejects(() => remotePending)
  assert.equal(remoteAborted, 1)
})

test("syncNeedsSlice keeps a failed refresh read-only until the next successful fetch", () => {
  const registry = makeInstance({ id: "hz", kind: "remote", status: "connected", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const failed: InstanceNeedsSlice = {
    instance: { ...registry, status: "unreachable" },
    writeMode: false,
    items: [makeNeed("K-1")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: "Connection refused",
  }
  const synced = syncNeedsSlice(registry, failed)
  assert.equal(synced.instance.status, "unreachable")
  assert.equal(synced.error, "Connection refused")
  const merged = mergeInstanceNeeds([synced])
  assert.equal(merged.items[0]?.decideMode, false)
  assert.equal(merged.items[0]?.readOnlyReason, "unreachable")

  const recovered = syncNeedsSlice(registry, { ...failed, instance: registry, error: null })
  assert.equal(recovered.instance.status, "connected")
  assert.equal(mergeInstanceNeeds([recovered]).items[0]?.decideMode, true)
})

test("fetchMergedNeeds binds failures to the request credential and ignores a rotated token", async () => {
  const remote = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  let token = "old-token"
  const failures: Array<{ id: string; token?: string }> = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSelfStatus: async () => ({ access: "decide" }),
      getInstance: async () => ({ id: "hz", name: "Hetzner", version: "0.13.0", capabilities: { decide: true } }),
      getSnapshot: async () => {
        token = "new-token"
        throw new ApiError("revoked", false, "Device revoked", 401)
      },
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => token,
    onInstanceError: (id, _error, used) => failures.push({ id, token: used }),
  })
  assert.deepEqual(failures, [])
  assert.equal(slices[0]?.instance.status, "connected")
  assert.equal(slices[0]?.instance.ended, undefined)
})

test("fetchMergedNeeds reports revocation only for the credential that failed", async () => {
  const remote = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const token = "live-token"
  const failures: Array<{ id: string; token?: string }> = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSelfStatus: async () => ({ access: "decide" }),
      getInstance: async () => ({ id: "hz", name: "Hetzner", version: "0.13.0", capabilities: { decide: true } }),
      getSnapshot: async () => { throw new ApiError("revoked", false, "Device revoked", 401) },
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => token,
    onInstanceError: (id, _error, used) => failures.push({ id, token: used }),
  })
  assert.deepEqual(failures, [{ id: "hz", token: "live-token" }])
  assert.equal(slices[0]?.instance.status, "revoked")
})

test("needs fetch signature includes credentials and reportInstanceError checks the token", () => {
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  assert.match(needs, /tokenFor|tokens|credential/)
  assert.match(access, /expectedToken|tokens\[id\].*!==|!==.*expectedToken/)
})

test("Needs empty state keeps the single-board copy", () => {
  const view = readFileSync(new URL("../../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
  assert.match(view, /Nothing needs you/)
  assert.doesNotMatch(view, /Nothing waiting for you/)
})

test("clientFor rechecks pairing before registry updates and returns, and actions pass expectedToken", () => {
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.match(access, /pairingStillCurrent/)
  assert.match(access, /if \(pairingStillCurrent\(\)\) \{\s*updateInstance/)
  assert.match(access, /if \(!pairingStillCurrent\(\)\) return null/)
  assert.match(needs, /reportInstanceError\(instanceId,\s*reason,\s*expectedToken/)
})

test("applyInstanceProbe keeps the paired fingerprint when probe metadata differs", async () => {
  const { applyInstanceProbe, identityMatches } = await import("../../../apps/openboard/src/instances/probe-helpers.ts")
  const { addRemoteInstance, createRegistry } = await import("../../../apps/openboard/src/instances/registry.ts")
  const paired = "a".repeat(64)
  const spoofed = "b".repeat(64)
  const reg = addRemoteInstance(createRegistry(""), {
    id: "hz",
    name: "Hetzner",
    tag: "HZ",
    kind: "remote",
    baseUrl: "https://hz.ts.net",
    host: "hz.ts.net",
    https: true,
    scope: "decide",
    allowHttpDecisions: false,
    version: "0.13.0",
    fingerprint: paired,
    misses: 0,
  }, "obd_tok")
  const info = {
    id: "hz",
    name: "Hetzner",
    version: "0.13.1",
    fingerprint: spoofed,
    capabilities: { write: false, decide: true, http_decisions: true, remote_hosts: true, pairing: true, device_tokens: true, notifications: false },
  }
  const before = reg.items.find((row) => row.id === "hz")!.fingerprint
  assert.equal(identityMatches(info, "hz", paired), false)
  const next = applyInstanceProbe(reg, "hz", "remote", info, "0.13.0")
  const item = next.items.find((row) => row.id === "hz")!
  assert.equal(item.fingerprint, before)
  assert.notEqual(item.fingerprint.toLowerCase(), spoofed)
  assert.equal(item.allowHttpDecisions, true)
  assert.equal(item.version, "0.13.1")
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  assert.match(access, /identityMatches\(info,\s*id,\s*normalizeFingerprint\(item\.fingerprint\)\)/)
})

test("bulk approve rechecks decide eligibility and selection key before each submission", async () => {
  const { bulkSelectionKey, buildApprovePayload, isBulkApprovable } = await import("../../../apps/openboard/src/needs/model.ts")
  const item = { ...makeNeed("T-1"), seen: { phase: "held", step: "x", pendingHash: "h1" }, version: 3 }
  assert.equal(isBulkApprovable(item), true)
  const pick = bulkSelectionKey("hz", item)
  assert.notEqual(bulkSelectionKey("hz", { ...item, version: 4 }), pick)
  assert.equal(buildApprovePayload(item).action, "approve")
  const approve = readFileSync(new URL("../../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
    .slice(0).match(/approveSelected[\s\S]*?const ageBit/)?.[0] ?? ""
  assert.match(approve, /for \(const entry of selected\)/)
  assert.match(approve, /decideModeOf\(latest\.instanceId\)/)
  assert.match(approve, /bulkSelectionKey\(latest\.instanceId,\s*latest\.item\)\s*!==\s*pick/)
  assert.match(approve, /buildApprovePayload\(latest\.item\)/)
  assert.doesNotMatch(approve, /buildApprovePayload\(entry\.item\)/)
})

test("capability changes do not abort peer board fetches via a shared effect teardown", async () => {
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.doesNotMatch(needs, /allowHttpDecisions \? 1 : 0/)
  assert.match(needs, /boardKeys\.current/)
  const boardKey = (i: { id: string; baseUrl: string; ended?: string }, token: string) => `${i.id}:${i.baseUrl}:${i.ended ?? ""}:${token}`
  const staleBoardIds = (cacheKeys: ReadonlyMap<string, string>, currentKeys: ReadonlyMap<string, string>) => {
    const ids: string[] = []
    for (const [id, key] of cacheKeys) if (currentKeys.get(id) !== key) ids.push(id)
    return ids
  }
  const local = makeInstance()
  const hz = makeInstance({ id: "hz", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const prev = new Map([["local", boardKey(local, "a")], ["hz", boardKey(hz, "r")]])
  const next = new Map([["local", boardKey(local, "b")], ["hz", boardKey(hz, "r")]])
  assert.deepEqual(staleBoardIds(prev, next), ["local"])
  const dropped = applyBoardInvalidation({
    slices: new Map([
      ["local", { instance: local, writeMode: true, items: [makeNeed("OLD")], queued: [], refused: [], settled: null, suggestions: null, error: null }],
      ["hz", { instance: hz, writeMode: false, items: [makeNeed("R-1")], queued: [], refused: [], settled: null, suggestions: null, error: null }],
    ]),
    ready: new Set(["local", "hz"]),
  }, staleBoardIds(prev, next))
  assert.equal(dropped.slices.has("local"), false)
  assert.equal(dropped.slices.has("hz"), true)
})

test("failed active-board refresh does not clear the restart banner", async () => {
  const { createLatestRequests } = await import("../../../apps/openboard/src/needs/needs-actions.ts")
  const followUp = (slice: { error: string | null } | null | undefined, asRecovery: boolean) => {
    if (!slice) return "idle"
    return slice.error ? (asRecovery ? "refresh_failed" : "idle") : "recovered"
  }
  assert.equal(followUp({ error: "boom" }, true), "refresh_failed")
  assert.equal(followUp({ error: "boom" }, false), "idle")
  assert.equal(followUp({ error: null }, true), "recovered")
  const latest = createLatestRequests()
  let resolveOrdinary!: (v: { error: string | null }) => void
  const ordinary = new Promise<{ error: string | null }>((resolve) => { resolveOrdinary = resolve })
  const recovery = latest.track("hz", async () => {
    await new Promise((r) => setTimeout(r, 15))
    return { error: null as string | null }
  }).then((slice) => {
    const follow = followUp(slice, true)
    if (follow === "refresh_failed") throw Object.assign(new Error(slice?.error ?? "needs_refresh"), { kind: "needs_refresh" })
    return follow
  })
  await new Promise((r) => setTimeout(r, 5))
  const live = latest.track("hz", async () => ordinary).then((slice) => followUp(slice, false))
  resolveOrdinary({ error: "boom" })
  await assert.rejects(recovery, (err: Error & { kind?: string }) => err.kind === "needs_refresh" || /boom|needs_refresh/.test(err.message))
  assert.equal(await live, "idle")
})

test("Raise limit switches to the source board before opening settings", () => {
  const view = readFileSync(new URL("../../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
  const model = readFileSync(new URL("../../../apps/openboard/src/needs/model.ts", import.meta.url), "utf8")
  assert.match(view, /openSourceRoute/)
  assert.match(view, /onNavigate=\{\(route\) => openSourceRoute\(entry\.instanceId, route\)\}/)
  assert.match(model, /runner:daily_limit[\s\S]*\/settings\?focus=daily-limit/)
})

test("cancelled refresh does not report ok after capability probe swallows abort", async () => {
  const remote = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const oks: string[] = []
  const ctl = new AbortController()
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => snap([makeNeed("T-1")]),
      getInbox: async () => emptyInbox,
      getInstance: async ({ signal }: { signal?: AbortSignal }) => {
        await new Promise((resolve) => setTimeout(resolve, 30))
        if (signal?.aborted) throw new ApiError("aborted", false, "aborted")
        return {
          id: "hz",
          name: "Hetzner",
          version: "0.13.0",
          fingerprint: "a".repeat(64),
          capabilities: { write: false, decide: true, http_decisions: true, remote_hosts: true, pairing: true, device_tokens: true, notifications: false },
        }
      },
    } as unknown as ApiClient,
  }
  const pending = fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    signal: ctl.signal,
    tokenFor: () => "live-token",
    onInstanceOk: (id) => oks.push(id),
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  ctl.abort()
  await assert.rejects(() => pending)
  assert.deepEqual(oks, [])
})

test("reportInstanceOk ignores ended pairings and mismatched request tokens", () => {
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  const body = access.slice(access.indexOf("const reportInstanceOk"), access.indexOf("const reportInstanceError"))
  assert.match(body, /ended/)
  assert.match(body, /expectedToken/)
  assert.match(body, /tokens\[id\].*!==|!==.*expectedToken/)
  const merged = readFileSync(new URL("../../../apps/openboard/src/needs/merged.ts", import.meta.url), "utf8")
  assert.match(merged, /onInstanceOk\?\.\(instance\.id,\s*info,\s*requestToken\)/)
})

test("missing client returns an error slice so recovery cannot clear the banner", async () => {
  const remote = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: async () => null,
  })
  assert.equal(slices[0]?.items.length, 0)
  assert.ok(slices[0]?.error)
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  const loadOne = needs.slice(needs.indexOf("const loadOne = "), needs.indexOf("const loadAll = "))
  assert.ok(loadOne.indexOf("slice?.error") < loadOne.indexOf("notifyRecovered"))
})

test("mergeInstanceNeeds orders by sinceUtc when ageSeconds come from different snapshot times", () => {
  const local = makeInstance({ id: "local", name: "Mac mini", tag: "MM", status: "connected" })
  const hz = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net", status: "connected" })
  const merged = mergeInstanceNeeds([
    {
      instance: local,
      writeMode: true,
      items: [{ id: "OLD", title: "Older", gate: true, ageSeconds: 2, sinceUtc: "2024-06-01T12:00:00.000Z" }],
      queued: [],
      refused: [],
      settled: null,
      suggestions: null,
      error: null,
    },
    {
      instance: hz,
      writeMode: false,
      items: [{ id: "NEW", title: "Newer", gate: true, ageSeconds: 10, sinceUtc: "2024-06-01T12:00:08.000Z" }],
      queued: [],
      refused: [],
      settled: null,
      suggestions: null,
      error: null,
    },
  ])
  assert.deepEqual(merged.items.map((entry) => entry.item.id), ["NEW", "OLD"])
})

test("syncNeedsSlice uses registry retry state for cached card read-only reason", () => {
  const registry = makeInstance({ id: "hz", kind: "remote", status: "reconnecting", baseUrl: "https://hz.ts.net", host: "hz.ts.net", misses: 1 })
  const failed: InstanceNeedsSlice = {
    instance: { ...registry, status: "unreachable" },
    writeMode: false,
    items: [makeNeed("K-1")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: "Connection refused",
  }
  const synced = syncNeedsSlice(registry, failed)
  assert.equal(synced.instance.status, "reconnecting")
  assert.equal(synced.error, "Connection refused")
  const merged = mergeInstanceNeeds([synced])
  assert.equal(merged.items[0]?.decideMode, false)
  assert.equal(merged.items[0]?.readOnlyReason, "reconnecting")
})

test("cancelled refresh does not report instance error after parent abort", async () => {
  const remote = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const failures: string[] = []
  const ctl = new AbortController()
  let rejectSnap: ((error: unknown) => void) | null = null
  const clients: Record<string, ApiClient> = {
    hz: {
      getSelfStatus: async () => ({ access: "decide" }),
      getInstance: async () => ({ id: "hz", name: "Hetzner", version: "0.13.0", capabilities: { decide: true } }),
      getSnapshot: async () => new Promise((_, reject) => { rejectSnap = reject }),
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
  }
  const pending = fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    signal: ctl.signal,
    tokenFor: () => "live-token",
    onInstanceError: (id) => failures.push(id),
  })
  await new Promise((resolve) => setTimeout(resolve, 5))
  ctl.abort()
  rejectSnap?.(new ApiError("network", true, "Connection refused"))
  await assert.rejects(() => pending)
  assert.deepEqual(failures, [])
})

test("network failure on background board probes device status for revoked or expired", async () => {
  const remote = makeInstance({ id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const failures: Array<{ id: string; kind?: string }> = []
  const prev: InstanceNeedsSlice = {
    instance: remote,
    writeMode: false,
    items: [makeNeed("K-1")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: null,
  }
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => { throw new ApiError("network", true, "Failed to fetch") },
      getInbox: async () => emptyInbox,
      getInstance: async () => null,
      getSelfStatus: async () => { throw new ApiError("revoked", false, "Device revoked", 401) },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    previousSlices: new Map([["hz", prev]]),
    tokenFor: () => "live-token",
    onInstanceError: (id, error) => failures.push({ id, kind: error instanceof ApiError ? error.kind : undefined }),
  })
  assert.equal(slices[0]?.instance.status, "revoked")
  assert.equal(slices[0]?.instance.ended, "revoked")
  assert.equal(slices[0]?.items.length, 0)
  assert.deepEqual(failures, [{ id: "hz", kind: "revoked" }])
  const merged = mergeInstanceNeeds(slices)
  assert.equal(merged.items.length, 0)
  assert.equal(merged.excluded[0]?.status, "revoked")
  assert.equal(merged.excluded[0]?.actionLabel, "Pair again")
})

test("bulk selection keys bind to decision revision so a revised approval drops the prior pick", async () => {
  const { bulkSelectionKey } = await import("../../../apps/openboard/src/needs/model.ts")
  const first = {
    id: "T-1",
    title: "Approve me",
    gate: true as const,
    version: 1,
    seen: { phase: "held", step: "decide", pendingHash: "hash-a" },
  }
  const revised = { ...first, version: 2, seen: { ...first.seen, pendingHash: "hash-b" } }
  const keyA = bulkSelectionKey("hz", first)
  const keyB = bulkSelectionKey("hz", revised)
  assert.notEqual(keyA, keyB)
  assert.match(keyA, /^hz:T-1:/)
  assert.equal(keyA.includes("hash-a"), true)
  assert.equal(keyB.includes("hash-b"), true)
  const view = readFileSync(new URL("../../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
  assert.match(view, /bulkSelectionKey/)
  assert.match(view, /picked\.includes\(bulkSelectionKey/)
  assert.doesNotMatch(view, /picked\.includes\(entry\.key\)/)
})

test("selected-board banner uses the synchronized slice instance and writeMode", () => {
  const registry = makeInstance({ id: "hz", kind: "remote", status: "connected", scope: "decide", serverCanDecide: false, baseUrl: "https://hz.ts.net", host: "hz.ts.net" })
  const failed: InstanceNeedsSlice = {
    instance: { ...registry, status: "unreachable" },
    writeMode: false,
    items: [makeNeed("K-1")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: "inbox failed",
  }
  const synced = syncNeedsSlice(registry, failed)
  assert.equal(synced.instance.status, "unreachable")
  const merged = mergeInstanceNeeds([synced])
  assert.equal(merged.items[0]?.readOnlyReason, "unreachable")
  const view = readFileSync(new URL("../../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
  assert.match(view, /selectedSlice\?\.instance/)
  assert.match(view, /selectedWriteMode=\{selectedSlice\?\.writeMode/)
  assert.doesNotMatch(view, /selectedInstance=\{!data\.loading \? selectedInstance : null\}/)
})

test("tokenless local expires on boot even when a remote board is active", () => {
  const ctx = readFileSync(new URL("../../../apps/openboard/src/instances/context.tsx", import.meta.url), "utf8")
  const boot = ctx.slice(ctx.indexOf("useLayoutEffect(() => {"), ctx.indexOf("useEffect(() => {"))
  assert.match(boot, /forNative\(loadRegistry\(""\),\s*isNative\)/)
  assert.match(boot, /!isNative && !next\.token/)
  assert.match(boot, /status: "expired"/)
  assert.doesNotMatch(boot, /activeId === "local"/)
})

test("fetchMergedNeeds rejects the slice when authenticated board identity mismatches", async () => {
  const paired = "a".repeat(64)
  const spoofed = "b".repeat(64)
  const remote = makeInstance({
    id: "hz", name: "Hetzner", tag: "HZ", kind: "remote",
    baseUrl: "https://hz.ts.net", host: "hz.ts.net", fingerprint: paired,
  })
  const oks: Array<{ id: string; fp?: string }> = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => snap([makeNeed("T-1")]),
      getInbox: async () => emptyInbox,
      getInstance: async () => ({
        id: "hz", name: "Impostor", version: "0.13.0", fingerprint: spoofed,
        capabilities: { write: false, decide: true, http_decisions: true, remote_hosts: true, pairing: true, device_tokens: true, notifications: false },
      }),
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => "live-token",
    onInstanceOk: (id, info) => oks.push({ id, fp: info?.fingerprint }),
  })
  assert.equal(slices[0]?.items.length, 0)
  assert.match(slices[0]?.error ?? "", /identity/i)
  assert.equal(oks.length, 1)
  assert.equal(oks[0]?.fp, spoofed)
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  const body = access.slice(access.indexOf("const reportInstanceOk"), access.indexOf("const reportInstanceError"))
  assert.match(body, /clearIdentityCache\(id\)/)
  assert.match(body, /withdraw\(id\)/)
  const merged = readFileSync(new URL("../../../apps/openboard/src/needs/merged.ts", import.meta.url), "utf8")
  assert.match(merged, /identityMatches/)
})

test("approve or reject 401 revoked or expired applies terminal status immediately", () => {
  const actions = readFileSync(new URL("../../../apps/openboard/src/needs/needs-actions.ts", import.meta.url), "utf8")
  const run = actions.slice(actions.indexOf("async function runWork"), actions.indexOf("async function withGuard"))
  assert.match(run, /reportInstanceError\(instanceId/)
  assert.match(run, /status === 401/)
  assert.match(run, /revoked/)
  assert.match(run, /expired/)
  const failed = run.slice(run.indexOf("actionErrorMessage"), run.indexOf("await host.refreshAfter"))
  assert.match(failed, /reportInstanceError/)
})
