import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { ApiError, type ApiClient, type Inbox, type NeedItem, type Snapshot } from "@openboard/api"
import {
  clearIdentityCache,
  invalidateActiveConnection,
  readIdentityCache,
  writeIdentityCache,
} from "../../../apps/openboard/src/instances/identity-cache.ts"
import type { BoardInstance } from "../../../apps/openboard/src/instances/store.ts"
import { fetchMergedNeeds, mergeInstanceNeeds } from "../../../apps/openboard/src/needs/merged.ts"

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
const paired = "a".repeat(64)

test("fetchMergedNeeds does not publish cards when authenticated identity returns revoked", async () => {
  const remote = makeInstance({
    id: "hz", name: "Hetzner", tag: "HZ", kind: "remote",
    baseUrl: "https://hz.ts.net", host: "hz.ts.net", fingerprint: paired,
  })
  const oks: string[] = []
  const failures: Array<{ id: string; kind?: string }> = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => snap([makeNeed("T-1")]),
      getInbox: async () => emptyInbox,
      getInstance: async () => { throw new ApiError("revoked", false, "Device revoked", 401) },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => "live-token",
    onInstanceOk: (id) => oks.push(id),
    onInstanceError: (id, error) => failures.push({ id, kind: error instanceof ApiError ? error.kind : undefined }),
  })
  assert.deepEqual(oks, [])
  assert.deepEqual(failures, [{ id: "hz", kind: "revoked" }])
  assert.equal(slices[0]?.items.length, 0)
  assert.equal(slices[0]?.instance.status, "revoked")
  assert.equal(slices[0]?.instance.ended, "revoked")
})

test("fetchMergedNeeds does not publish cards when authenticated identity returns expired", async () => {
  const remote = makeInstance({
    id: "hz", name: "Hetzner", tag: "HZ", kind: "remote",
    baseUrl: "https://hz.ts.net", host: "hz.ts.net", fingerprint: paired,
  })
  const oks: string[] = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => snap([makeNeed("T-9")]),
      getInbox: async () => emptyInbox,
      getInstance: async () => { throw new ApiError("expired", false, "Device expired", 401) },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => "live-token",
    onInstanceOk: (id) => oks.push(id),
  })
  assert.deepEqual(oks, [])
  assert.equal(slices[0]?.items.length, 0)
  assert.equal(slices[0]?.instance.status, "expired")
  assert.equal(slices[0]?.instance.ended, "expired")
})

test("identity mismatch clears Needs cache and invalidates the active connection", () => {
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  const ctx = readFileSync(new URL("../../../apps/openboard/src/instances/context.tsx", import.meta.url), "utf8")
  const body = access.slice(access.indexOf("const reportInstanceOk"), access.indexOf("const reportInstanceError"))
  assert.match(body, /clearIdentityCache\(id\)/)
  assert.match(body, /withdraw\(id\)/)
  assert.match(access, /invalidateConnection\?:/)
  assert.match(ctx, /const invalidateConnection = useCallback/)
  assert.match(ctx, /useInstanceAccess\(\{[^}]*invalidateConnection/)
  const invalidator = ctx.slice(ctx.indexOf("const invalidateConnection"), ctx.indexOf("const access = useInstanceAccess"))
  assert.match(invalidator, /invalidateActiveConnection/)
  assert.match(invalidator, /setVerifiedConnKey\(null\)/)
  assert.match(invalidator, /setGeneration/)
})

test("action terminal 401 applies against source credential before epoch stale drop", async () => {
  const { createActionGuard } = await import("../../../apps/openboard/src/board/card-model.ts")
  const { runNeedsAction } = await import("../../../apps/openboard/src/needs/needs-actions.ts")
  const reports: Array<{ id: string; token?: string; kind?: string }> = []
  const epochRef = { current: 0 }
  const host = {
    guard: createActionGuard(),
    setBusyKey: () => {},
    setActionError: () => {},
    resolveClient: async () => ({
      client: {
        postAction: async () => {
          epochRef.current = 1
          return { status: 401, outcome: "expired", code: "expired", sentence: "Device expired" }
        },
      },
      token: "tok-a",
    }),
    tokenOf: () => "tok-a",
    canAct: () => true,
    isStillCurrent: () => true,
    refreshAfter: async () => {},
    refreshShellMeta: () => {},
    reportInstanceError: (id: string, reason: unknown, token?: string) => {
      reports.push({ id, token, kind: reason instanceof ApiError ? reason.kind : undefined })
    },
    clickIds: new Map(),
    epochRef,
  }
  assert.equal(await runNeedsAction(host, "hz", "approve:T-1", { action: "approve", id: "T-1" }), false)
  assert.deepEqual(reports, [{ id: "hz", token: "tok-a", kind: "expired" }])
})

test("invalidateActiveConnection bumps generation once per verified connection", () => {
  assert.deepEqual(invalidateActiveConnection("hz", "lp", "hz:url:tok"), { clear: false, bump: false })
  assert.deepEqual(invalidateActiveConnection("hz", "hz", "hz:url:tok"), { clear: true, bump: true })
  assert.deepEqual(invalidateActiveConnection("hz", "hz", null), { clear: true, bump: false })
})

test("identity cache clears on invalidation and rejects stale keys", () => {
  clearIdentityCache()
  writeIdentityCache("hz", "url|fp|tok", 1_000, 60_000)
  assert.equal(readIdentityCache("hz", "url|fp|tok", 1_500), true)
  assert.equal(readIdentityCache("hz", "url|fp|other", 1_500), false)
  writeIdentityCache("hz", "url|fp|tok", 1_000, 60_000)
  assert.equal(readIdentityCache("hz", "url|fp|tok", 70_000), false)
  writeIdentityCache("hz", "url|fp|tok", 1_000, 60_000)
  clearIdentityCache("hz")
  assert.equal(readIdentityCache("hz", "url|fp|tok", 1_500), false)
  writeIdentityCache("hz", "url|fp|tok", 1_000, 60_000)
  writeIdentityCache("lp", "url|fp|tok", 1_000, 60_000)
  clearIdentityCache()
  assert.equal(readIdentityCache("hz", "url|fp|tok", 1_500), false)
  assert.equal(readIdentityCache("lp", "url|fp|tok", 1_500), false)
})

test("fetchMergedNeeds treats missing getSelfStatus as version mismatch without enabling decide", async () => {
  const remote = makeInstance({
    id: "hz", name: "Hetzner", tag: "HZ", kind: "remote",
    baseUrl: "https://hz.ts.net", host: "hz.ts.net", fingerprint: paired,
  })
  const oks: string[] = []
  const failures: string[] = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => snap([makeNeed("T-1")]),
      getInbox: async () => emptyInbox,
      getInstance: async () => ({ id: "hz", name: "Hetzner", fingerprint: paired, version: "0.13.0", capabilities: { decide: true, http_decisions: true } }),
      getSelfStatus: async () => { throw new ApiError("http", false, "Not found", 404) },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => "live-token",
    onInstanceOk: (id) => oks.push(id),
    onInstanceError: (id) => failures.push(id),
  })
  assert.deepEqual(oks, [])
  assert.deepEqual(failures, [])
  assert.equal(slices[0]?.instance.status, "version_mismatch")
  assert.equal(slices[0]?.items.length, 0)
  assert.match(slices[0]?.error ?? "", /update/i)
  const merged = mergeInstanceNeeds(slices.map((slice) => ({
    ...slice,
    items: [makeNeed("ghost")],
  })))
  assert.equal(merged.items[0]?.decideMode, false)
  assert.equal(merged.items[0]?.readOnlyReason, "version_mismatch")
})
