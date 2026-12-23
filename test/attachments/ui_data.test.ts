import assert from "node:assert/strict"
import http from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { putBytes } from "../../src/attachments/store.ts"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { tmpProject } from "../helpers.ts"

const { startWeb } = await import("../../src/web/server.ts")

function call(port: number, path: string, token: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

test("the record view lists attachments and a board card count is omitted at zero", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(p.log, loadConfig(boardDir))
  const withFile = board.file({ kind: "task", title: "Has a file", workflow: "coding-task" }, "owner").id
  const empty = board.file({ kind: "task", title: "Bare", workflow: "coding-task" }, "owner").id
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  const stored = putBytes(boardDir, png)
  board.note("attachment_added", { id: withFile, sha256: stored.sha256, name: "shot.png", type: stored.type, bytes: stored.bytes })
  board.close()
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0 })
  try {
    const record = JSON.parse((await call(web.port, `/api/record/${withFile}`, web.token)).body) as { attachments?: { sha256: string; name: string; type: string; bytes: number; at?: string }[] }
    const row = record.attachments?.[0]
    assert.equal(row?.sha256, stored.sha256)
    assert.equal(row?.name, "shot.png")
    assert.equal(row?.type, stored.type)
    assert.equal(row?.bytes, stored.bytes)
    assert.match(row?.at ?? "", /T/)
    const bare = JSON.parse((await call(web.port, `/api/record/${empty}`, web.token)).body) as { attachments?: unknown }
    assert.equal(bare.attachments, undefined)
    const tab = JSON.parse((await call(web.port, "/api/board", web.token)).body) as { columns: { cards: { id: string; attachments?: number }[] }[] }
    const cards = tab.columns.flatMap((column) => column.cards)
    assert.equal(cards.find((card) => card.id === withFile)?.attachments, 1)
    assert.equal(cards.find((card) => card.id === empty)?.attachments, undefined)
  } finally {
    await web.close()
  }
})
