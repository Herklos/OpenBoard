import assert from "node:assert/strict"
import { test } from "node:test"
import { createApiClient } from "../../packages/api/src/index.ts"
import { parseBoardQuery, serializeBoardParams } from "../../apps/openboard/src/board/model.ts"
import { filterActiveFiles, filterArchivedFiles, formatBytes } from "../../apps/openboard/src/files/model.ts"

test("board query model parses and serializes archived filter", () => {
  const off = parseBoardQuery({})
  assert.equal(off.archived, false)
  assert.equal(serializeBoardParams(off, "board", null).archived, undefined)

  const on = parseBoardQuery({ archived: "1", scope: "bugs" })
  assert.equal(on.archived, true)
  assert.equal(serializeBoardParams(on, "board", null).archived, "1")
})

test("files view model filters active/archived paths and formats bytes", () => {
  const active = [
    { path: ".board/notes/plan.md", area: "board" as const, bytes: 512, updatedAt: "2026-12-22T00:00:00Z" },
    { path: "docs/spec.md", area: "workspace" as const, bytes: 2048, updatedAt: "2026-12-22T00:00:00Z" },
  ]
  const archived = [
    { id: "af-1234567890ab", originalPath: "docs/old.md", area: "workspace" as const, bytes: 1_500_000, archivedAt: "2026-12-22T00:00:00Z" },
  ]
  assert.equal(filterActiveFiles(active, "spec").length, 1)
  assert.equal(filterArchivedFiles(archived, "OLD").length, 1)
  assert.equal(formatBytes(512), "512 B")
  assert.equal(formatBytes(2048), "2.0 KB")
  assert.equal(formatBytes(1_572_864), "1.5 MB")
})

test("packages/api client wires getBoard(archived), getFiles, archiveFile, restoreFile, and deleteFile", async () => {
  const seen: { method: string; url: string; body?: string }[] = []
  const fakeFetch: typeof fetch = async (input, init) => {
    seen.push({ method: init?.method ?? "GET", url: String(input), body: typeof init?.body === "string" ? init.body : undefined })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4321", token: "tok", fetch: fakeFetch })
  await client.getBoard({ archived: true })
  await client.getFiles()
  await client.archiveFile("docs/spec.md")
  await client.restoreFile("af-1234567890ab")
  await client.deleteFile({ path: "docs/spec.md", confirm: true })

  assert.equal(seen[0]?.url, "http://127.0.0.1:4321/api/board?scope=all&archived=1")
  assert.equal(seen[1]?.url, "http://127.0.0.1:4321/api/files")
  assert.equal(seen[2]?.url, "http://127.0.0.1:4321/api/files/archive")
  assert.equal(seen[2]?.body, JSON.stringify({ path: "docs/spec.md" }))
  assert.equal(seen[3]?.url, "http://127.0.0.1:4321/api/files/restore")
  assert.equal(seen[4]?.url, "http://127.0.0.1:4321/api/files/delete")
})
