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
import { collectVerifiedBoards } from "../../../apps/openboard/src/notifications/boards.ts"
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
  assert.match(hook, /collectVerifiedBoards/)
  assert.equal(hook.includes("board.id === active.id ? client"), false)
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
