import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createApiClient, type NotificationsPayload } from "../../../packages/api/src/index.ts"
import {
  PUSH_RELAY_ENABLED,
  buildLocalNotification,
  getInstanceNotificationTier,
  sanitizeNotificationItem,
  setInstanceNotificationTier,
  setNotificationStorage,
  visibleNotificationText,
  type NotificationTier,
} from "../../../apps/openboard/src/notifications/policy.ts"
import {
  createNotificationPoller,
  openNotificationPollers,
  type LocalNotificationDispatcher,
  type LocalNotificationEvent,
} from "../../../apps/openboard/src/notifications/poller.ts"

const ROOT = join(import.meta.dirname, "../../..")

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
  cursor: 10,
  has_more: false,
  counts: { needs_you: 0, problems: 0, total: 0 },
  items: [],
  ...over,
})

test("push relay stays strictly disabled and per-instance tier preferences persist", () => {
  assert.equal(PUSH_RELAY_ENABLED, false)
  const kv = memoryStorage()
  setNotificationStorage(kv)

  assert.equal(getInstanceNotificationTier("inst-a"), 1)
  setInstanceNotificationTier("inst-a", 2)
  setInstanceNotificationTier("inst-b", 0)

  assert.equal(getInstanceNotificationTier("inst-a"), 2)
  assert.equal(getInstanceNotificationTier("inst-b"), 0)
  assert.equal(getInstanceNotificationTier("inst-unknown"), 1)
})

test("sanitizer strips card text and secrets and maps tier 0 / 1 / 2 alerts safely", () => {
  const rawWithSecrets = {
    seq: 42,
    ts: "2026-12-22T12:00:00.000Z",
    tier: 1 as const,
    kind: "approval_needed" as const,
    category: "needs_you" as const,
    title: "CANARY_SECRET_TITLE",
    body: "CANARY_SECRET_BODY",
    token: "obd_secret_token",
    question: "CANARY_SECRET_QUESTION",
  }
  const clean = sanitizeNotificationItem(rawWithSecrets)
  assert.ok(clean)
  assert.deepEqual(Object.keys(clean).sort(), ["category", "kind", "seq", "tier", "ts"])
  assert.equal(JSON.stringify(clean).includes("CANARY_SECRET"), false)
  assert.equal(JSON.stringify(clean).includes("obd_secret_token"), false)

  const t1 = buildLocalNotification("inst-a", "demo-board", clean, 1)
  assert.ok(t1)
  assert.equal(t1.tier, 1)
  assert.equal(t1.priority, "urgent")
  assert.equal(JSON.stringify(t1).includes("CANARY_SECRET"), false)

  const problemClean = sanitizeNotificationItem({
    seq: 43,
    ts: "2026-12-22T12:01:00.000Z",
    tier: 2,
    kind: "runner_suspended",
    category: "problem",
  })
  assert.ok(problemClean)
  const t2 = buildLocalNotification("inst-a", "demo-board", problemClean, 2)
  assert.ok(t2)
  assert.equal(t2.tier, 2)
  assert.equal(t2.priority, "standard")

  assert.equal(buildLocalNotification("inst-a", "demo-board", clean, 0), null)
  assert.equal(buildLocalNotification("inst-a", "demo-board", problemClean, 1), null)
})

test("poller queries GET /api/notifications?since=, advances cursor monotonically, and avoids duplicates", async () => {
  const calls: string[] = []
  const responses: NotificationsPayload[] = [
    makePayload({
      cursor: 10,
      counts: { needs_you: 1, problems: 0, total: 1 },
      items: [{ seq: 10, ts: "2026-12-22T12:00:00Z", tier: 1, kind: "approval_needed", category: "needs_you" }],
    }),
    makePayload({
      cursor: 10,
      counts: { needs_you: 1, problems: 0, total: 1 },
      items: [{ seq: 10, ts: "2026-12-22T12:00:00Z", tier: 1, kind: "approval_needed", category: "needs_you" }],
    }),
    makePayload({
      cursor: 12,
      counts: { needs_you: 0, problems: 1, total: 1 },
      items: [{ seq: 12, ts: "2026-12-22T12:01:00Z", tier: 2, kind: "card_failed", category: "problem" }],
    }),
  ]
  let idx = 0
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async (input) => {
      calls.push(String(input))
      const body = responses[Math.min(idx++, responses.length - 1)]!
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    },
  })

  const sent: LocalNotificationEvent[] = []
  const badges: number[] = []
  const dispatcher: LocalNotificationDispatcher = {
    relayEnabled: false,
    dispatch: (event) => { sent.push(event) },
    setBadgeCount: (count) => { badges.push(count) },
  }

  let tier: NotificationTier = 2
  const poller = createNotificationPoller({
    instanceId: "inst-1",
    client,
    getTier: () => tier,
    dispatcher,
    initialCursor: 0,
  })

  await poller.pollOnce()
  await poller.pollOnce()
  await poller.pollOnce()

  assert.equal(calls.length, 3)
  assert.match(calls[0]!, /\/api\/notifications\?since=0&tier=2/)
  assert.match(calls[1]!, /\/api\/notifications\?since=10&tier=2/)
  assert.match(calls[2]!, /\/api\/notifications\?since=10&tier=2/)

  assert.equal(poller.getCursor(), 12)
  assert.deepEqual(sent.map((e) => e.seq), [10, 12])
  assert.equal(badges.at(-1), 1)

  tier = 0
  await poller.pollOnce()
  assert.equal(sent.length, 2)
  assert.equal(badges.at(-1), 0)
})

test("poller aborts in-flight fetch on stop() and cursor persists monotonically per instance", async () => {
  const kv = memoryStorage()
  setNotificationStorage(kv)
  const { getInstanceNotificationCursor, setInstanceNotificationCursor } = await import("../../../apps/openboard/src/notifications/policy.ts")

  assert.equal(getInstanceNotificationCursor("inst-persist"), null)
  setInstanceNotificationCursor("inst-persist", 25)
  assert.equal(getInstanceNotificationCursor("inst-persist"), 25)
  setInstanceNotificationCursor("inst-persist", 10)
  assert.equal(getInstanceNotificationCursor("inst-persist"), 25)

  let aborted = false
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true
          reject(new DOMException("Aborted", "AbortError"))
        })
      }),
  })
  const poller = createNotificationPoller({
    instanceId: "inst-persist",
    client,
    getTier: () => 2,
    dispatcher: { relayEnabled: false, dispatch: () => {} },
    initialCursor: getInstanceNotificationCursor("inst-persist"),
  })

  const pending = poller.pollOnce()
  poller.stop()
  await pending
  assert.equal(aborted, true)
})

test("cold start seeds cursor via tier 0 without replaying history, tier 0 advances cursor, and has_more paginates", async () => {
  const calls: string[] = []
  const responses: NotificationsPayload[] = [
    makePayload({ tier: 0, cursor: 50, items: [] }),
    makePayload({
      tier: 2,
      cursor: 51,
      has_more: true,
      counts: { needs_you: 1, problems: 0, total: 1 },
      items: [{ seq: 51, ts: "2026-12-22T12:05:00Z", tier: 1, kind: "approval_needed", category: "needs_you" }],
    }),
    makePayload({
      tier: 2,
      cursor: 52,
      has_more: false,
      counts: { needs_you: 0, problems: 1, total: 1 },
      items: [{ seq: 52, ts: "2026-12-22T12:06:00Z", tier: 2, kind: "card_blocked", category: "problem" }],
    }),
    makePayload({ tier: 0, cursor: 70, items: [] }),
  ]
  let idx = 0
  const client = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async (input) => {
      calls.push(String(input))
      const body = responses[Math.min(idx++, responses.length - 1)]!
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    },
  })

  const sent: LocalNotificationEvent[] = []
  const persisted: number[] = []
  let tier: NotificationTier = 2
  const poller = createNotificationPoller({
    instanceId: "inst-cold",
    client,
    getTier: () => tier,
    dispatcher: { relayEnabled: false, dispatch: (ev) => { sent.push(ev) } },
    initialCursor: null,
    onCursorChange: (c) => { persisted.push(c) },
  })

  // Cold start seeds cursor via tier=0 and dispatches 0 historical events
  await poller.pollOnce()
  assert.match(calls[0]!, /tier=0/)
  assert.equal(poller.getCursor(), 50)
  assert.equal(sent.length, 0)

  // Next poll drains has_more across both pages (51 and 52)
  await poller.pollOnce()
  assert.equal(poller.getCursor(), 52)
  assert.deepEqual(sent.map((e) => e.seq), [51, 52])

  // Tier 0 still advances cursor to 70 without dispatching
  tier = 0
  await poller.pollOnce()
  assert.equal(poller.getCursor(), 70)
  assert.equal(sent.length, 2)
  assert.deepEqual(persisted, [50, 51, 52, 70])
})

test("tier 1 and tier 2 alerts name the board and what happened, and native dispatch shows that alert", () => {
  const approval = sanitizeNotificationItem({
    seq: 8,
    ts: "2026-12-22T12:00:00.000Z",
    tier: 1,
    kind: "approval_needed",
    category: "needs_you",
  })
  const problem = sanitizeNotificationItem({
    seq: 9,
    ts: "2026-12-22T12:01:00.000Z",
    tier: 2,
    kind: "card_failed",
    category: "problem",
  })
  assert.ok(approval)
  assert.ok(problem)
  const urgent = buildLocalNotification("inst-a", "North Board", approval, 1)
  const standard = buildLocalNotification("inst-b", "South Board", problem, 2)
  assert.ok(urgent)
  assert.ok(standard)
  const shownUrgent = visibleNotificationText(urgent)
  const shownStandard = visibleNotificationText(standard)
  assert.match(shownUrgent.title, /North Board/)
  assert.match(shownUrgent.body, /Approval/)
  assert.match(shownStandard.title, /South Board/)
  assert.match(shownStandard.body, /attention/)

  const nativeDispatch = readFileSync(join(ROOT, "apps/openboard/src/notifications/dispatch.native.ts"), "utf8")
  const present = readFileSync(join(ROOT, "apps/openboard/src/notifications/present.ts"), "utf8")
  assert.match(nativeDispatch, /deliverNativeNotification/)
  assert.match(present, /visibleNotificationText/)
  assert.match(nativeDispatch, /createAlertQueue/)
  const hook = readFileSync(join(ROOT, "apps/openboard/src/notifications/use-notifications.ts"), "utf8")
  assert.match(hook, /openNotificationPollers/)
  assert.equal(hook.includes("instanceId: active.id"), false)
})

test("every readable paired board is polled, including events that arrive before that board is selected", async () => {
  const calls: string[] = []
  const sent: string[] = []
  const clientFor = (id: string) => createApiClient({
    baseUrl: `https://${id}.example`,
    token: "obd_test",
    fetch: async (input) => {
      calls.push(`${id} ${String(input)}`)
      const body = id === "beta"
        ? makePayload({
          board: "Beta",
          cursor: 11,
          counts: { needs_you: 1, problems: 0, total: 1 },
          items: [{ seq: 11, ts: "2026-12-22T12:02:00Z", tier: 1, kind: "approval_needed", category: "needs_you" }],
        })
        : makePayload({ tier: 0, cursor: 4, items: [] })
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    },
  })
  const stop = openNotificationPollers({
    boards: [
      { id: "alpha", name: "Alpha", status: "connected", baseUrl: "https://alpha.example" },
      { id: "beta", name: "Beta", status: "connected", baseUrl: "https://beta.example" },
      { id: "gone", name: "Gone", status: "revoked", baseUrl: "https://gone.example" },
    ],
    activeId: "alpha",
    tokenFor: (board) => board.id === "gone" ? "" : "obd_test",
    cursorFor: (board) => board.id === "beta" ? 10 : null,
    clientFor: (board) => clientFor(board.id),
    dispatcher: {
      relayEnabled: false,
      dispatch: (event) => { sent.push(`${event.instanceId}:${event.board}:${event.body}`) },
    },
    intervalMs: 60_000,
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  stop()
  assert.equal(calls.some((line) => line.startsWith("alpha ")), true)
  assert.equal(calls.some((line) => line.startsWith("beta ")), true)
  assert.equal(calls.some((line) => line.startsWith("gone ")), false)
  assert.equal(sent.some((line) => line.startsWith("beta:Beta:") && /Approval/.test(line)), true)
})

test("an in-flight batch does not deliver after Off or after stop", async () => {
  const items = [
    { seq: 1, ts: "2026-12-22T12:00:00Z", tier: 1 as const, kind: "approval_needed" as const, category: "needs_you" as const },
    { seq: 2, ts: "2026-12-22T12:00:01Z", tier: 1 as const, kind: "question_open" as const, category: "needs_you" as const },
  ]
  const fetchPayload = async () => new Response(JSON.stringify(makePayload({
    cursor: 2,
    counts: { needs_you: 2, problems: 0, total: 2 },
    items,
  })), { status: 200, headers: { "content-type": "application/json" } })

  let tier: NotificationTier = 2
  let releaseOff: () => void = () => {}
  const offGate = new Promise<void>((resolve) => { releaseOff = resolve })
  const offClient = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async () => {
      tier = 0
      await offGate
      return fetchPayload()
    },
  })
  const offSent: number[] = []
  const offPoller = createNotificationPoller({
    instanceId: "inst-off",
    client: offClient,
    getTier: () => tier,
    dispatcher: { relayEnabled: false, dispatch: (event) => { offSent.push(event.seq) } },
    initialCursor: 0,
  })
  const offPending = offPoller.pollOnce()
  releaseOff()
  await offPending
  assert.deepEqual(offSent, [])

  tier = 2
  let releaseStop: () => void = () => {}
  const stopGate = new Promise<void>((resolve) => { releaseStop = resolve })
  const stopClient = createApiClient({
    baseUrl: "https://mac.tail.ts.net",
    token: "obd_test",
    fetch: async () => fetchPayload(),
  })
  const stopSent: number[] = []
  const stopPoller = createNotificationPoller({
    instanceId: "inst-stop",
    client: stopClient,
    getTier: () => tier,
    dispatcher: {
      relayEnabled: false,
      dispatch: async (event) => {
        stopSent.push(event.seq)
        if (event.seq === 1) {
          stopPoller.stop()
          await stopGate
        }
      },
    },
    initialCursor: 0,
  })
  const stopPending = stopPoller.pollOnce()
  for (let i = 0; i < 40 && stopSent.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  releaseStop()
  await stopPending
  assert.deepEqual(stopSent, [1])
})
