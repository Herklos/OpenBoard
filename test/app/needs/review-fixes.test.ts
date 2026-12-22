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

test("shells keep route children mounted when the active board is revoked or expired", () => {
  const web = readFileSync(new URL("../../../apps/openboard/src/components/shell/AppShell.tsx", import.meta.url), "utf8")
  const native = readFileSync(new URL("../../../apps/openboard/src/components/shell/AppShell.native.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(web, /status === "revoked" \|\| status === "expired" \? null/)
  assert.doesNotMatch(native, /status === "revoked" \|\| status === "expired" \? null/)
  assert.match(web, /\{children\}/)
  assert.match(native, /\{children\}/)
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
      getSnapshot: async ({ signal }: { signal?: AbortSignal }) => {
        remoteCalls += 1
        try {
          return await waitAbort(signal)
        } catch (error) {
          remoteAborted += 1
          throw error
        }
      },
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
      getSnapshot: async () => {
        token = "new-token"
        throw new ApiError("revoked", false, "Device revoked", 401)
      },
      getInbox: async () => emptyInbox,
      getInstance: async () => null,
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
      getSnapshot: async () => { throw new ApiError("revoked", false, "Device revoked", 401) },
      getInbox: async () => emptyInbox,
      getInstance: async () => null,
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
