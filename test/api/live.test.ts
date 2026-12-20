import assert from "node:assert/strict"
import { test } from "node:test"
import { ApiError, subscribeLive, subscribePoll, subscribeStream } from "../../packages/api/src/index.ts"
import { tmpProject } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")

function sse(chunks: string[]) {
  const encoder = new TextEncoder()
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "text/event-stream" }),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
        controller.close()
      },
    }),
    text: async () => chunks.join(""),
  }
}

function httpError(status: number, body: unknown) {
  const text = JSON.stringify(body)
  return {
    ok: false,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    body: null,
    text: async () => text,
    json: async () => body,
  }
}

test("subscribeStream advances after and reconnects with backoff", async () => {
  const urls: string[] = []
  const times: number[] = []
  const events: unknown[] = []
  const states: string[] = []
  const ac = new AbortController()
  let n = 0
  const done = subscribeStream({
    baseUrl: "http://board.test/",
    token: () => "tok",
    after: 1,
    retryMs: 40,
    maxRetryMs: 120,
    signal: ac.signal,
    onEvent: (event) => events.push(event),
    onState: (state) => states.push(state),
    fetch: (input, init) => {
      urls.push(String(input))
      times.push(Date.now())
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer tok")
      n += 1
      if (n === 1) return Promise.resolve(sse(["event: hello\ndata: {\"seq\":5}\n\n"]) as Response)
      assert.ok(states.includes("retry"))
      ac.abort()
      return Promise.resolve(sse(["event: changed\ndata: {\"seq\":9,\"ids\":[\"T-1\"],\"views\":[\"home\"],\"journal\":\"live\",\"chat\":false}\n\n"]) as Response)
    },
  })
  await done
  assert.deepEqual(urls, ["http://board.test/api/stream?after=1", "http://board.test/api/stream?after=5"])
  assert.ok(times[1]! - times[0]! >= 30)
  assert.deepEqual(events, [{ type: "hello", seq: 5 }])
  assert.equal(states.at(-1), "closed")
  assert.ok(states.includes("open"))
})

test("subscribeStream reconnects after a network error", async () => {
  const kinds: string[] = []
  const ac = new AbortController()
  let n = 0
  const done = subscribeStream({
    baseUrl: "http://board.test",
    token: "tok",
    retryMs: 20,
    maxRetryMs: 40,
    signal: ac.signal,
    onEvent: () => {},
    onError: (error) => {
      assert.ok(error instanceof ApiError)
      kinds.push(error.kind)
      assert.equal(error.retryable, true)
    },
    fetch: () => {
      n += 1
      if (n === 1) return Promise.reject(new TypeError("socket"))
      ac.abort()
      return Promise.resolve(sse(["event: reset\ndata: {\"seq\":2}\n\n"]) as Response)
    },
  })
  await done
  assert.deepEqual(kinds, ["network"])
  assert.equal(n, 2)
})

test("subscribeStream reports a mid-stream socket error and reconnects", async () => {
  const errors: ApiError[] = []
  const ac = new AbortController()
  let n = 0
  const encoder = new TextEncoder()
  const done = subscribeStream({
    baseUrl: "http://board.test",
    token: "tok",
    retryMs: 20,
    maxRetryMs: 40,
    signal: ac.signal,
    onEvent: () => {},
    onError: (error) => {
      assert.ok(error instanceof ApiError)
      errors.push(error)
    },
    fetch: () => {
      n += 1
      if (n === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode("event: hello\ndata: {\"seq\":4}\n\n"))
              controller.error(new Error("socket hangup"))
            },
          }),
          text: async () => "",
        } as Response)
      }
      ac.abort()
      return Promise.resolve(sse(["event: reset\ndata: {\"seq\":2}\n\n"]) as Response)
    },
  })
  await done
  assert.equal(n, 2)
  assert.equal(errors.length, 1)
  assert.equal(errors[0]?.kind, "network")
  assert.equal(errors[0]?.retryable, true)
  assert.match(errors[0]?.message ?? "", /socket hangup/)
})

test("subscribeStream resets backoff after a successful open", async () => {
  const times: number[] = []
  const ac = new AbortController()
  let n = 0
  const done = subscribeStream({
    baseUrl: "http://board.test",
    token: "tok",
    retryMs: 40,
    maxRetryMs: 200,
    signal: ac.signal,
    onEvent: () => {},
    fetch: () => {
      times.push(Date.now())
      n += 1
      if (n < 3) return Promise.reject(new TypeError("offline"))
      if (n === 3) return Promise.resolve(sse(["event: hello\ndata: {\"seq\":3}\n\n"]) as Response)
      ac.abort()
      return Promise.resolve(sse(["event: reset\ndata: {\"seq\":4}\n\n"]) as Response)
    },
  })
  await done
  assert.equal(n, 4)
  const afterFailure = times[2]! - times[1]!
  const afterSuccess = times[3]! - times[2]!
  assert.ok(afterFailure >= 70)
  assert.ok(afterSuccess >= 30)
  assert.ok(afterSuccess < afterFailure)
})

test("subscribeStream stops on unauthorized responses without reconnecting", async () => {
  for (const body of [{}, { error: "revoked" }, { code: "expired" }]) {
    const errors: ApiError[] = []
    const states: string[] = []
    let n = 0
    const done = subscribeStream({
      baseUrl: "http://board.test",
      token: "tok",
      retryMs: 20,
      maxRetryMs: 40,
      onEvent: () => {},
      onState: (state) => states.push(state),
      onError: (error) => {
        assert.ok(error instanceof ApiError)
        errors.push(error)
      },
      fetch: () => {
        n += 1
        return Promise.resolve(httpError(401, body) as Response)
      },
    })
    await done
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(n, 1)
    assert.equal(errors.length, 1)
    const kind = "error" in body && body.error === "revoked" ? "revoked" : "code" in body && body.code === "expired" ? "expired" : "unauthorized"
    assert.equal(errors[0]?.kind, kind)
    assert.equal(errors[0]?.retryable, false)
    assert.equal(states.includes("retry"), false)
    assert.equal(states.at(-1), "closed")
  }
})

test("subscribeStream stops when the caller aborts", async () => {
  let cancelled = false
  let n = 0
  const ac = new AbortController()
  const done = subscribeStream({
    baseUrl: "http://board.test",
    token: "tok",
    retryMs: 30,
    maxRetryMs: 60,
    signal: ac.signal,
    onEvent: (event) => {
      assert.equal(event.type, "hello")
      ac.abort()
    },
    fetch: () => {
      n += 1
      const encoder = new TextEncoder()
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode("event: hello\ndata: {\"seq\":3}\n\n"))
          },
          cancel() { cancelled = true },
        }),
        text: async () => "",
      } as Response)
    },
  })
  await done
  assert.equal(cancelled, true)
  assert.equal(n, 1)
  assert.equal(ac.signal.aborted, true)
})

test("subscribePoll runs immediately, backs off, and stops on abort", async () => {
  const marks: number[] = []
  const ac = new AbortController()
  const started = Date.now()
  const done = subscribePoll({
    intervalMs: 30,
    maxBackoffMs: 90,
    signal: ac.signal,
    onError: (error) => { assert.match(String(error), /boom/) },
    poll: async () => {
      marks.push(Date.now())
      if (marks.length === 1) throw new Error("boom")
      if (marks.length === 3) ac.abort()
    },
  })
  await done
  assert.equal(marks.length, 3)
  assert.ok(marks[0]! - started < 25)
  assert.ok(marks[1]! - marks[0]! >= 50)
  assert.ok(marks[2]! - marks[1]! >= 20)
  assert.ok(marks[2]! - marks[1]! < marks[1]! - marks[0]!)
})

test("subscribeLive uses a stream body and falls back to polling without one", async () => {
  const ac = new AbortController()
  const events: unknown[] = []
  let polls = 0
  const streamed = subscribeLive({
    baseUrl: "http://board.test",
    token: "tok",
    intervalMs: 20,
    signal: ac.signal,
    onEvent: (event) => {
      events.push(event)
      ac.abort()
    },
    onPoll: () => { polls += 1 },
    fetch: () => Promise.resolve(sse(["event: hello\ndata: {\"seq\":1}\n\n"]) as Response),
  })
  await streamed
  assert.deepEqual(events, [{ type: "hello", seq: 1 }])
  assert.equal(polls, 0)

  const quiet = new AbortController()
  let fallbackPolls = 0
  let streamHits = 0
  const polled = subscribeLive({
    baseUrl: "http://board.test/",
    token: "tok",
    intervalMs: 25,
    signal: quiet.signal,
    onEvent: () => { throw new Error("stream event") },
    onPoll: async () => {
      fallbackPolls += 1
      if (fallbackPolls === 2) quiet.abort()
    },
    fetch: (input) => {
      streamHits += 1
      assert.match(String(input), /\/api\/stream$/)
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), body: null, text: async () => "" } as Response)
    },
  })
  await polled
  assert.equal(streamHits, 1)
  assert.equal(fallbackPolls, 2)
})

test("subscribeLive sends after on the probe and falls back on retryable stream errors", async () => {
  const ac = new AbortController()
  const urls: string[] = []
  const streamed = subscribeLive({
    baseUrl: "http://board.test/",
    token: "tok",
    after: 7,
    signal: ac.signal,
    onEvent: () => ac.abort(),
    fetch: (input) => {
      urls.push(String(input))
      return Promise.resolve(sse(["event: hello\ndata: {\"seq\":8}\n\n"]) as Response)
    },
  })
  await streamed
  assert.deepEqual(urls, ["http://board.test/api/stream?after=7"])

  for (const status of [429, 503]) {
    const quiet = new AbortController()
    const errors: ApiError[] = []
    let polls = 0
    let cancelled = false
    const done = subscribeLive({
      baseUrl: "http://board.test",
      token: "tok",
      after: 7,
      intervalMs: 20,
      signal: quiet.signal,
      onEvent: () => { throw new Error("stream event") },
      onError: (error) => errors.push(error),
      onPoll: () => {
        polls += 1
        if (polls === 1) quiet.abort()
      },
      fetch: (input) => {
        assert.match(String(input), /\/api\/stream\?after=7$/)
        return Promise.resolve({
          ok: false,
          status,
          headers: new Headers(),
          body: new ReadableStream<Uint8Array>({
            cancel() { cancelled = true },
          }),
          text: async () => JSON.stringify({ error: status === 429 ? "busy" : "down" }),
        } as Response)
      },
    })
    await done
    assert.equal(polls, 1)
    assert.equal(cancelled, true)
    assert.equal(errors[0]?.status, status)
    assert.equal(errors[0]?.retryable, true)
    assert.equal(errors[0]?.kind, status === 429 ? "rate_limited" : "server")
  }

  const denied: ApiError[] = []
  let polls = 0
  const stopped = subscribeLive({
    baseUrl: "http://board.test",
    token: "tok",
    onEvent: () => {},
    onError: (error) => denied.push(error),
    onPoll: () => { polls += 1 },
    fetch: () => Promise.resolve(httpError(401, {}) as Response),
  })
  await stopped
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(polls, 0)
  assert.equal(denied[0]?.kind, "unauthorized")
  assert.equal(denied[0]?.retryable, false)
})

test("subscribeLive stops without polling on non-retryable probe errors", async () => {
  for (const [status, kind] of [[403, "forbidden"], [404, "not_found"]] as const) {
    const errors: ApiError[] = []
    const states: string[] = []
    let polls = 0
    const stopped = subscribeLive({
      baseUrl: "http://board.test",
      token: "tok",
      intervalMs: 20,
      onEvent: () => {},
      onState: (state) => states.push(state),
      onError: (error) => errors.push(error),
      onPoll: () => { polls += 1 },
      fetch: () => Promise.resolve(httpError(status, {}) as Response),
    })
    await stopped
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.equal(polls, 0)
    assert.equal(errors.length, 1)
    assert.equal(errors[0]?.kind, kind)
    assert.equal(errors[0]?.status, status)
    assert.equal(errors[0]?.retryable, false)
    assert.equal(states.includes("retry"), false)
    assert.equal(states.at(-1), "closed")
  }
})

test("subscribeStream receives hello from a live board and aborts cleanly", async (t) => {
  const project = tmpProject()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0 })
  t.after(() => web.close())
  const ac = new AbortController()
  const events: { type: string; seq?: number }[] = []
  const done = subscribeStream({
    baseUrl: `http://127.0.0.1:${web.port}`,
    token: web.token,
    signal: ac.signal,
    retryMs: 50,
    maxRetryMs: 100,
    onEvent: (event) => {
      events.push(event)
      ac.abort()
    },
  })
  await done
  assert.equal(events[0]?.type, "hello")
  assert.equal(typeof events[0]?.seq, "number")
  assert.equal(ac.signal.aborted, true)
})

test("subscribeLive handles a real non-OK Response without throwing on locked stream cancel", async () => {
  const errors: ApiError[] = []
  const states: string[] = []
  await subscribeLive({
    baseUrl: "http://board.test",
    onEvent: () => {},
    onState: (state) => states.push(state),
    onError: (error) => errors.push(error),
    fetch: () => Promise.resolve(new Response(JSON.stringify({ code: "unauthorized", message: "missing token" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    })),
  })
  assert.equal(errors.length, 1)
  assert.equal(errors[0]!.kind, "unauthorized")
  assert.equal(states.at(-1), "closed")
})
