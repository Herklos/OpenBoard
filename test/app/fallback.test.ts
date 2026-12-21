import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { createApiClient, type FetchLike } from "../../packages/api/src/index.ts"
import { flushStallQueue, postStall, resumeRole, stallQueueLength } from "../../apps/openboard/src/fallback/api.ts"

const mockJson = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })

test("StallBanner threads queued into Saved-offline phase", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/fallback/StallBanner.tsx", import.meta.url), "utf8")
  assert.match(source, /Saved offline/)
  assert.match(source, /result\.queued/)
  assert.match(source, /setPhase\("queued"\)/)
  assert.match(source, /onDone=\{\(text, queued\) => \{[\s\S]*if \(queued\) \{[\s\S]*setPhase\("queued"\)/)
})

test("offline resumeRole queues and flush posts on online", async () => {
  const posts: unknown[] = []
  const fetchImpl: FetchLike = async (input, init) => {
    const url = String(input)
    if (url.includes("/api/action") && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)))
      return mockJson({ requestId: "req-1", queued: "q-1" }, 202)
    }
    if (url.includes("/api/inbox")) return mockJson({ items: [{ requestId: "req-1", state: "applied" }] })
    return mockJson({})
  }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchImpl })
  const onlineDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "onLine")
    || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(globalThis.navigator), "onLine")
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => false })
  const before = stallQueueLength()
  try {
    const queued = await resumeRole(client, "builder", "openai/gpt-5")
    assert.equal(queued.ok, true)
    assert.equal(queued.queued, true)
    assert.equal(stallQueueLength(), before + 1)
    assert.equal(posts.length, 0)
    Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => true })
    await flushStallQueue(client)
    assert.ok(posts.some((body) => (body as { action?: string; role?: string }).action === "runner_resume" && (body as { role?: string }).role === "builder"))
    assert.equal(stallQueueLength(), before)
    const api = readFileSync(new URL("../../apps/openboard/src/fallback/api.ts", import.meta.url), "utf8")
    assert.match(api, /addEventListener\("online"/)
  } finally {
    if (onlineDesc) Object.defineProperty(globalThis.navigator, "onLine", onlineDesc)
    else Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => true })
  }
})

test("postStall network failure queues resume_runner", async () => {
  const fetchImpl: FetchLike = async () => { throw new TypeError("Failed to fetch") }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchImpl })
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => true })
  const before = stallQueueLength()
  const result = await postStall(client, { action: "resume_runner" })
  assert.equal(result.queued, true)
  assert.equal(result.status, 202)
  assert.equal(stallQueueLength(), before + 1)
})
