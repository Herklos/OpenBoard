import assert from "node:assert/strict"
import { test } from "node:test"
import { tmpProject } from "../helpers.ts"
import { ApiError, createApiClient } from "../../packages/api/src/index.ts"

const { startWeb } = await import("../../src/web/server.ts")

type Call = { url: string; method: string; headers: Headers; body: string | undefined; signal: AbortSignal | undefined }

function abortError() {
  const error = new Error("The operation was aborted")
  error.name = "AbortError"
  return error
}

function response(status: number, body: string, stream?: ReadableStream<Uint8Array> | null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    body: stream === undefined ? null : stream,
    text: async () => body,
    json: async () => JSON.parse(body),
  }
}

function install(handler: (call: Call) => Response | ReturnType<typeof response> | Promise<Response | ReturnType<typeof response>>) {
  const calls: Call[] = []
  const fetchImpl: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === "string" ? init.body : undefined
    const call = { url: String(input), method: init?.method ?? "GET", headers, body, signal: init?.signal ?? undefined }
    calls.push(call)
    return Promise.resolve(handler(call) as Response)
  }
  return { calls, fetchImpl }
}

function client(fetchImpl: typeof fetch, extra: { token?: string | (() => string | null); timeoutMs?: number; baseUrl?: string } = {}) {
  return createApiClient({ baseUrl: extra.baseUrl ?? "http://127.0.0.1:9/", token: extra.token ?? "secret", fetch: fetchImpl, timeoutMs: extra.timeoutMs })
}

async function catchApi(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (error) {
    assert.ok(error instanceof ApiError)
    return error
  }
  assert.fail("expected ApiError")
}

test("normalizes the base URL and sends a Bearer token", async () => {
  const seen: string[] = []
  const { calls, fetchImpl } = install((call) => {
    seen.push(call.headers.get("authorization") ?? "")
    return response(200, "{}")
  })
  const fixed = client(fetchImpl, { baseUrl: "http://127.0.0.1:9///", token: "abc" })
  await fixed.getHealth()
  let token = "one"
  const dynamic = client(fetchImpl, { baseUrl: "http://127.0.0.1:9", token: () => token })
  await dynamic.getHealth()
  token = "two"
  await dynamic.getSnapshot()
  const open = client(fetchImpl, { token: () => null })
  await open.getInbox()
  assert.deepEqual(calls.map((call) => call.url), [
    "http://127.0.0.1:9/api/health",
    "http://127.0.0.1:9/api/health",
    "http://127.0.0.1:9/api/snapshot",
    "http://127.0.0.1:9/api/inbox",
  ])
  assert.deepEqual(seen, ["Bearer abc", "Bearer one", "Bearer two", ""])
})

test("maps HTTP, JSON, network, timeout, and abort failures onto ApiError", async () => {
  const cases: { status: number; body: unknown; kind: string; retryable: boolean }[] = [
    { status: 401, body: {}, kind: "unauthorized", retryable: false },
    { status: 401, body: { code: "revoked" }, kind: "revoked", retryable: false },
    { status: 401, body: { error: "revoked" }, kind: "revoked", retryable: false },
    { status: 401, body: { code: "expired" }, kind: "expired", retryable: false },
    { status: 401, body: { error: "expired" }, kind: "expired", retryable: false },
    { status: 403, body: { error: "nope" }, kind: "forbidden", retryable: false },
    { status: 403, body: { code: "http_decisions_disabled" }, kind: "http_decisions_disabled", retryable: false },
    { status: 403, body: { error: "http_decisions_disabled" }, kind: "http_decisions_disabled", retryable: false },
    { status: 403, body: { error: "http_read_only" }, kind: "http_read_only", retryable: false },
    { status: 403, body: { error: "scope" }, kind: "scope", retryable: false },
    { status: 404, body: { error: "not_found" }, kind: "not_found", retryable: false },
    { status: 409, body: { error: "stale" }, kind: "conflict", retryable: false },
    { status: 429, body: { error: "busy" }, kind: "rate_limited", retryable: true },
    { status: 500, body: { error: "boom" }, kind: "server", retryable: true },
    { status: 503, body: { error: "down" }, kind: "server", retryable: true },
  ]
  for (const item of cases) {
    const { fetchImpl } = install(() => response(item.status, JSON.stringify(item.body)))
    const error = await catchApi(() => client(fetchImpl).getHealth())
    assert.equal(error.kind, item.kind)
    assert.equal(error.retryable, item.retryable)
    assert.equal(error.status, item.status)
  }
  const badJson = install(() => response(200, "not-json"))
  const invalid = await catchApi(() => client(badJson.fetchImpl).getHealth())
  assert.equal(invalid.kind, "invalid_json")
  const network = install(() => { throw new TypeError("offline") })
  const dropped = await catchApi(() => client(network.fetchImpl).getHealth())
  assert.equal(dropped.kind, "network")
  assert.equal(dropped.retryable, true)
  const hanging = install((call) => new Promise((_resolve, reject) => {
    call.signal?.addEventListener("abort", () => reject(abortError()))
  }))
  const timed = await catchApi(() => client(hanging.fetchImpl, { timeoutMs: 30 }).getHealth())
  assert.equal(timed.kind, "timeout")
  assert.equal(timed.retryable, true)
  const external = new AbortController()
  const raced = catchApi(() => client(hanging.fetchImpl, { timeoutMs: 5_000 }).getHealth({ signal: external.signal }))
  external.abort()
  const aborted = await raced
  assert.equal(aborted.kind, "aborted")
  assert.equal(aborted.retryable, false)
})

test("abort and timeout during response body read throw ApiError", async () => {
  const hangingBody = (onRead?: () => void) => install((call) => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: null,
    text: () => new Promise<string>((_resolve, reject) => {
      const fail = () => reject(abortError())
      if (call.signal?.aborted) fail()
      else call.signal?.addEventListener("abort", fail, { once: true })
      onRead?.()
    }),
  }))
  const timed = await catchApi(() => client(hangingBody().fetchImpl, { timeoutMs: 30 }).getHealth())
  assert.equal(timed.kind, "timeout")
  assert.equal(timed.retryable, true)
  const external = new AbortController()
  let release: () => void = () => {}
  const reading = new Promise<void>((resolve) => { release = resolve })
  const raced = catchApi(() => client(hangingBody(release).fetchImpl, { timeoutMs: 5_000 }).getHealth({ signal: external.signal }))
  await reading
  external.abort()
  const aborted = await raced
  assert.equal(aborted.kind, "aborted")
  assert.equal(aborted.retryable, false)
  assert.equal(aborted.name, "ApiError")
})

test("reads each board endpoint", async () => {
  const { calls, fetchImpl } = install(() => response(200, "{\"ok\":true}"))
  const api = client(fetchImpl)
  const reads: [string, () => Promise<unknown>][] = [
    ["/api/health", () => api.getHealth()],
    ["/api/snapshot", () => api.getSnapshot()],
    ["/api/inbox", () => api.getInbox()],
    ["/api/pulse", () => api.getPulse()],
    ["/api/agents", () => api.getAgents()],
    ["/api/record/T%201", () => api.getRecord("T 1")],
    ["/api/cards/T-1/events", () => api.getCardEvents("T-1")],
    ["/api/cards/T-1/events?after=4&limit=10", () => api.getCardEvents("T-1", { after: 4, limit: 10 })],
    ["/api/activity?range=24h&filter=all", () => api.getActivity()],
    ["/api/settings", () => api.getSettings()],
    ["/api/rules", () => api.getRules()],
    ["/api/context", () => api.getContext()],
    ["/api/views", () => api.getViews()],
    ["/api/setup", () => api.getSetup()],
  ]
  for (const [path, run] of reads) {
    const body = await run()
    assert.deepEqual(body, { ok: true })
    assert.equal(calls.at(-1)?.url, `http://127.0.0.1:9${path}`)
    assert.equal(calls.at(-1)?.method, "GET")
  }
})

test("postAction throws typed 403s and keeps conflict results", async () => {
  const scripted = [
    response(403, JSON.stringify({ error: "http_read_only" })),
    response(403, JSON.stringify({ error: "scope" })),
    response(409, JSON.stringify({ error: "stale_approval", sentence: "This card changed.", next: "reload", requestId: "r9" })),
  ]
  const { fetchImpl } = install(() => scripted.shift()!)
  const api = client(fetchImpl)
  const readOnly = await catchApi(() => api.postAction({ action: "approve", id: "T-1" }))
  assert.equal(readOnly.kind, "http_read_only")
  assert.ok(readOnly instanceof ApiError)
  const scope = await catchApi(() => api.postAction({ action: "file", kind: "task" }))
  assert.equal(scope.kind, "scope")
  assert.deepEqual(await api.postAction({ action: "approve", id: "T-1" }), {
    status: 409, outcome: "This card changed.", code: "stale_approval", sentence: "This card changed.", next: "reload", requestId: "r9",
  })
})

test("writes actions, inbox commands, and settings", async () => {
  const scripted = [
    response(202, JSON.stringify({ queued: "a.json", requestId: "r1", warning: "bare task" })),
    response(409, JSON.stringify({ error: "stale_approval", sentence: "This card changed.", next: "reload", requestId: "r9" })),
    response(200, JSON.stringify({ cancelled: true })),
    response(200, JSON.stringify({ retried: true, name: "b.json" })),
    response(200, JSON.stringify({ dismissed: true })),
    response(200, JSON.stringify({ files: [] })),
    response(409, JSON.stringify({ error: "settings_stale" })),
    response(200, JSON.stringify({ paused: true })),
  ]
  const { calls, fetchImpl } = install(() => scripted.shift()!)
  const api = client(fetchImpl)
  assert.deepEqual(await api.postAction({ action: "file", kind: "task" }), {
    status: 202, outcome: "queued", queued: "a.json", requestId: "r1", warning: "bare task",
  })
  assert.deepEqual(await api.postAction({ action: "approve", id: "T-1" }), {
    status: 409, outcome: "This card changed.", code: "stale_approval", sentence: "This card changed.", next: "reload", requestId: "r9",
  })
  assert.deepEqual(await api.cancelQueued("req 1"), { cancelled: true })
  assert.deepEqual(await api.retryRejected("bad/id"), { retried: true, name: "b.json" })
  assert.deepEqual(await api.dismissRejected("bad id"), { dismissed: true })
  assert.deepEqual(await api.putSettings({ changes: [] }), { files: [] })
  const stale = await catchApi(() => api.putSettings({ changes: [{ key: "runner.enabled" }] }))
  assert.equal(stale.kind, "conflict")
  assert.equal(stale.retryable, false)
  assert.deepEqual(await api.postSettingsPause({ paused: true }), { paused: true })
  assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), [
    "POST http://127.0.0.1:9/api/action",
    "POST http://127.0.0.1:9/api/action",
    "DELETE http://127.0.0.1:9/api/inbox/req%201",
    "POST http://127.0.0.1:9/api/inbox/rejected/bad%2Fid/retry",
    "DELETE http://127.0.0.1:9/api/inbox/rejected/bad%20id",
    "PUT http://127.0.0.1:9/api/settings",
    "PUT http://127.0.0.1:9/api/settings",
    "POST http://127.0.0.1:9/api/settings/pause",
  ])
  assert.equal(calls[0]?.headers.get("content-type"), "application/json")
  assert.deepEqual(JSON.parse(calls[0]?.body ?? ""), { action: "file", kind: "task" })
  assert.deepEqual(JSON.parse(calls[5]?.body ?? ""), { changes: [] })
  assert.deepEqual(JSON.parse(calls[7]?.body ?? ""), { paused: true })
})

test("live client reads health, snapshot, inbox, pulse, and agents", async (t) => {
  const project = tmpProject()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  t.after(() => web.close())
  const api = createApiClient({ baseUrl: `http://127.0.0.1:${web.port}`, token: web.token })
  const health = await api.getHealth()
  assert.equal(typeof health.tag, "string")
  assert.ok(Array.isArray(health.checks))
  const snapshot = await api.getSnapshot()
  assert.equal(snapshot.version, 1)
  assert.equal(typeof snapshot.views, "object")
  const inbox = await api.getInbox()
  assert.ok(Array.isArray(inbox.items))
  const pulse = await api.getPulse()
  assert.ok(Array.isArray(pulse.domains))
  const agents = await api.getAgents()
  assert.ok(Array.isArray(agents.agents))
  const denied = createApiClient({ baseUrl: `http://127.0.0.1:${web.port}`, token: "nope" })
  const error = await catchApi(() => denied.getHealth())
  assert.equal(error.kind, "unauthorized")
  assert.equal(error.retryable, false)
})
