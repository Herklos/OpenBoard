import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { ApiError, type ApiClient, type Inbox, type NeedItem, type Snapshot } from "@openboard/api"
import type { BoardInstance } from "../../../apps/openboard/src/instances/store.ts"
import { fetchMergedNeeds } from "../../../apps/openboard/src/needs/merged.ts"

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
  assert.match(body, /identityRef\.current\.delete\(id\)/)
  assert.match(body, /invalidateConnection\?\.\(id\)/)
  assert.match(access, /invalidateConnection\?:/)
  assert.match(ctx, /const invalidateConnection = useCallback/)
  assert.match(ctx, /useInstanceAccess\(\{[^}]*invalidateConnection/)
  const invalidator = ctx.slice(ctx.indexOf("const invalidateConnection"), ctx.indexOf("const access = useInstanceAccess"))
  assert.match(invalidator, /setVerifiedConnKey\(null\)/)
  assert.match(invalidator, /setGeneration/)
  assert.match(invalidator, /activeId !== id/)
})

test("action terminal 401 applies against source credential before epoch stale drop", () => {
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  const run = needs.slice(needs.indexOf("const run = "), needs.indexOf("const decideModeOf"))
  const afterWork = run.slice(run.indexOf("await work()"))
  const reportAt = afterWork.search(/reportInstanceError\(instanceId,\s*new ApiError/)
  const staleReturn = afterWork.indexOf("if (epochRef.current !== epoch) return false")
  assert.ok(reportAt >= 0)
  assert.ok(staleReturn >= 0)
  assert.ok(reportAt < staleReturn)
  assert.match(afterWork.slice(reportAt, reportAt + 120), /expectedToken/)
})
