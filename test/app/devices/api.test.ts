import assert from "node:assert/strict"
import { test } from "node:test"
import { ApiError, createApiClient } from "../../../packages/api/src/index.ts"

function mockFetch(routes: Record<string, { status: number; body: unknown }>) {
  const calls: { method: string; url: string; body: string | undefined; auth: string | null }[] = []
  const fn = async (input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET"
    const headers = new Headers(init?.headers)
    calls.push({ method, url: input, body: typeof init?.body === "string" ? init.body : undefined, auth: headers.get("authorization") })
    const key = `${method} ${input.replace(/^http:\/\/127\.0\.0\.1:4711/, "")}`
    const hit = routes[key] ?? { status: 404, body: { error: "not_found" } }
    return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { "content-type": "application/json" } })
  }
  return { fn, calls }
}

test("packages/api exposes instance, pairing, and device management endpoints", async () => {
  const device = {
    id: "dev-1",
    name: "Phone",
    platform: "ios",
    access: "decide" as const,
    created_at: "2026-12-20T10:00:00.000Z",
    last_seen_at: "2026-12-22T09:00:00.000Z",
    status: "active" as const,
    revoked_at: null,
    expired_at: null,
  }
  const { fn, calls } = mockFetch({
    "GET /api/instance": {
      status: 200,
      body: {
        id: "inst-1",
        name: "OpenBoard",
        version: "0.13.0",
        fingerprint: "a".repeat(64),
        capabilities: { write: true, decide: true, http_decisions: false, remote_hosts: false, pairing: true, device_tokens: true, notifications: true },
      },
    },
    "GET /api/devices": { status: 200, body: { devices: [device] } },
    "POST /api/pair/start": {
      status: 200,
      body: {
        session_id: "sess-1",
        code: "7KQM-4F2X",
        link: "openboard://pair?h=127.0.0.1%3A4711&c=7KQM-4F2X&fp=" + "a".repeat(64),
        fingerprint: "a".repeat(64),
        access: "read",
        expires_at: "2026-12-22T10:02:00.000Z",
      },
    },
    "POST /api/pair/cancel": { status: 200, body: { cancelled: true } },
    "POST /api/devices/dev-1/revoke": { status: 200, body: { revoked: true, device: { ...device, status: "revoked", revoked_at: "2026-12-22T10:00:00.000Z" } } },
    "POST /api/devices/self/revoke": { status: 200, body: { revoked: true, id: "dev-1" } },
  })

  const client = createApiClient({ baseUrl: "http://127.0.0.1:4711", token: "tok-123", fetch: fn })

  const inst = await client.getInstance()
  assert.equal(inst.id, "inst-1")
  assert.equal(inst.capabilities.pairing, true)

  const list = await client.getDevices()
  assert.equal(list.devices.length, 1)
  assert.equal(list.devices[0]?.id, "dev-1")

  const started = await client.postPairStart({ access: "read", address: "127.0.0.1:4711" })
  assert.equal(started.code, "7KQM-4F2X")
  assert.equal(started.session_id, "sess-1")

  const cancelled = await client.postPairCancel({ session_id: "sess-1" })
  assert.equal(cancelled.cancelled, true)

  const revoked = await client.postRevokeDevice("dev-1")
  assert.equal(revoked.revoked, true)
  assert.ok(revoked.device.revoked_at)

  const selfRevoked = await client.postRevokeSelf()
  assert.equal(selfRevoked.revoked, true)
  assert.equal(selfRevoked.id, "dev-1")

  assert.equal(calls.length, 6)
  assert.ok(calls.every((c) => c.auth === "Bearer tok-123"))
  assert.equal(calls[2]?.body, JSON.stringify({ access: "read", address: "127.0.0.1:4711" }))
})

test("device endpoints map revoked and forbidden errors through ApiError", async () => {
  const { fn } = mockFetch({
    "GET /api/devices": { status: 403, body: { error: "forbidden" } },
    "POST /api/devices/self/revoke": { status: 401, body: { error: "revoked" } },
  })
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4711", token: "obd_x", fetch: fn })
  await assert.rejects(() => client.getDevices(), (e: unknown) => e instanceof ApiError && e.kind === "forbidden")
  await assert.rejects(() => client.postRevokeSelf(), (e: unknown) => e instanceof ApiError && e.kind === "revoked")
})
