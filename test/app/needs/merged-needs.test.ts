import assert from "node:assert/strict"
import { test } from "node:test"
import { ApiError, type ApiClient, type Inbox, type NeedItem, type Snapshot } from "@openboard/api"
import type { BoardInstance, InstanceStatus } from "../../../apps/openboard/src/instances/store.ts"
import {
  buildInstanceChips,
  describeReadOnlyReason,
  fetchMergedNeeds,
  filterMergedNeeds,
  mergeInstanceNeeds,
  mergedNeedKey,
  resolveReadOnlyReason,
  type InstanceNeedsSlice,
  type MergedNeedEntry,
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

const makeNeed = (id: string, ageSeconds?: number, over: Partial<NeedItem> = {}): NeedItem => ({
  id,
  title: `Title ${id}`,
  gate: true,
  ...(ageSeconds !== undefined ? { ageSeconds } : {}),
  ...over,
})

test("mergeInstanceNeeds merges connected instances newest-first and tags source instance", () => {
  const local = makeInstance({ id: "local", name: "Mac mini", tag: "MM", kind: "local", status: "connected" })
  const hetzner = makeInstance({ id: "hz", name: "Hetzner box", tag: "HZ", kind: "remote", baseUrl: "https://hz.ts.net", host: "hz.ts.net", status: "connected", scope: "decide" })
  const laptop = makeInstance({ id: "lp", name: "Laptop", tag: "LP", kind: "remote", baseUrl: "http://lp.local:4711", host: "lp.local:4711", https: false, allowHttpDecisions: false, status: "read_only_http" })

  const slices: InstanceNeedsSlice[] = [
    { instance: local, writeMode: true, items: [makeNeed("T-19", 720), makeNeed("T-24", 240)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: hetzner, writeMode: false, items: [makeNeed("K-7", 1860), makeNeed("T-24", 60)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: laptop, writeMode: false, items: [makeNeed("T-31", 3600), makeNeed("T-99")], queued: [], refused: [], settled: null, suggestions: null, error: null },
  ]

  const merged = mergeInstanceNeeds(slices)
  assert.deepEqual(
    merged.items.map((e: MergedNeedEntry) => [e.instanceId, e.item.id, e.item.ageSeconds ?? null]),
    [
      ["hz", "T-24", 60],
      ["local", "T-24", 240],
      ["local", "T-19", 720],
      ["hz", "K-7", 1860],
      ["lp", "T-31", 3600],
      ["lp", "T-99", null],
    ],
  )
  assert.equal(merged.items[0]!.key, mergedNeedKey("hz", "T-24"))
  assert.notEqual(merged.items[0]!.key, merged.items[1]!.key)
  assert.equal(merged.items[0]!.instanceTag, "HZ")
  assert.equal(merged.items[0]!.instanceName, "Hetzner box")
  assert.equal(merged.items[0]!.decideMode, true)
  assert.equal(merged.items[0]!.writeMode, false)
  assert.equal(merged.items[0]!.readOnlyReason, null)
  assert.equal(merged.items[4]!.decideMode, false)
  assert.equal(merged.items[4]!.readOnlyReason, "http_read_only")
  assert.equal(merged.excluded.length, 0)
})

test("mergeInstanceNeeds hides items from revoked and expired instances and emits actionable notices", () => {
  const local = makeInstance({ id: "local", name: "Mac mini", tag: "MM", status: "connected" })
  const revoked = makeInstance({ id: "nuc", name: "Old NUC", tag: "NC", kind: "remote", status: "revoked", ended: "revoked" })
  const expired = makeInstance({ id: "box2", name: "Lab box", tag: "LB", kind: "remote", status: "expired", ended: "expired" })

  const merged = mergeInstanceNeeds([
    { instance: local, writeMode: true, items: [makeNeed("T-1", 120)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: revoked, writeMode: false, items: [makeNeed("N-1", 30)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: expired, writeMode: false, items: [makeNeed("L-1", 40)], queued: [], refused: [], settled: null, suggestions: null, error: null },
  ])

  assert.deepEqual(merged.items.map((e) => e.item.id), ["T-1"])
  assert.equal(merged.excluded.length, 2)
  assert.equal(merged.excluded[0]!.instanceId, "nuc")
  assert.equal(merged.excluded[0]!.status, "revoked")
  assert.match(merged.excluded[0]!.message, /Old NUC.*revoked/i)
  assert.equal(merged.excluded[0]!.actionLabel, "Pair again")
  assert.equal(merged.excluded[1]!.instanceId, "box2")
  assert.equal(merged.excluded[1]!.status, "expired")
  assert.match(merged.excluded[1]!.message, /Lab box.*expired/i)
  assert.equal(merged.excluded[1]!.actionLabel, "Pair again")
})

test("mergeInstanceNeeds excludes the native local expired placeholder from Pair again notices", () => {
  const local = makeInstance({
    id: "local", name: "This board", tag: "TB", kind: "local",
    status: "expired", error: "Pair a board to get started",
  })
  const remote = makeInstance({
    id: "hz", name: "Hetzner", tag: "HZ", kind: "remote", status: "connected",
    baseUrl: "https://hz.ts.net", host: "hz.ts.net",
  })
  const merged = mergeInstanceNeeds([
    { instance: local, writeMode: false, items: [makeNeed("L-1", 10)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: remote, writeMode: false, items: [makeNeed("T-1", 20)], queued: [], refused: [], settled: null, suggestions: null, error: null },
  ])
  assert.deepEqual(merged.items.map((e) => e.item.id), ["T-1"])
  assert.equal(merged.excluded.length, 0)
  assert.equal(merged.excluded.some((row) => row.instanceId === "local"), false)
})

test("stale local slice and remote that cannot decide stay read-only", () => {
  const local = makeInstance({ status: "reconnecting" })
  const remote = makeInstance({ id: "hz", kind: "remote", status: "connected", https: true, serverCanDecide: false })
  const merged = mergeInstanceNeeds([
    { instance: local, writeMode: true, items: [makeNeed("T-1", 60)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: remote, writeMode: false, items: [makeNeed("K-1", 30)], queued: [], refused: [], settled: null, suggestions: null, error: null },
  ])
  assert.deepEqual(merged.items.map((e) => [e.instanceId, e.writeMode, e.decideMode, e.readOnlyReason]), [["hz", false, false, "scope"], ["local", false, false, "reconnecting"]])
})

test("resolveReadOnlyReason and describeReadOnlyReason distinguish http_read_only, scope, reconnecting, unreachable, version_mismatch, and local", () => {
  const cases: Array<[InstanceStatus, boolean, "local" | "remote", string | null, RegExp | null]> = [
    ["connected", true, "local", null, null],
    ["connected", false, "local", "local_read_only", /Read-only/i],
    ["connected", false, "remote", null, null],
    ["read_only_http", false, "remote", "http_read_only", /reached over http/i],
    ["read_only_scope", false, "remote", "scope", /read-only access/i],
    ["reconnecting", false, "remote", "reconnecting", /Reconnecting.*out of date/i],
    ["unreachable", false, "remote", "unreachable", /Unreachable.*out of date/i],
    ["version_mismatch", false, "remote", "version_mismatch", /Version mismatch/i],
    ["connecting", false, "remote", "connecting", /Connecting/i],
  ]

  assert.equal(resolveReadOnlyReason(makeInstance({ id: "x", kind: "remote", status: "connecting", https: false, allowHttpDecisions: false, scope: "read" }), false), "connecting")

  for (const [status, writeMode, kind, expectedReason, expectedCopy] of cases) {
    const inst = makeInstance({ id: kind, kind, status })
    const reason = resolveReadOnlyReason(inst, writeMode)
    assert.equal(reason, expectedReason, `status=${status} write=${writeMode} kind=${kind}`)
    if (expectedReason && expectedCopy) {
      assert.match(describeReadOnlyReason(expectedReason), expectedCopy)
    }
  }
})

test("buildInstanceChips builds All + per-instance chips with counts and filterMergedNeeds filters accurately", () => {
  const local = makeInstance({ id: "local", name: "Mac mini", tag: "MM", status: "connected" })
  const hz = makeInstance({ id: "hz", name: "Hetzner box", tag: "HZ", kind: "remote", status: "reconnecting" })
  const lp = makeInstance({ id: "lp", name: "Laptop", tag: "LP", kind: "remote", status: "read_only_http" })
  const nuc = makeInstance({ id: "nuc", name: "Old NUC", tag: "NC", kind: "remote", status: "revoked", ended: "revoked" })

  const merged = mergeInstanceNeeds([
    { instance: local, writeMode: true, items: [makeNeed("T-1", 60), makeNeed("T-2", 180)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: hz, writeMode: false, items: [makeNeed("K-1", 120)], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: lp, writeMode: false, items: [], queued: [], refused: [], settled: null, suggestions: null, error: null },
    { instance: nuc, writeMode: false, items: [makeNeed("N-1", 10)], queued: [], refused: [], settled: null, suggestions: null, error: null },
  ])

  const chips = buildInstanceChips([local, hz, lp, nuc], merged.items)
  assert.deepEqual(
    chips.map((c) => ({ id: c.id, label: c.label, tag: c.tag, count: c.count })),
    [
      { id: "all", label: "All", tag: "", count: 3 },
      { id: "local", label: "Mac mini", tag: "MM", count: 2 },
      { id: "hz", label: "Hetzner box", tag: "HZ", count: 1 },
      { id: "lp", label: "Laptop", tag: "LP", count: 0 },
    ],
  )

  assert.equal(filterMergedNeeds(merged.items, "all").length, 3)
  assert.deepEqual(filterMergedNeeds(merged.items, "local").map((e) => e.item.id), ["T-1", "T-2"])
  assert.deepEqual(filterMergedNeeds(merged.items, "hz").map((e) => e.item.id), ["K-1"])
  assert.deepEqual(filterMergedNeeds(merged.items, "lp"), [])

  // Single local instance => no redundant chip bar
  const singleMerged = mergeInstanceNeeds([
    { instance: local, writeMode: true, items: [makeNeed("T-1", 60)], queued: [], refused: [], settled: null, suggestions: null, error: null },
  ])
  assert.deepEqual(buildInstanceChips([local], singleMerged.items), [])
  assert.deepEqual(buildInstanceChips([local, nuc], singleMerged.items), [])
})

test("fetchMergedNeeds fans out in parallel and isolates per-instance errors (revoked/expired/http/network)", async () => {
  const local = makeInstance({ id: "local", name: "Mac mini", tag: "MM", status: "connected" })
  const remoteOk = makeInstance({ id: "hz", name: "Hetzner box", tag: "HZ", kind: "remote", status: "connected" })
  const remoteRevoked = makeInstance({ id: "nuc", name: "Old NUC", tag: "NC", kind: "remote", status: "connected" })
  const remoteDown = makeInstance({ id: "lab", name: "Lab", tag: "LB", kind: "remote", status: "connected" })

  const snap = (items: NeedItem[], write: boolean): Snapshot => ({ write, views: { needs: { items } } } as unknown as Snapshot)
  const emptyInbox: Inbox = { items: [] }

  const clients: Record<string, ApiClient> = {
    local: {
      getSnapshot: async () => snap([makeNeed("T-1", 300)], true),
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
    hz: {
      getSnapshot: async () => snap([makeNeed("K-1", 100)], false),
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
    nuc: {
      getSnapshot: async () => { throw new ApiError("revoked", false, "Device revoked", 401) },
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
    lab: {
      getSnapshot: async () => { throw new ApiError("network", true, "Connection refused") },
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
  }

  const failures: Array<{ id: string; error: unknown }> = []
  const slices = await fetchMergedNeeds({
    instances: [local, remoteOk, remoteRevoked, remoteDown],
    clientFor: (id) => clients[id] ?? null,
    onInstanceError: (id, error) => failures.push({ id, error }),
  })

  const merged = mergeInstanceNeeds(slices)
  assert.deepEqual(merged.items.map((e) => [e.instanceId, e.item.id]), [["hz", "K-1"], ["local", "T-1"]])
  assert.equal(merged.excluded.length, 1)
  assert.equal(merged.excluded[0]!.instanceId, "nuc")
  assert.equal(merged.excluded[0]!.status, "revoked")
  assert.equal(failures.length, 2)
  assert.deepEqual(failures.map((f) => f.id).sort(), ["lab", "nuc"])
})

test("remote decide shows only approve and reject; choose and local verbs need write", async () => {
  const { visibleNeedWrites } = await import("../../../apps/openboard/src/needs/model.ts")
  const verbs = ["approve", "reject", "choose", "answer", "requeue", "navigate"].map((verb) => ({ verb, label: verb }) as never)
  assert.deepEqual(visibleNeedWrites(verbs, false, true).map((a: { verb: string }) => a.verb), ["approve", "reject"])
  assert.deepEqual(visibleNeedWrites(verbs, false, false), [])
  assert.deepEqual(visibleNeedWrites(verbs, true, false).map((a: { verb: string }) => a.verb), ["approve", "reject", "choose", "answer", "requeue"])
})

test("board switch keeps the pending card in the route query", async () => {
  const { cardQueryAfterSwitch, takePendingForActive } = await import("../../../apps/openboard/src/components/route-card-query.ts")
  assert.equal(cardQueryAfterSwitch("?card=T-1&x=1", "T-9"), "card=T-9&x=1")
  assert.equal(cardQueryAfterSwitch("?card=T-1&x=1", null), "x=1")
  const intent = { value: "T-9", instanceId: "hz" }
  assert.deepEqual(takePendingForActive(intent, "nuc"), { keep: intent, value: null })
  assert.deepEqual(takePendingForActive(intent, "hz"), { keep: null, value: "T-9" })
})

test("fetchMergedNeeds publishes each board as it settles and bounds a stalled peer", async () => {
  const local = makeInstance({ id: "local", name: "Mac mini", tag: "MM", status: "connected" })
  const stalled = makeInstance({ id: "hz", name: "Hetzner box", tag: "HZ", kind: "remote", status: "connected" })
  const snap = (items: NeedItem[], write: boolean): Snapshot => ({ write, views: { needs: { items } } } as unknown as Snapshot)
  const emptyInbox: Inbox = { items: [] }
  const waitAbort = (signal?: AbortSignal) => new Promise<never>((_, reject) => {
    if (signal?.aborted) {
      reject(new ApiError("aborted", false, "aborted"))
      return
    }
    signal?.addEventListener("abort", () => reject(new ApiError("aborted", false, "aborted")), { once: true })
  })
  const clients: Record<string, ApiClient> = {
    local: {
      getSnapshot: async () => snap([makeNeed("T-1", 30)], true),
      getInbox: async () => emptyInbox,
    } as unknown as ApiClient,
    hz: {
      getSnapshot: async ({ signal }: { signal?: AbortSignal }) => waitAbort(signal),
      getInbox: async ({ signal }: { signal?: AbortSignal }) => waitAbort(signal),
      getInstance: async ({ signal }: { signal?: AbortSignal }) => waitAbort(signal),
    } as unknown as ApiClient,
  }
  const seen: string[] = []
  let localAt = 0
  const started = Date.now()
  const pending = fetchMergedNeeds({
    instances: [local, stalled],
    clientFor: (id) => clients[id] ?? null,
    timeoutMs: 80,
    onSlice: (slice) => {
      seen.push(slice.instance.id)
      if (slice.instance.id === "local") localAt = Date.now()
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.ok(seen.includes("local"), "healthy board must publish before the stalled peer finishes")
  assert.ok(localAt > 0 && localAt - started < 80)
  const slices = await pending
  assert.ok(Date.now() - started < 400)
  assert.deepEqual(seen.filter((id) => id === "local" || id === "hz").sort(), ["hz", "local"])
  const healthy = slices.find((slice) => slice.instance.id === "local")
  const hung = slices.find((slice) => slice.instance.id === "hz")
  assert.deepEqual(healthy?.items.map((item) => item.id), ["T-1"])
  assert.equal(healthy?.error, null)
  assert.ok(hung?.error)
  assert.equal(hung?.instance.status, "unreachable")
})

test("useNeedsData keeps an idle refresh path for included boards beyond active-board live events", async () => {
  const { readFileSync } = await import("node:fs")
  const src = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.match(src, /NEEDS_IDLE_REFRESH_MS/)
  assert.match(src, /setInterval\(/)
  assert.match(src, /subscribeBoardLive/)
  const merged = readFileSync(new URL("../../../apps/openboard/src/needs/merged.ts", import.meta.url), "utf8")
  assert.match(merged, /onSlice/)
  assert.match(merged, /timeoutMs/)
  assert.match(merged, /NEEDS_FETCH_TIMEOUT_MS/)
})
