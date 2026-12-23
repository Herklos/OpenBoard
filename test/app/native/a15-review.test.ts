import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createApiClient, type NotificationsPayload } from "../../../packages/api/src/index.ts"
import {
  addRemoteInstance,
  createRegistry,
  loadRegistry,
  readInstanceToken,
  saveRegistry,
  setRegistryStorage,
  setTokenStorage,
  type InstanceMeta,
} from "../../../apps/openboard/src/instances/registry.ts"
import { collectVerifiedBoards, watchVerifiedBoards } from "../../../apps/openboard/src/notifications/boards.ts"
import {
  createNotificationPoller,
  openNotificationPollers,
  type LocalNotificationEvent,
} from "../../../apps/openboard/src/notifications/poller.ts"
import {
  setInstanceNotificationTier,
  setNotificationStorage,
} from "../../../apps/openboard/src/notifications/policy.ts"
import { createAlertQueue, deliverNativeNotification } from "../../../apps/openboard/src/notifications/present.ts"

const ROOT = join(import.meta.dirname, "../../..")
const FP = "a1b2c3d4e5f60718deadbeef00112233445566778899aabbccddeeff00112233"

const memoryStorage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
  }
}

const makePayload = (over: Partial<NotificationsPayload> = {}): NotificationsPayload => ({
  version: 1,
  board: "demo-board",
  tier: 2,
  cursor: 0,
  has_more: false,
  counts: { needs_you: 0, problems: 0, total: 0 },
  items: [],
  ...over,
})

const remoteMeta = (id: string, name: string): InstanceMeta => ({
  id,
  name,
  tag: "BD",
  kind: "remote",
  baseUrl: `https://${id}.example`,
  host: `${id}.example`,
  https: true,
  scope: "decide",
  allowHttpDecisions: true,
  version: "0.12.6",
  fingerprint: FP,
  misses: 0,
})

const approval = (seq: number, instanceId: string, board: string): LocalNotificationEvent => ({
  instanceId,
  board,
  seq,
  ts: "2026-12-22T12:00:00.000Z",
  tier: seq === 2 ? 2 : 1,
  kind: seq === 2 ? "card_failed" : "approval_needed",
  category: seq === 2 ? "problem" : "needs_you",
  priority: seq === 2 ? "standard" : "urgent",
  title: seq === 2 ? `${board}: Needs attention` : `${board}: Decision needed`,
  body: seq === 2 ? "A board problem needs attention." : "Approval waiting on your board.",
})

test("credentials saved by the registry poll every verified board, not only the selected one", async () => {
  const tokens = memoryStorage()
  const shared = memoryStorage()
  setTokenStorage(tokens)
  setRegistryStorage(shared)
  let reg = addRemoteInstance(createRegistry(""), remoteMeta("alpha", "Alpha"), "obd_alpha")
  reg = addRemoteInstance(reg, remoteMeta("beta", "Beta"), "obd_beta")
  saveRegistry(reg, shared, tokens)
  assert.equal(readInstanceToken("alpha"), "obd_alpha")
  assert.equal(readInstanceToken("beta"), "obd_beta")

  const loaded = loadRegistry("", shared, tokens)
  const checks: string[] = []
  const ready = await collectVerifiedBoards(loaded.items, undefined, async (_baseUrl, id) => {
    checks.push(id)
    return id === "beta"
  })
  assert.deepEqual(checks, ["alpha", "beta"])
  assert.deepEqual(ready.map((row) => row.token), ["obd_beta"])

  const calls: string[] = []
  const stop = openNotificationPollers({
    boards: ready.map((row) => row.board),
    activeId: "alpha",
    tokenFor: (board) => ready.find((row) => row.board.id === board.id)?.token ?? "",
    clientFor: (board) => {
      const token = ready.find((row) => row.board.id === board.id)?.token ?? ""
      return createApiClient({
        baseUrl: board.baseUrl,
        token,
        fetch: async (input, init) => {
          const auth = new Headers(init?.headers).get("authorization") ?? ""
          calls.push(`${board.id} ${auth}`)
          return new Response(JSON.stringify(makePayload({ tier: 0, cursor: 4, items: [] })), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        },
      })
    },
    dispatcher: { relayEnabled: false, dispatch: () => {} },
    intervalMs: 60_000,
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  stop()
  assert.deepEqual(calls, ["beta Bearer obd_beta"])
  const hook = readFileSync(join(ROOT, "apps/openboard/src/notifications/use-notifications.ts"), "utf8")
  assert.match(hook, /watchVerifiedBoards/)
  assert.equal(hook.includes("if (!booted) return"), false)
  assert.equal(hook.includes("board.id === active.id ? client"), false)
})

test("a failed identity check is retried, and polling does not wait for the selected board", async () => {
  const tokens = memoryStorage()
  const shared = memoryStorage()
  setTokenStorage(tokens)
  setRegistryStorage(shared)
  const reg = addRemoteInstance(addRemoteInstance(createRegistry(""), remoteMeta("alpha", "Alpha"), "obd_alpha"), remoteMeta("beta", "Beta"), "obd_beta")
  saveRegistry(reg, shared, tokens)
  const loaded = loadRegistry("", shared, tokens)
  let betaTries = 0
  const seen: string[] = []
  const ac = new AbortController()
  watchVerifiedBoards(loaded.items, ac.signal, (rows) => {
    seen.push(rows.map((row) => row.board.id).sort().join(","))
  }, {
    intervalMs: 20,
    verify: async (_baseUrl, id) => {
      if (id !== "beta") return true
      betaTries += 1
      return betaTries > 1
    },
  })
  for (let i = 0; i < 40 && !seen.includes("alpha,beta"); i++) await new Promise((resolve) => setTimeout(resolve, 15))
  ac.abort()
  assert.ok(betaTries >= 2)
  assert.ok(seen.includes("alpha,beta"))
  const hook = readFileSync(join(ROOT, "apps/openboard/src/notifications/use-notifications.ts"), "utf8")
  assert.match(hook, /watchVerifiedBoards/)
  assert.equal(hook.includes("if (!booted) return"), false)
})

test("a cancelled page keeps only the delivered cursor so the rest can alert later", async () => {
  const kv = memoryStorage()
  setNotificationStorage(kv)
  const items = [
    { seq: 1, ts: "2026-12-22T12:00:00Z", tier: 1 as const, kind: "approval_needed" as const, category: "needs_you" as const },
    { seq: 2, ts: "2026-12-22T12:00:01Z", tier: 1 as const, kind: "question_open" as const, category: "needs_you" as const },
  ]
  const persisted: number[] = []
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async (input) => {
      const since = Number(new URL(String(input)).searchParams.get("since"))
      return new Response(JSON.stringify(makePayload({
        cursor: 2,
        counts: { needs_you: 2, problems: 0, total: 2 },
        items: items.filter((item) => item.seq > since),
      })), { status: 200, headers: { "content-type": "application/json" } })
    },
  })
  const sent: number[] = []
  let signalAborted = false
  const poller = createNotificationPoller({
    instanceId: "inst-cancel",
    client,
    getTier: () => 2,
    dispatcher: {
      relayEnabled: false,
      dispatch: async (event, signal) => {
        sent.push(event.seq)
        if (event.seq === 1) {
          poller.stop()
          signalAborted = Boolean(signal?.aborted)
          await gate
        }
      },
    },
    initialCursor: 0,
    onCursorChange: (cursor) => { persisted.push(cursor) },
  })
  const pending = poller.pollOnce()
  for (let i = 0; i < 40 && sent.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  release()
  await pending
  assert.equal(signalAborted, true)
  assert.deepEqual(sent, [1])
  assert.deepEqual(persisted, [1])
  assert.equal(poller.getCursor(), 1)

  const replay: number[] = []
  const next = createNotificationPoller({
    instanceId: "inst-cancel-next",
    client,
    getTier: () => 2,
    dispatcher: { relayEnabled: false, dispatch: (event) => { replay.push(event.seq) } },
    initialCursor: persisted.at(-1) ?? 0,
  })
  await next.pollOnce()
  assert.deepEqual(replay, [2])
})

test("native presentation waits out haptics, then drops alerts after Off or cleanup", async () => {
  const kv = memoryStorage()
  setNotificationStorage(kv)
  setInstanceNotificationTier("inst-a", 2)
  const event = approval(1, "inst-a", "North Board")
  const shown: string[] = []
  let liveTier = 2
  let releaseOff: () => void = () => {}
  const offGate = new Promise<void>((resolve) => { releaseOff = resolve })
  const offResult = deliverNativeNotification({
    event,
    haptic: async () => {
      liveTier = 0
      setInstanceNotificationTier("inst-a", 0)
      await offGate
    },
    tier: () => liveTier,
    enqueue: (title) => { shown.push(title) },
  })
  releaseOff()
  assert.equal(await offResult, false)
  assert.deepEqual(shown, [])

  setInstanceNotificationTier("inst-a", 2)
  const ac = new AbortController()
  let releaseStop: () => void = () => {}
  const stopGate = new Promise<void>((resolve) => { releaseStop = resolve })
  const stopResult = deliverNativeNotification({
    event,
    signal: ac.signal,
    haptic: async () => {
      ac.abort()
      await stopGate
    },
    tier: () => 2,
    enqueue: (title) => { shown.push(title) },
  })
  releaseStop()
  assert.equal(await stopResult, false)
  assert.deepEqual(shown, [])

  const kept = await deliverNativeNotification({
    event,
    haptic: async () => {},
    tier: () => 2,
    enqueue: (title, body) => { shown.push(`${title} ${body}`) },
  })
  assert.equal(kept, true)
  assert.match(shown[0] ?? "", /North Board/)
  assert.match(shown[0] ?? "", /Approval/)
})

test("cursor advances when an alert is presented, and a queued one is dropped if it is no longer eligible", async () => {
  const kv = memoryStorage()
  setNotificationStorage(kv)
  setInstanceNotificationTier("inst-q", 2)
  const items = [
    { seq: 1, ts: "2026-12-22T12:00:00Z", tier: 1 as const, kind: "approval_needed" as const, category: "needs_you" as const },
    { seq: 2, ts: "2026-12-22T12:00:01Z", tier: 1 as const, kind: "question_open" as const, category: "needs_you" as const },
  ]
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async () => new Response(JSON.stringify(makePayload({
      cursor: 2,
      counts: { needs_you: 2, problems: 0, total: 2 },
      items,
    })), { status: 200, headers: { "content-type": "application/json" } }),
  })
  let tier = 2
  const persisted: number[] = []
  const shown: string[] = []
  let dismiss = () => {}
  const queue = createAlertQueue((title, _body, done) => {
    shown.push(title)
    dismiss = done
  })
  const poller = createNotificationPoller({
    instanceId: "inst-q",
    client,
    getTier: () => tier as 0 | 1 | 2,
    dispatcher: {
      relayEnabled: false,
      dispatch: (event, signal) => deliverNativeNotification({
        event,
        signal,
        haptic: async () => {},
        tier: () => tier as 0 | 1 | 2,
        enqueue: (title, body, accept) => queue.push(title, body, accept),
      }),
    },
    initialCursor: 0,
    onCursorChange: (cursor) => { persisted.push(cursor) },
  })
  const pending = poller.pollOnce()
  for (let i = 0; i < 40 && shown.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(shown, ["demo-board: Decision needed"])
  assert.deepEqual(persisted, [1])
  assert.equal(poller.getCursor(), 1)
  tier = 0
  setInstanceNotificationTier("inst-q", 0)
  poller.stop()
  dismiss()
  await pending
  assert.deepEqual(shown, ["demo-board: Decision needed"])
  assert.deepEqual(persisted, [1])
  assert.equal(poller.getCursor(), 1)
})

test("raising the tier during a poll discards that response cursor so a problem is still fetched", async () => {
  let tier: 1 | 2 = 1
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const requests: string[] = []
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async (input) => {
      const url = new URL(String(input))
      const since = url.searchParams.get("since")
      const reqTier = url.searchParams.get("tier")
      requests.push(`${since}:${reqTier}`)
      if (requests.length === 1) {
        tier = 2
        await gate
        return new Response(JSON.stringify(makePayload({
          tier: 1,
          cursor: 5,
          counts: { needs_you: 1, problems: 0, total: 1 },
          items: [{ seq: 1, ts: "2026-12-22T12:00:00Z", tier: 1, kind: "approval_needed", category: "needs_you" }],
        })), { status: 200, headers: { "content-type": "application/json" } })
      }
      return new Response(JSON.stringify(makePayload({
        tier: 2,
        cursor: 5,
        counts: { needs_you: 1, problems: 1, total: 2 },
        items: [
          { seq: 1, ts: "2026-12-22T12:00:00Z", tier: 1, kind: "approval_needed", category: "needs_you" },
          { seq: 2, ts: "2026-12-22T12:00:01Z", tier: 2, kind: "card_failed", category: "problem" },
        ],
      })), { status: 200, headers: { "content-type": "application/json" } })
    },
  })
  const sent: number[] = []
  const persisted: number[] = []
  const poller = createNotificationPoller({
    instanceId: "inst-tier",
    client,
    getTier: () => tier,
    dispatcher: { relayEnabled: false, dispatch: (event) => { sent.push(event.seq) } },
    initialCursor: 0,
    onCursorChange: (cursor) => { persisted.push(cursor) },
  })
  const pending = poller.pollOnce()
  for (let i = 0; i < 40 && requests.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  release()
  await pending
  assert.deepEqual(requests.map((line) => line.split(":")[1]), ["1", "2"])
  assert.deepEqual(sent, [1, 2])
  assert.equal(poller.getCursor(), 5)
  assert.equal(persisted.includes(5) && persisted[0] !== 5, true)
})

test("raising the tier during a cold-start seed keeps that cursor and does not replay history", async () => {
  let tier: 1 | 2 = 1
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const requests: string[] = []
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async (input) => {
      const url = new URL(String(input))
      const since = url.searchParams.get("since")
      const reqTier = url.searchParams.get("tier")
      requests.push(`${since}:${reqTier}`)
      if (requests.length === 1) {
        tier = 2
        await gate
        return new Response(JSON.stringify(makePayload({
          tier: 0,
          cursor: 40,
          counts: { needs_you: 1, problems: 1, total: 2 },
          items: [
            { seq: 8, ts: "2026-12-22T11:00:00Z", tier: 1, kind: "approval_needed", category: "needs_you" },
            { seq: 9, ts: "2026-12-22T11:00:01Z", tier: 2, kind: "card_failed", category: "problem" },
          ],
        })), { status: 200, headers: { "content-type": "application/json" } })
      }
      const historical = since === "0"
      return new Response(JSON.stringify(makePayload({
        tier: 2,
        cursor: historical ? 40 : 41,
        counts: { needs_you: 1, problems: historical ? 1 : 0, total: historical ? 2 : 1 },
        items: historical
          ? [
            { seq: 8, ts: "2026-12-22T11:00:00Z", tier: 1, kind: "approval_needed", category: "needs_you" },
            { seq: 9, ts: "2026-12-22T11:00:01Z", tier: 2, kind: "card_failed", category: "problem" },
          ]
          : [{ seq: 41, ts: "2026-12-22T12:00:00Z", tier: 1, kind: "approval_needed", category: "needs_you" }],
      })), { status: 200, headers: { "content-type": "application/json" } })
    },
  })
  const sent: number[] = []
  const poller = createNotificationPoller({
    instanceId: "inst-seed-raise",
    client,
    getTier: () => tier,
    dispatcher: { relayEnabled: false, dispatch: (event) => { sent.push(event.seq) } },
    initialCursor: null,
  })
  const pending = poller.pollOnce()
  for (let i = 0; i < 40 && requests.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  release()
  await pending
  assert.deepEqual(requests, ["0:0", "40:2"])
  assert.deepEqual(sent, [41])
  assert.equal(poller.getCursor(), 41)
})

test("lowering the tier during a poll halts before a higher-tier item is scanned past", async () => {
  let tier: 1 | 2 = 2
  const requests: string[] = []
  const items = [
    { seq: 1, ts: "2026-12-22T12:00:00Z", tier: 1 as const, kind: "approval_needed" as const, category: "needs_you" as const },
    { seq: 2, ts: "2026-12-22T12:00:01Z", tier: 2 as const, kind: "card_failed" as const, category: "problem" as const },
    { seq: 3, ts: "2026-12-22T12:00:02Z", tier: 1 as const, kind: "question_open" as const, category: "needs_you" as const },
  ]
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async (input) => {
      const url = new URL(String(input))
      requests.push(`${url.searchParams.get("since")}:${url.searchParams.get("tier")}`)
      return new Response(JSON.stringify(makePayload({
        tier: 2,
        cursor: 3,
        counts: { needs_you: 2, problems: 1, total: 3 },
        items,
      })), { status: 200, headers: { "content-type": "application/json" } })
    },
  })
  const sent: number[] = []
  const poller = createNotificationPoller({
    instanceId: "inst-tier-drop",
    client,
    getTier: () => tier,
    dispatcher: {
      relayEnabled: false,
      dispatch: (event) => {
        sent.push(event.seq)
        if (event.seq === 1) tier = 1
      },
    },
    initialCursor: 0,
  })
  await poller.pollOnce()
  assert.deepEqual(sent, [1])
  assert.equal(poller.getCursor(), 1)
  tier = 2
  await poller.pollOnce()
  assert.deepEqual(requests[1], "1:2")
  assert.deepEqual(sent, [1, 2, 3])
  assert.equal(poller.getCursor(), 3)
})

test("native alerts queue across boards until the current one is dismissed", () => {
  const shown: string[] = []
  let dismiss = () => {}
  const queue = createAlertQueue((title, body, done) => {
    shown.push(`${title} ${body}`)
    dismiss = done
  })
  const first = approval(1, "inst-a", "North Board")
  const second = approval(2, "inst-b", "South Board")
  queue.push(first.title, first.body)
  queue.push(second.title, second.body)
  assert.equal(shown.length, 1)
  assert.match(shown[0] ?? "", /North Board/)
  assert.match(shown[0] ?? "", /Approval/)
  dismiss()
  assert.equal(shown.length, 2)
  assert.match(shown[1] ?? "", /South Board/)
  assert.match(shown[1] ?? "", /attention/)
  const nativeDispatch = readFileSync(join(ROOT, "apps/openboard/src/notifications/dispatch.native.ts"), "utf8")
  assert.match(nativeDispatch, /deliverNativeNotification/)
  assert.match(nativeDispatch, /createAlertQueue/)
})
