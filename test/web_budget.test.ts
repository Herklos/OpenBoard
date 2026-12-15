import assert from "node:assert/strict"
import { test } from "node:test"
import { built } from "./helpers.ts"

test("built browser assets fit the byte budget", async () => {
  built()
  const { pageAssets } = await import("../src/web/generated.ts")
  for (const [path, limit] of [["/app.css", 46_000], ["/app.js", 138_000], ["/next.css", 40_000], ["/next.js", 140_000]] as const) {
    const bytes = Buffer.byteLength(pageAssets[path]!.body)
    assert.ok(bytes <= limit, `${path} is ${bytes} B (limit ${limit} B)`)
  }
})
