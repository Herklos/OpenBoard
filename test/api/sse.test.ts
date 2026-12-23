import assert from "node:assert/strict"
import { test } from "node:test"
import { createSseParser, decodeBoardEvent } from "../../packages/api/src/index.ts"

function feed(chunks: (string | Uint8Array)[]) {
  const parser = createSseParser()
  return chunks.flatMap((chunk) => parser.push(chunk))
}

test("parses frames split across bytes and lines", () => {
  const encoded = new TextEncoder().encode("data: café\n\n")
  const splitAt = encoded.findIndex((byte, index) => byte >= 0x80 && index > 0)
  assert.ok(splitAt > 0)
  const frames = feed([encoded.subarray(0, splitAt), encoded.subarray(splitAt)])
  assert.deepEqual(frames, [{ data: "café" }])
  const crlf = feed(["event: hello\r\n", "data: {\"seq\":1}\r\n", "\r\n"])
  assert.deepEqual(crlf, [{ event: "hello", data: "{\"seq\":1}" }])
  const lf = feed(["id: 9\n", "event: reset\n", "data: {\"seq\":2}\n\n"])
  assert.deepEqual(lf, [{ id: "9", event: "reset", data: "{\"seq\":2}" }])
})

test("CRLF split across two chunks parses as one frame", () => {
  const frames = feed(["event: hello\r", "\ndata: {\"seq\":1}\r", "\n\r", "\n"])
  assert.deepEqual(frames, [{ event: "hello", data: "{\"seq\":1}" }])
})

test("joins multiline data and ignores comments", () => {
  const frames = feed([
    "id: 4\n",
    "event: changed\n",
    "retry: 1500\n",
    "data: {\"seq\":3}\n",
    "data: {\"ids\":[]}\n",
    ": keepalive\n",
    "\n",
    ": ping\n\n",
  ])
  assert.deepEqual(frames, [{
    id: "4",
    event: "changed",
    retry: 1500,
    data: "{\"seq\":3}\n{\"ids\":[]}",
  }])
})

test("decodeBoardEvent maps OpenBoard frames and rejects bad JSON", () => {
  assert.deepEqual(decodeBoardEvent({ event: "hello", data: "{\"seq\":8}" }), { type: "hello", seq: 8 })
  assert.deepEqual(decodeBoardEvent({ event: "reset", data: "{\"seq\":8}" }), { type: "reset", seq: 8 })
  assert.deepEqual(decodeBoardEvent({
    event: "changed",
    data: "{\"seq\":9,\"ids\":[\"T-1\"],\"views\":[\"home\"],\"journal\":\"live\",\"chat\":true}",
  }), { type: "changed", seq: 9, ids: ["T-1"], views: ["home"], journal: "live", chat: true })
  assert.deepEqual(decodeBoardEvent({ event: "inbox", data: "{\"items\":[]}" }), { type: "inbox", payload: { items: [] } })
  assert.deepEqual(decodeBoardEvent({ event: "activity", data: "{\"lines\":[]}" }), { type: "activity", payload: { lines: [] } })
  assert.deepEqual(decodeBoardEvent({ event: "event", data: "{\"seq\":1,\"card\":\"T-1\"}" }), {
    type: "event", event: { seq: 1, card: "T-1" },
  })
  assert.deepEqual(decodeBoardEvent({ event: "error", data: "{\"error\":\"journal\"}" }), { type: "error", error: "journal" })
  assert.equal(decodeBoardEvent({ event: "hello", data: "{" }), null)
  assert.equal(decodeBoardEvent({ event: "changed", data: "nope" }), null)
})
