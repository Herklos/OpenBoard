import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { drainInbox } from "../../src/inbox.ts"
import { Board } from "../../src/store.ts"
import { addDevice } from "../../src/web/remote/devices.ts"
import { built, shellLeaseRegistry, tmpProject } from "../helpers.ts"

built()
const { startWeb } = await import("../../src/web/server.ts")
const TMP = realpathSync(tmpdir())

type Res = { status: number; body: string }

function req(port: number, method: "GET" | "POST", path: string, headers: Record<string, string>, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const outHeaders: Record<string, string> = { host: `127.0.0.1:${port}`, ...headers }
    if (body !== undefined) {
      outHeaders["content-type"] = "application/json"
      outHeaders["content-length"] = String(Buffer.byteLength(body))
    }
    const r = http.request({ hostname: "127.0.0.1", port, path, method, headers: outHeaders }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    r.on("error", reject)
    if (body !== undefined) r.end(body)
    else r.end()
  })
}

async function serve(root: string, write = true) {
  const stateDir = mkdtempSync(join(TMP, "openboard-arc-state-"))
  const web = await startWeb({ root, host: "127.0.0.1", port: 0, write, version: "0.12.6-arc", stateDir, registryParent: shellLeaseRegistry() })
  return { stateDir, ...web, async close() { try { await web.close() } finally { rmSync(stateDir, { recursive: true, force: true }) } } }
}

test("HTTP API supports card archive/unarchive/delete and file archive/restore/delete for local web owner", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  mkdirSync(join(p.dir, "docs"), { recursive: true })
  mkdirSync(join(p.dir, ".board", "notes"), { recursive: true })
  writeFileSync(join(p.dir, "docs", "notes.md"), "# Notes\n")
  writeFileSync(join(p.dir, ".board", "notes", "a.md"), "# Board note\n")

  const cfg = loadConfig(join(p.dir, ".board"))
  const b0 = Board.open(p.log, cfg)
  const card = b0.file({ kind: "task", title: "Archive me" }, "planner")
  b0.close()

  const web = await serve(p.dir, true)
  try {
    const owner = { authorization: `Bearer ${web.token}`, origin: `http://127.0.0.1:${web.port}`, "sec-fetch-site": "same-origin" }

    // Archive card via /api/action
    const arcRes = await req(web.port, "POST", "/api/action", owner, JSON.stringify({ action: "archive_card", id: card.id }))
    assert.equal(arcRes.status, 202)
    const b1 = Board.open(p.log, cfg)
    await drainInbox(b1, join(p.dir, ".board"))
    b1.close()

    const boardHidden = JSON.parse((await req(web.port, "GET", "/api/board", owner)).body)
    assert.equal(boardHidden.archivedCount, 1)
    assert.equal(boardHidden.columns.flatMap((c: { cards: { id: string }[] }) => c.cards.map((x) => x.id)).includes(card.id), false)

    const boardShown = JSON.parse((await req(web.port, "GET", "/api/board?archived=1", owner)).body)
    assert.equal(boardShown.archived.length, 1)
    assert.equal(boardShown.archived[0].id, card.id)

    const recArc = JSON.parse((await req(web.port, "GET", `/api/record/${card.id}`, owner)).body)
    assert.ok(recArc.archivedAt)

    // Unarchive card
    const unarcRes = await req(web.port, "POST", "/api/action", owner, JSON.stringify({ action: "unarchive_card", id: card.id }))
    assert.equal(unarcRes.status, 202)
    const b2 = Board.open(p.log, cfg)
    await drainInbox(b2, join(p.dir, ".board"))
    b2.close()
    assert.equal(JSON.parse((await req(web.port, "GET", "/api/board", owner)).body).archivedCount, 0)

    // Delete card requires confirm: true
    const delNoConfirm = await req(web.port, "POST", "/api/action", owner, JSON.stringify({ action: "delete_card", id: card.id }))
    assert.equal(delNoConfirm.status, 400)
    const delRes = await req(web.port, "POST", "/api/action", owner, JSON.stringify({ action: "delete_card", id: card.id, confirm: true }))
    assert.equal(delRes.status, 202)
    const b3 = Board.open(p.log, cfg)
    await drainInbox(b3, join(p.dir, ".board"))
    b3.close()
    assert.equal((await req(web.port, "GET", `/api/record/${card.id}`, owner)).status, 404)

    // Files list, archive, restore, delete, and protected guard
    const list1 = JSON.parse((await req(web.port, "GET", "/api/files", owner)).body)
    assert.equal(list1.write, true)
    assert.ok(list1.files.some((f: { path: string }) => f.path === "docs/notes.md"))
    assert.ok(list1.files.some((f: { path: string }) => f.path === ".board/notes/a.md"))

    const fArc = await req(web.port, "POST", "/api/files/archive", owner, JSON.stringify({ path: "docs/notes.md" }))
    assert.equal(fArc.status, 200)
    const archivedId = JSON.parse(fArc.body).archived.id
    assert.equal(existsSync(join(p.dir, "docs", "notes.md")), false)

    const fRes = await req(web.port, "POST", "/api/files/restore", owner, JSON.stringify({ id: archivedId }))
    assert.equal(fRes.status, 200)
    assert.equal(existsSync(join(p.dir, "docs", "notes.md")), true)

    const fDelNoConfirm = await req(web.port, "POST", "/api/files/delete", owner, JSON.stringify({ path: "docs/notes.md" }))
    assert.equal(fDelNoConfirm.status, 400)
    const fDel = await req(web.port, "POST", "/api/files/delete", owner, JSON.stringify({ path: "docs/notes.md", confirm: true }))
    assert.equal(fDel.status, 200)
    assert.equal(existsSync(join(p.dir, "docs", "notes.md")), false)

    // Protected & traversal guards over HTTP
    assert.equal((await req(web.port, "POST", "/api/files/delete", owner, JSON.stringify({ path: ".board/config.yaml", confirm: true }))).status, 403)
    assert.equal((await req(web.port, "POST", "/api/files/archive", owner, JSON.stringify({ path: "../escape.txt" }))).status, 400)
  } finally {
    await web.close()
  }
})

test("HTTP API enforces device scopes and read-only mode on archive and delete routes", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", "."]).code, 0)
  writeFileSync(join(p.dir, "sample.txt"), "hello")

  const web = await serve(p.dir, true)
  try {
    const readDev = addDevice(p.dir, { name: "reader", platform: "web", access: "read", origin: "https://app.example" }, { stateDir: web.stateDir })
    const decideDev = addDevice(p.dir, { name: "decider", platform: "web", access: "decide", origin: "https://app.example" }, { stateDir: web.stateDir })

    for (const dev of [readDev, decideDev]) {
      const h = { authorization: `Bearer ${dev.token}`, origin: "https://app.example" }
      const r1 = await req(web.port, "POST", "/api/action", h, JSON.stringify({ action: "archive_card", id: "T-1" }))
      assert.equal(r1.status, 403)
      assert.equal(JSON.parse(r1.body).error, "scope")

      const r2 = await req(web.port, "POST", "/api/action", h, JSON.stringify({ action: "delete_card", id: "T-1", confirm: true }))
      assert.equal(r2.status, 403)
      assert.equal(JSON.parse(r2.body).error, "scope")

      const r3 = await req(web.port, "POST", "/api/files/archive", h, JSON.stringify({ path: "sample.txt" }))
      assert.equal(r3.status, 403)
      const r4 = await req(web.port, "POST", "/api/files/delete", h, JSON.stringify({ path: "sample.txt", confirm: true }))
      assert.equal(r4.status, 403)

      // GET /api/files for device is read-only (write: false)
      const list = await req(web.port, "GET", "/api/files", h)
      assert.equal(list.status, 200)
      assert.equal(JSON.parse(list.body).write, false)
    }
  } finally {
    await web.close()
  }

  // Read-only server rejects all archive/delete writes
  const ro = await serve(p.dir, false)
  try {
    const owner = { authorization: `Bearer ${ro.token}`, origin: `http://127.0.0.1:${ro.port}`, "sec-fetch-site": "same-origin" }
    assert.equal((await req(ro.port, "POST", "/api/files/archive", owner, JSON.stringify({ path: "sample.txt" }))).status, 405)
    assert.equal((await req(ro.port, "POST", "/api/files/delete", owner, JSON.stringify({ path: "sample.txt", confirm: true }))).status, 405)
    assert.equal((await req(ro.port, "POST", "/api/action", owner, JSON.stringify({ action: "archive_card", id: "T-1" }))).status, 405)
  } finally {
    await ro.close()
  }
})
