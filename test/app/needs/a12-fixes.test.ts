import assert from "node:assert/strict"
import { test } from "node:test"
import { ApiError, type ApiClient, type Inbox, type NeedItem, type Snapshot } from "@openboard/api"
import { createActionGuard } from "../../../apps/openboard/src/board/card-model.ts"
import type { BoardInstance } from "../../../apps/openboard/src/instances/store.ts"
import { fetchMergedNeeds, includedBoardsPending, type InstanceNeedsSlice } from "../../../apps/openboard/src/needs/merged.ts"
import { refuseUnverifiedActiveClient } from "../../../apps/openboard/src/instances/identity-cache.ts"
import { isActionAllowed } from "../../../apps/openboard/src/needs/model.ts"
import {
  applyBoardInvalidation,
  createLatestRequests,
  runGuardedNeedsAction,
  runNeedsAction,
  type NeedsActionClient,
  type NeedsActionHost,
  type SliceCache,
} from "../../../apps/openboard/src/needs/needs-actions.ts"

function unverifiedActiveLoadMode(activeId: string, instance: { id: string; kind: "local" | "remote"; status: string }, verified: boolean) {
  if (instance.id !== activeId || instance.kind !== "remote" || verified) return "fetch" as const
  return instance.status.startsWith("connect") ? "wait" as const : "unreadable" as const
}
function activeRefreshFollowUp(slice: { error: string | null } | null | undefined, asRecovery: boolean) {
  if (!slice) return "idle" as const
  return slice.error ? (asRecovery ? "refresh_failed" as const : "idle" as const) : "recovered" as const
}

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
const okInfo = {
  id: "hz",
  name: "Hetzner",
  version: "0.13.0",
  fingerprint: paired,
  capabilities: { write: false, decide: true, http_decisions: true, remote_hosts: true, pairing: true, device_tokens: true, notifications: false },
}

const remoteHz = () => makeInstance({
  id: "hz", name: "Hetzner", tag: "HZ", kind: "remote",
  baseUrl: "https://hz.ts.net", host: "hz.ts.net", fingerprint: paired,
})


function staleBoardIds(cacheKeys: ReadonlyMap<string, string>, currentKeys: ReadonlyMap<string, string>): string[] {
  const ids: string[] = []
  for (const [id, key] of cacheKeys) if (currentKeys.get(id) !== key) ids.push(id)
  return ids
}
const needsBoardKey = (i: { id: string; baseUrl: string; ended?: string }, token: string) =>
  `${i.id}:${i.baseUrl}:${i.ended ?? ""}:${token}`

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function fakeHost(over: Partial<NeedsActionHost> & Pick<NeedsActionHost, "resolveClient" | "canAct">): NeedsActionHost {
  return {
    guard: createActionGuard(),
    setBusyKey: () => {},
    setActionError: () => {},
    tokenOf: () => "tok",
    isStillCurrent: () => true,
    refreshAfter: async () => {},
    refreshShellMeta: () => {},
    reportInstanceError: () => {},
    clickIds: new Map(),
    epochRef: { current: 0 },
    ...over,
  }
}

test("refuseUnverifiedActiveClient blocks only the unverified active remote board", () => {
  assert.equal(refuseUnverifiedActiveClient("hz", "hz", null, "remote"), true)
  assert.equal(refuseUnverifiedActiveClient("hz", "hz", "hz:url:tok#1", "remote"), false)
  assert.equal(refuseUnverifiedActiveClient("hz", "lp", null, "remote"), false)
  assert.equal(refuseUnverifiedActiveClient("local", "local", null, "local"), false)
})

test("fetchMergedNeeds probes self-status then identity before snapshot/inbox", async () => {
  const remote = remoteHz()
  const calls: string[] = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSelfStatus: async () => { calls.push("self"); return { access: "decide" } },
      getInstance: async () => { calls.push("instance"); return okInfo },
      getSnapshot: async () => { calls.push("snapshot"); return snap([makeNeed("T-1")]) },
      getInbox: async () => { calls.push("inbox"); return emptyInbox },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => "live-token",
  })
  assert.deepEqual(slices[0]?.items.map((item) => item.id), ["T-1"])
  assert.ok(calls.indexOf("self") < calls.indexOf("instance"))
  assert.ok(calls.indexOf("instance") < calls.indexOf("snapshot"))
  assert.ok(calls.indexOf("instance") < calls.indexOf("inbox"))
})

test("fetchMergedNeeds never calls snapshot/inbox when self-status endpoint is missing", async () => {
  const remote = remoteHz()
  const calls: string[] = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSelfStatus: async () => { calls.push("self"); throw new ApiError("http", false, "Not found", 404) },
      getInstance: async () => { calls.push("instance"); return okInfo },
      getSnapshot: async () => { calls.push("snapshot"); return snap([makeNeed("T-1")]) },
      getInbox: async () => { calls.push("inbox"); return emptyInbox },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => "live-token",
  })
  assert.equal(slices[0]?.instance.status, "version_mismatch")
  assert.match(slices[0]?.error ?? "", /update/i)
  assert.deepEqual(calls, ["self"])
})

test("fetchMergedNeeds never calls snapshot/inbox when authenticated identity mismatches", async () => {
  const remote = remoteHz()
  const spoofed = "b".repeat(64)
  const calls: string[] = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSelfStatus: async () => { calls.push("self"); return { access: "decide" } },
      getInstance: async () => {
        calls.push("instance")
        return { ...okInfo, fingerprint: spoofed, name: "Impostor" }
      },
      getSnapshot: async () => { calls.push("snapshot"); return snap([makeNeed("T-1")]) },
      getInbox: async () => { calls.push("inbox"); return emptyInbox },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    tokenFor: () => "live-token",
  })
  assert.equal(slices[0]?.items.length, 0)
  assert.match(slices[0]?.error ?? "", /identity/i)
  assert.deepEqual(calls, ["self", "instance"])
})

test("runGuardedNeedsAction acquires the guard before resolve and submits once under concurrency", async () => {
  const guard = createActionGuard()
  const lookup = deferred<{ token: string }>()
  let submits = 0
  let resolves = 0
  const runOnce = () => runGuardedNeedsAction({
    guard,
    key: "hz:T-1",
    resolve: async () => {
      resolves += 1
      return lookup.promise
    },
    isCurrent: () => true,
    execute: async () => {
      submits += 1
      return true
    },
  })
  const first = runOnce()
  const second = runOnce()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(resolves, 1)
  assert.equal(guard.locked(), true)
  lookup.resolve({ token: "tok" })
  assert.equal(await first, true)
  assert.equal(await second, false)
  assert.equal(submits, 1)
  assert.equal(guard.locked(), false)
})

test("runGuardedNeedsAction aborts submit when credential changes during resolve", async () => {
  const guard = createActionGuard()
  const lookup = deferred<{ token: string }>()
  let token = "old"
  let submits = 0
  const pending = runGuardedNeedsAction({
    guard,
    key: "hz:T-1",
    resolve: async () => lookup.promise,
    isCurrent: () => token === "old",
    execute: async () => {
      submits += 1
      return true
    },
  })
  token = "new"
  lookup.resolve({ token: "old" })
  assert.equal(await pending, false)
  assert.equal(submits, 0)
  assert.equal(guard.locked(), false)
})

test("isActionAllowed limits remote boards to approve/reject", () => {
  assert.equal(isActionAllowed("remote", "approve"), true)
  assert.equal(isActionAllowed("remote", "reject"), true)
  assert.equal(isActionAllowed("remote", "answer"), false)
  assert.equal(isActionAllowed("remote", "choose"), false)
  assert.equal(isActionAllowed("remote", "retry"), false)
  assert.equal(isActionAllowed("local", "answer"), true)
})

test("writable remote refuses answer/choose and never calls postAction; approve still submits", async () => {
  const posts: unknown[] = []
  const client = { postAction: async (body: unknown) => { posts.push(body); return { status: 200, outcome: "ok" } } } as NeedsActionClient
  const host = fakeHost({
    canAct: (_id, action) => action === "approve" || action === "reject",
    resolveClient: async () => ({ client, token: "tok" }),
  })
  assert.equal(await runNeedsAction(host, "hz", "answer:T-1", { action: "answer", id: "T-1", ref: 1, text: "hi" }), false)
  assert.equal(await runNeedsAction(host, "hz", "choose:T-1", { action: "choose", id: "T-1", option: "a" }), false)
  assert.equal(posts.length, 0)
  assert.equal(await runNeedsAction(host, "hz", "approve:T-1", { action: "approve", id: "T-1" }), true)
  assert.equal(posts.length, 1)
  assert.equal((posts[0] as { action: string }).action, "approve")
})

test("eligibility lost during client lookup aborts approve submission", async () => {
  const posts: unknown[] = []
  const lookup = deferred<{ client: NeedsActionClient; token: string }>()
  let eligible = true
  const host = fakeHost({
    canAct: () => eligible,
    resolveClient: async () => lookup.promise,
  })
  const pending = runNeedsAction(host, "hz", "approve:T-1", { action: "approve", id: "T-1" })
  eligible = false
  lookup.resolve({
    client: { postAction: async (body: unknown) => { posts.push(body); return { status: 200, outcome: "ok" } } } as NeedsActionClient,
    token: "tok",
  })
  assert.equal(await pending, false)
  assert.equal(posts.length, 0)
})

test("same card on two boards: approve refreshes only the source board client", async () => {
  const calls: string[] = []
  const mkClient = (id: string) => ({
    postAction: async (body: unknown) => { calls.push(`${id}:post:${(body as { action: string }).action}`); return { status: 200, outcome: "ok" } },
  }) as NeedsActionClient
  const refreshed: string[] = []
  const host = fakeHost({
    canAct: () => true,
    resolveClient: async (id) => ({ client: mkClient(id), token: "tok" }),
    refreshAfter: async (id) => { refreshed.push(id) },
  })
  assert.equal(await runNeedsAction(host, "hz", "approve:T-1", { action: "approve", id: "T-1" }), true)
  assert.deepEqual(calls, ["hz:post:approve"])
  assert.deepEqual(refreshed, ["hz"])
})

test("approve clickId falls back when crypto.randomUUID is unavailable", async () => {
  const original = globalThis.crypto
  Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true })
  try {
    const posts: unknown[] = []
    const host = fakeHost({
      canAct: () => true,
      resolveClient: async () => ({
        client: { postAction: async (body: unknown) => { posts.push(body); return { status: 200, outcome: "ok" } } } as NeedsActionClient,
        token: "tok",
      }),
    })
    assert.equal(await runNeedsAction(host, "hz", "approve:T-1", { action: "approve", id: "T-1" }), true)
    const clickId = (posts[0] as { clickId?: string }).clickId ?? ""
    assert.match(clickId, /^[a-z0-9]+-[a-z0-9]+$/i)
  } finally {
    Object.defineProperty(globalThis, "crypto", { value: original, configurable: true })
  }
})

test("applyBoardInvalidation drops only affected boards and keeps peer slices", () => {
  const hz: InstanceNeedsSlice = {
    instance: remoteHz(),
    writeMode: false,
    items: [makeNeed("K-1")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: null,
  }
  const lpInst = makeInstance({ id: "lp", name: "Laptop", tag: "LP", kind: "remote", baseUrl: "https://lp.ts.net", host: "lp.ts.net" })
  const lp: InstanceNeedsSlice = {
    instance: lpInst,
    writeMode: false,
    items: [makeNeed("L-1")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: null,
  }
  const cache: SliceCache = {
    slices: new Map([["hz", hz], ["lp", lp]]),
    ready: new Set(["hz", "lp"]),
  }
  const gen = applyBoardInvalidation(cache, ["hz"])
  assert.equal(gen.slices.has("hz"), false)
  assert.equal(gen.ready.has("hz"), false)
  assert.deepEqual(gen.slices.get("lp")?.items.map((item) => item.id), ["L-1"])
  assert.equal(gen.ready.has("lp"), true)
})

test("staleBoardIds drops only the local slice when its token rotates", () => {
  const local = makeInstance()
  const hz = remoteHz()
  const cacheKeys = new Map([
    ["local", needsBoardKey(local, "old-token")],
    ["hz", needsBoardKey(hz, "remote-tok")],
  ])
  const currentKeys = new Map([
    ["local", needsBoardKey(local, "new-token")],
    ["hz", needsBoardKey(hz, "remote-tok")],
  ])
  assert.deepEqual(staleBoardIds(cacheKeys, currentKeys), ["local"])
  const cache: SliceCache = {
    slices: new Map([
      ["local", { instance: local, writeMode: true, items: [makeNeed("OLD")], queued: [], refused: [], settled: null, suggestions: null, error: null }],
      ["hz", { instance: hz, writeMode: false, items: [makeNeed("R-1")], queued: [], refused: [], settled: null, suggestions: null, error: null }],
    ]),
    ready: new Set(["local", "hz"]),
  }
  const next = applyBoardInvalidation(cache, staleBoardIds(cacheKeys, currentKeys))
  assert.equal(next.slices.has("local"), false)
  assert.deepEqual(next.slices.get("hz")?.items.map((i) => i.id), ["R-1"])
})

test("failed refetch after credential rotation yields error slice with no old rows", async () => {
  const local = makeInstance()
  const old = applyBoardInvalidation({
    slices: new Map([["local", { instance: local, writeMode: true, items: [makeNeed("STALE")], queued: [], refused: [], settled: null, suggestions: null, error: null }]]),
    ready: new Set(["local"]),
  }, ["local"])
  assert.equal(old.slices.has("local"), false)
  const slices = await fetchMergedNeeds({
    instances: [local],
    clientFor: () => ({
      getSnapshot: async () => { throw new ApiError("network", true, "Failed to fetch") },
      getInbox: async () => emptyInbox,
    }) as unknown as ApiClient,
    previousSlices: old.slices,
    tokenFor: () => "new",
  })
  assert.equal(slices[0]?.items.length, 0)
  assert.ok(slices[0]?.error)
  assert.equal(slices[0]?.items.some((item) => item.id === "STALE"), false)
})

test("peer previousSlices survive after active-board invalidation via fetchMergedNeeds", async () => {
  const active = remoteHz()
  const peer = makeInstance({ id: "lp", name: "Laptop", tag: "LP", kind: "remote", baseUrl: "https://lp.ts.net", host: "lp.ts.net", fingerprint: paired })
  const prevPeer: InstanceNeedsSlice = {
    instance: peer,
    writeMode: false,
    items: [makeNeed("L-1"), makeNeed("L-2")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: null,
  }
  const cache = applyBoardInvalidation({
    slices: new Map([["hz", { ...prevPeer, instance: active, items: [makeNeed("K-1")] }], ["lp", prevPeer]]),
    ready: new Set(["hz", "lp"]),
  }, ["hz"])
  assert.equal(cache.slices.has("hz"), false)
  assert.ok(cache.slices.has("lp"))

  const clients: Record<string, ApiClient> = {
    lp: {
      getSelfStatus: async () => { throw new ApiError("network", true, "Failed to fetch") },
      getInstance: async () => okInfo,
      getSnapshot: async () => snap([makeNeed("FRESH")]),
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [peer],
    clientFor: (id) => clients[id] ?? null,
    previousSlices: cache.slices,
    tokenFor: () => "live-token",
  })
  assert.deepEqual(slices[0]?.items.map((item) => item.id), ["L-1", "L-2"])
  assert.ok(slices[0]?.error)
  assert.equal(slices[0]?.items.some((item) => item.id === "FRESH"), false)
})

test("unverified active remote that cannot be read is unreadable; connecting waits", () => {
  assert.equal(unverifiedActiveLoadMode("hz", { id: "hz", kind: "remote", status: "unreachable" }, false), "unreadable")
  assert.equal(unverifiedActiveLoadMode("hz", { id: "hz", kind: "remote", status: "version_mismatch" }, false), "unreadable")
  assert.equal(unverifiedActiveLoadMode("hz", { id: "hz", kind: "remote", status: "connecting" }, false), "wait")
  assert.equal(unverifiedActiveLoadMode("hz", { id: "hz", kind: "remote", status: "connected" }, false), "wait")
  assert.equal(unverifiedActiveLoadMode("hz", { id: "hz", kind: "remote", status: "unreachable" }, true), "fetch")
  const ready = new Set<string>()
  assert.equal(includedBoardsPending(["hz"], ready), true)
  ready.add("hz")
  assert.equal(includedBoardsPending(["hz"], ready), false)
})

test("createLatestRequests waits for the superseding refresh before resolving the first awaiter", async () => {
  const latest = createLatestRequests()
  const firstWork = deferred<string>()
  const secondWork = deferred<string>()
  const order: string[] = []

  const first = latest.track("hz", async () => {
    order.push("first-start")
    const value = await firstWork.promise
    order.push("first-end")
    return value
  })
  const firstDone = first.then((value) => { order.push(`first-resolved:${value}`) })

  await new Promise((resolve) => setTimeout(resolve, 5))
  const second = latest.track("hz", async () => {
    order.push("second-start")
    const value = await secondWork.promise
    order.push("second-end")
    return value
  })

  firstWork.resolve("stale")
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(order.includes("first-resolved:stale"), false)

  secondWork.resolve("fresh")
  assert.equal(await first, "fresh")
  assert.equal(await second, "fresh")
  await firstDone
  assert.ok(order.indexOf("second-end") < order.indexOf("first-resolved:fresh"))
})

test("recovery superseded by ordinary error refresh still reports failure", async () => {
  const latest = createLatestRequests()
  const ordinary = deferred<{ error: string | null }>()
  let recovered = false

  const recovery = latest.track("hz", async () => {
    await new Promise((r) => setTimeout(r, 20))
    return { error: null as string | null }
  }).then((slice) => {
    const follow = activeRefreshFollowUp(slice, true)
    if (follow === "refresh_failed") throw Object.assign(new Error(slice?.error ?? "needs_refresh"), { kind: "needs_refresh" })
    if (follow === "recovered") recovered = true
    return follow
  })

  await new Promise((r) => setTimeout(r, 5))
  const live = latest.track("hz", async () => ordinary.promise).then((slice) => activeRefreshFollowUp(slice, false))

  ordinary.resolve({ error: "boom" })
  await assert.rejects(recovery, (err: Error & { kind?: string }) => err.kind === "needs_refresh" || /boom|needs_refresh/.test(err.message))
  assert.equal(await live, "idle")
  assert.equal(recovered, false)
})

test("createLatestRequests clear does not leave awaiters hanging after teardown", async () => {
  const latest = createLatestRequests()
  const work = deferred<string>()
  const pending = latest.track("hz", () => work.promise)
  latest.clear("hz")
  work.resolve("done")
  assert.equal(await pending, "done")
})
