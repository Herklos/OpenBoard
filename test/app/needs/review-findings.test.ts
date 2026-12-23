import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { ApiError, type ApiClient, type Inbox, type NeedItem, type Snapshot } from "@openboard/api"
import type { BoardInstance } from "../../../apps/openboard/src/instances/store.ts"
import { fetchMergedNeeds, mergeInstanceNeeds, type InstanceNeedsSlice } from "../../../apps/openboard/src/needs/merged.ts"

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

test("clientFor identity mismatch invalidates the active connection after pairing check", () => {
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  const clientFor = access.slice(access.indexOf("const clientFor"), access.indexOf("const reportInstanceOk"))
  const mismatch = clientFor.slice(clientFor.indexOf("verifyRemoteIdentity"), clientFor.indexOf("isMissingEndpointError"))
  assert.match(mismatch, /pairingStillCurrent\(\)/)
  assert.match(mismatch, /updateInstance\(id,\s*\{\s*status:\s*"unreachable"/)
  assert.match(mismatch, /withdraw\(id\)/)
  assert.match(clientFor, /withdraw/)
})

test("transient getInstance 503 preserves last verified cards as stale read-only", async () => {
  const remote = makeInstance({
    id: "hz", name: "Hetzner", tag: "HZ", kind: "remote",
    baseUrl: "https://hz.ts.net", host: "hz.ts.net", fingerprint: paired,
  })
  const prev: InstanceNeedsSlice = {
    instance: remote,
    writeMode: false,
    items: [makeNeed("K-1"), makeNeed("K-2")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: null,
  }
  const oks: string[] = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => snap([makeNeed("FRESH-9")]),
      getInbox: async () => emptyInbox,
      getInstance: async () => { throw new ApiError("server", true, "unavailable", 503) },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    previousSlices: new Map([["hz", prev]]),
    tokenFor: () => "live-token",
    onInstanceOk: (id) => oks.push(id),
  })
  assert.deepEqual(oks, [])
  assert.deepEqual(slices[0]?.items.map((item) => item.id), ["K-1", "K-2"])
  assert.equal(slices[0]?.instance.status, "unreachable")
  assert.ok(slices[0]?.error)
  const merged = mergeInstanceNeeds(slices)
  assert.equal(merged.items[0]?.decideMode, false)
  assert.equal(merged.items[0]?.readOnlyReason, "unreachable")
  assert.equal(merged.items.some((entry) => entry.item.id === "FRESH-9"), false)
})

test("soft-fail getInstance null keeps previous cards stale read-only", async () => {
  const remote = makeInstance({
    id: "hz", name: "Hetzner", tag: "HZ", kind: "remote",
    baseUrl: "https://hz.ts.net", host: "hz.ts.net", fingerprint: paired,
  })
  const prev: InstanceNeedsSlice = {
    instance: remote,
    writeMode: false,
    items: [makeNeed("K-1"), makeNeed("K-2")],
    queued: [],
    refused: [],
    settled: null,
    suggestions: null,
    error: null,
  }
  const oks: string[] = []
  const clients: Record<string, ApiClient> = {
    hz: {
      getSnapshot: async () => snap([makeNeed("FRESH-9")]),
      getInbox: async () => emptyInbox,
      getInstance: async () => { throw new ApiError("http", false, "not found", 404) },
    } as unknown as ApiClient,
  }
  const slices = await fetchMergedNeeds({
    instances: [remote],
    clientFor: (id) => clients[id] ?? null,
    previousSlices: new Map([["hz", prev]]),
    tokenFor: () => "live-token",
    onInstanceOk: (id) => oks.push(id),
  })
  assert.deepEqual(oks, [])
  assert.deepEqual(slices[0]?.items.map((item) => item.id), ["K-1", "K-2"])
  assert.equal(slices[0]?.instance.status, "unreachable")
  assert.match(slices[0]?.error ?? "", /not connected/i)
  const merged = mergeInstanceNeeds(slices)
  assert.equal(merged.items[0]?.decideMode, false)
  assert.equal(merged.items[0]?.readOnlyReason, "unreachable")
  assert.equal(merged.items.some((entry) => entry.item.id === "FRESH-9"), false)
})

test("typed answers stay local-write only for remote decide boards", async () => {
  const { isActionAllowed, visibleNeedWrites } = await import("../../../apps/openboard/src/needs/model.ts")
  assert.equal(isActionAllowed("remote", "answer"), false)
  assert.equal(isActionAllowed("local", "answer"), true)
  const verbs = [
    { verb: "approve" as const, label: "Approve" },
    { verb: "reject" as const, label: "Reject" },
    { verb: "choose" as const, label: "Choose" },
  ]
  assert.deepEqual(visibleNeedWrites(verbs, false, true).map((a) => a.verb), ["approve", "reject"])
  assert.ok(visibleNeedWrites(verbs, true, true).some((a) => a.verb === "choose"))
})

test("openSourceRoute waits for the requested instance to become active before navigating", () => {
  const view = readFileSync(new URL("../../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
  const open = view.slice(view.indexOf("const openSourceRoute"), view.indexOf("const approveSelected"))
  assert.match(open, /pendingRouteRef\.current = \{ value: route, instanceId \}/)
  assert.match(open, /switchInstance\(instanceId\)/)
  assert.ok(open.indexOf("pendingRouteRef.current = { value: route, instanceId }") < open.indexOf("switchInstance(instanceId)"))
  assert.doesNotMatch(open, /switchInstance\([\s\S]*router\.push/)
  const effect = view.slice(view.indexOf("pendingRouteRef"), view.indexOf("const { cardId"))
  assert.match(effect, /takePendingForActive\(pendingRouteRef\.current,\s*activeInstance\.id\)/)
  assert.match(effect, /pendingRouteRef\.current = null/)
  assert.match(effect, /router\.push\(taken\.value/)
  assert.match(view, /openCardAfterSwitch\([^)]+,\s*(entry\.instanceId|instanceId)\)/)
})

test("pending intents stay bound to the requested instance across failed switches", async () => {
  const { takePendingForActive } = await import("../../../apps/openboard/src/components/route-card-query.ts")
  const pending = { value: "T-9", instanceId: "hz" }
  assert.deepEqual(takePendingForActive(pending, "local"), { keep: pending, value: null })
  assert.deepEqual(takePendingForActive(pending, "hz"), { keep: null, value: "T-9" })
  assert.deepEqual(takePendingForActive(null, "hz"), { keep: null, value: null })
  const route = readFileSync(new URL("../../../apps/openboard/src/components/use-route-card.ts", import.meta.url), "utf8")
  assert.match(route, /takePendingForActive\(pendingRef\.current,\s*active\.id\)/)
  assert.match(route, /openCardAfterSwitch = \(id: string, instanceId: string\)/)
  assert.match(route, /pendingRef\.current = \{ value: id, instanceId \}/)
})

test("active unverified remotes cannot enable Needs writes until A11 verification passes", () => {
  const access = readFileSync(new URL("../../../apps/openboard/src/instances/use-instance-access.ts", import.meta.url), "utf8")
  const ok = access.slice(access.indexOf("const reportInstanceOk"), access.indexOf("const reportInstanceError"))
  assert.match(ok, /id === cur\.activeId && verifiedConnKeyRef\.current == null\) return/)
  assert.match(access, /refuseUnverifiedActiveClient/)
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.match(needs, /activeVerified/)
  assert.match(needs, /activeWritesReady/)
  assert.match(needs, /isStillCurrent/)
  assert.match(needs, /inst\?\.kind === "remote"\) void loadOneRef\.current\(inst\)/)
  const ctx = readFileSync(new URL("../../../apps/openboard/src/instances/context.tsx", import.meta.url), "utf8")
  assert.match(ctx, /activeVerified:\s*remoteVerified/)
})

test("initial Needs loading stays true until every included board has published", async () => {
  const { includedBoardsPending } = await import("../../../apps/openboard/src/needs/merged.ts")
  assert.equal(includedBoardsPending(["local", "hz"], new Set(["local"])), true)
  assert.equal(includedBoardsPending(["local", "hz"], new Set(["local", "hz"])), false)
  assert.equal(includedBoardsPending(["hz"], new Set()), true)
  assert.equal(includedBoardsPending([], new Set()), false)
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  assert.match(needs, /readyRef/)
  assert.match(needs, /includedBoardsPending/)
  assert.match(needs, /readyRef\.current\.add\(slice\.instance\.id\)/)
})

test("settled and rejected sections keep source labels in the merged view", () => {
  const view = readFileSync(new URL("../../../apps/openboard/src/needs/NeedsView.tsx", import.meta.url), "utf8")
  assert.match(view, /sourceLabel=\{data\.multiInstance \? entry\.instanceTag/)
  assert.match(view, /sourceLabel=\{data\.multiInstance \? rows\[0\]!\.instanceTag/)
  const settled = readFileSync(new URL("../../../apps/openboard/src/needs/SettledSection.tsx", import.meta.url), "utf8")
  assert.match(settled, /sourceLabel \? `\$\{sourceLabel\} · Handled without you`/)
  const rejected = readFileSync(new URL("../../../apps/openboard/src/needs/RejectedSection.tsx", import.meta.url), "utf8")
  assert.match(rejected, /sourceLabel \? `\$\{sourceLabel\} · Rejected inbox files`/)
})

test("recovery loadAll clears the banner when the active board succeeds", async () => {
  const { createLatestRequests } = await import("../../../apps/openboard/src/needs/needs-actions.ts")
  const follow = (slice: { error: string | null } | undefined, asRecovery: boolean) => {
    if (slice === undefined) return "idle"
    if (slice.error) return asRecovery ? "refresh_failed" : "idle"
    return "recovered"
  }
  const latest = createLatestRequests()
  let recovered = false
  const recovery = latest.track("hz", async () => ({ error: null as string | null })).then((slice) => {
    const next = follow(slice, true)
    if (next === "recovered") recovered = true
    if (next === "refresh_failed") throw Object.assign(new Error(slice?.error ?? "needs_refresh"), { kind: "needs_refresh" })
    return next
  })
  assert.equal(await recovery, "recovered")
  assert.equal(recovered, true)
  const needs = readFileSync(new URL("../../../apps/openboard/src/needs/use-needs-data.ts", import.meta.url), "utf8")
  const loadOne = needs.slice(needs.indexOf("const loadOne = "), needs.indexOf("const loadAll = "))
  const loadAll = needs.slice(needs.indexOf("const loadAll = "), needs.indexOf("loadOneRef.current = loadOne"))
  assert.match(loadOne, /id === activeIdRef\.current\) notifyRecovered/)
  assert.match(loadAll, /asRecovery/)
  assert.match(loadAll, /activeLoad/)
  assert.doesNotMatch(loadAll, /notifyRecovered/)
})
