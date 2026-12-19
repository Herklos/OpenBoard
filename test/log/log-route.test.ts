import { test } from "node:test"
import assert from "node:assert/strict"
import http from "node:http"
import { mkdirSync, readFileSync, unlinkSync, writeFileSync, appendFileSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { tmpProject } from "../helpers.ts"
import { watchSessionLogs } from "../../src/session-log/route.ts"
import { sessionKey } from "../../src/session-log/read.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"
import { startWeb } from "../../src/web/server.ts"
import { appendActivity, pruneActivity } from "../../src/activity.ts"

function call(port: number, path: string, token: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path, method: "GET", headers: { authorization: `Bearer ${token}` } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }))
    })
    req.on("error", reject)
    req.end()
  })
}

function openStream(port: number, token: string): Promise<{ events: string[]; close: () => void }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: "/api/stream", method: "GET", headers: { authorization: `Bearer ${token}` } }, (res) => {
      let buf = ""
      const events: string[] = []
      res.on("data", (chunk) => {
        buf += chunk.toString("utf8")
        let cut = buf.indexOf("\n\n")
        while (cut >= 0) {
          events.push(buf.slice(0, cut))
          buf = buf.slice(cut + 2)
          cut = buf.indexOf("\n\n")
        }
      })
      resolve({ events, close: () => req.destroy() })
    })
    req.on("error", reject)
    req.end()
  })
}

async function serve(write: boolean, text = false) {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  if (text) {
    const configPath = join(p.dir, ".board/config.yaml")
    writeFileSync(configPath, `${readFileSync(configPath, "utf8")}\nobservability:\n  show: [sessions, tools, flow, config, text]\n`)
  }
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write })
  return { dir: p.dir, board: join(p.dir, ".board"), web }
}

test("log route pages by byte offset and holds a torn line", async () => {
  const { board, web } = await serve(true, true)
  try {
    const dir = join(board, "state", "sessions")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "ses_7f3a.ndjson")
    const first = JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "a", type: "text", add: "one", end: true }) + "\n"
    const second = JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "b", type: "text", add: "two" })
    writeFileSync(file, first + second)
    const torn = await call(web.port, "/api/session/ses_7f3a/log", web.token)
    assert.equal(torn.status, 200)
    const tornBody = JSON.parse(torn.body)
    assert.equal(tornBody.lines.length, 1)
    assert.equal(tornBody.lines[0].add, "one")
    assert.equal(tornBody.next, Buffer.byteLength(first))
    assert.equal(tornBody.next < tornBody.size, true)
    appendFileSync(file, "\n")
    const rest = await call(web.port, `/api/session/ses_7f3a/log?after=${tornBody.next}`, web.token)
    const restBody = JSON.parse(rest.body)
    assert.equal(restBody.lines.length, 1)
    assert.equal(restBody.lines[0].add, "two")
    assert.equal(restBody.next > tornBody.next, true)
    const again = await call(web.port, `/api/session/ses_7f3a/log?after=${restBody.next}`, web.token)
    const againBody = JSON.parse(again.body)
    assert.deepEqual(againBody.lines, [])
    const missing = await call(web.port, "/api/session/no-such/log", web.token)
    assert.equal(missing.status, 404)
    assert.deepEqual(JSON.parse(missing.body), { error: "not_found", keepDays: 14 })
    const same = await call(web.port, "/api/session/ses_7f3a", web.token)
    assert.equal(same.status, 200)
    assert.equal(JSON.parse(same.body).id, "ses_7f3a")
  } finally { await web.close() }
})

test("watch emits only bytes appended after it starts", async () => {
  const { board, web } = await serve(true)
  try {
    const dir = join(board, "state", "sessions")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "ses_old.ndjson")
    const old = JSON.stringify({ ts: "2026-06-01T00:00:00.000Z", id: "a", type: "text", add: "HISTORICAL", end: true }) + "\n"
    writeFileSync(file, old)
    const events: { from: number; lines: { add?: string }[] }[] = []
    const watch = watchSessionLogs(board, (event) => events.push(event), { readOnly: () => false, roots: [], show: () => ["text", "output"] })
    await delay(30)
    appendFileSync(file, JSON.stringify({ ts: "2026-06-01T00:00:01.000Z", id: "b", type: "text", add: "FRESH", end: true }) + "\n")
    let hit = events.find((event) => event.lines.some((line) => line.add === "FRESH"))
    for (let i = 0; i < 20 && !hit; i++) {
      await delay(50)
      hit = events.find((event) => event.lines.some((line) => line.add === "FRESH"))
    }
    watch.close()
    assert.ok(hit)
    assert.equal(hit.from, Buffer.byteLength(old))
    assert.equal(hit.lines.some((line) => line.add === "HISTORICAL"), false)
    assert.equal(events.some((event) => event.lines.some((line) => line.add === "HISTORICAL")), false)
  } finally { await web.close() }
})

test("a transcript that vanishes during a watch tick does not throw", async () => {
  const { board, web } = await serve(true)
  const errors: unknown[] = []
  const onError = (error: unknown) => { errors.push(error) }
  process.on("uncaughtException", onError)
  try {
    const dir = join(board, "state", "sessions")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "ses_gone.ndjson")
    const watch = watchSessionLogs(board, () => {}, { readOnly: () => false, roots: [] })
    writeFileSync(file, JSON.stringify({ ts: "2026-06-03T00:00:00.000Z", id: "a", type: "text", add: "one", end: true }) + "\n")
    await delay(30)
    unlinkSync(file)
    await delay(200)
    watch.close()
    assert.equal(errors.length, 0)
  } finally {
    process.off("uncaughtException", onError)
    await web.close()
  }
})

test("legacy sessions, pruning and read-only stripping apply to HTTP and SSE", async () => {
  const { board, web } = await serve(false)
  try {
    const now = new Date("2026-06-03T00:00:00.000Z")
    appendActivity(board, { session: "ses_legacy", role: "builder", type: "start", model: "gpt-5.5" }, now)
    appendActivity(board, { session: "ses_legacy", role: "builder", type: "tool", tool: "read", target: "src/a.ts", ok: true, ms: 4 }, now)
    appendActivity(board, { session: "ses_legacy", role: "builder", type: "text", text: "short" }, now)
    const legacy = await call(web.port, "/api/session/ses_legacy/log", web.token)
    assert.equal(legacy.status, 200)
    const legacyBody = JSON.parse(legacy.body)
    assert.equal(legacyBody.legacy, true)
    assert.equal(legacyBody.readOnly, true)
    assert.ok(legacyBody.lines.some((line: { type: string; target?: string }) => line.type === "tool" && line.target === "src/a.ts"))
    assert.equal(legacyBody.lines.some((line: { type: string }) => line.type === "text"), false)
    const dir = join(board, "state", "sessions")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "ses_live.ndjson")
    const stream = await openStream(web.port, web.token)
    await delay(50)
    writeFileSync(file, JSON.stringify({
      ts: "2026-06-03T00:00:02.000Z", id: "r", type: "reasoning", start: true, add: "secret thought",
    }) + "\n" + JSON.stringify({
      ts: "2026-06-03T00:00:03.000Z", id: "t", type: "tool", tool: "bash", status: "completed", target: "npm test",
      input: "command: npm test", cmd: "npm test --full", output: "hidden-output", diff: "+secret", err: "exit line",
    }) + "\n" + JSON.stringify({
      ts: "2026-06-03T00:00:04.000Z", id: "x", type: "text", add: "visible prose",
    }) + "\n")
    let hit = ""
    for (let i = 0; i < 40 && !hit.includes("event: log"); i++) {
      hit = stream.events.find((event) => event.includes("event: log")) ?? ""
      if (!hit) await delay(50)
    }
    stream.close()
    assert.match(hit, /event: log/)
    const data = JSON.parse(hit.split("data: ")[1] ?? "{}")
    assert.equal(data.session, "ses_live")
    assert.equal(data.lines.find((line: { type: string }) => line.type === "reasoning").add, undefined)
    const tool = data.lines.find((line: { type: string }) => line.type === "tool")
    assert.equal(tool.output, undefined)
    assert.equal(tool.input, undefined)
    assert.equal(tool.cmd, undefined)
    assert.equal(tool.diff, undefined)
    assert.equal(tool.err, "exit line")
    assert.equal(tool.target, "npm test")
    assert.equal(data.lines.find((line: { type: string }) => line.type === "text").add, undefined)
    const http = JSON.parse((await call(web.port, "/api/session/ses_live/log", web.token)).body)
    assert.equal(http.readOnly, true)
    assert.equal(http.gates.text, false)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "reasoning").add, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "tool").output, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "text").add, undefined)
    const old = new Date("2020-01-01T00:00:00.000Z")
    utimesSync(file, old, old)
    pruneActivity(board, 14, new Date("2026-06-03T00:00:00.000Z"))
    const gone = await call(web.port, "/api/session/ses_live/log", web.token)
    assert.equal(gone.status, 404)
    assert.deepEqual(JSON.parse(gone.body), { error: "not_found", keepDays: 14 })
  } finally { await web.close() }
})

test("read-only links strip reasoning and tool bodies even when show allows them", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const configPath = join(p.dir, ".board/config.yaml")
  writeFileSync(configPath, `${readFileSync(configPath, "utf8")}\nobservability:\n  show: [text, reasoning, output]\n`)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: false })
  try {
    const dir = join(p.dir, ".board", "state", "sessions")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "ses_mask.ndjson")
    const stream = await openStream(web.port, web.token)
    await delay(50)
    writeFileSync(file, [
      JSON.stringify({ ts: "2026-06-03T00:00:02.000Z", id: "r", type: "reasoning", start: true, add: "secret thought" }),
      JSON.stringify({ ts: "2026-06-03T00:00:03.000Z", id: "t", type: "tool", tool: "bash", status: "completed", target: "npm test", input: "command: npm test", cmd: "npm test --full", output: "hidden-output", diff: "+secret", err: "exit line" }),
      JSON.stringify({ ts: "2026-06-03T00:00:04.000Z", id: "x", type: "text", add: "visible prose" }),
      "",
    ].join("\n"))
    let hit = ""
    for (let i = 0; i < 40 && !hit.includes("ses_mask"); i++) {
      hit = stream.events.find((event) => event.includes("event: log") && event.includes("ses_mask")) ?? ""
      if (!hit) await delay(50)
    }
    stream.close()
    const data = JSON.parse(hit.split("data: ")[1] ?? "{}")
    assert.equal(data.lines.find((line: { type: string }) => line.type === "reasoning").add, undefined)
    const tool = data.lines.find((line: { type: string }) => line.type === "tool")
    assert.equal(tool.input, undefined)
    assert.equal(tool.cmd, undefined)
    assert.equal(tool.output, undefined)
    assert.equal(tool.diff, undefined)
    assert.equal(tool.target, "npm test")
    assert.equal(data.lines.find((line: { type: string }) => line.type === "text").add, "visible prose")
    const http = JSON.parse((await call(web.port, "/api/session/ses_mask/log", web.token)).body)
    assert.equal(http.readOnly, true)
    assert.equal(http.gates.text, true)
    assert.equal(http.gates.reasoning, true)
    assert.equal(http.gates.output, true)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "reasoning").add, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "tool").input, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "tool").cmd, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "tool").output, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "tool").diff, undefined)
    assert.equal(http.lines.find((line: { type: string }) => line.type === "text").add, "visible prose")
  } finally { await web.close() }
})

test("sse log events use the client session id when the file name is hashed", async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init", p.dir]).code, 0)
  const configPath = join(p.dir, ".board/config.yaml")
  writeFileSync(configPath, `${readFileSync(configPath, "utf8")}\nobservability:\n  keep_days: 9\n  show: [sessions, tools, flow, config, text]\n`)
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const missing = await call(web.port, "/api/session/no-such/log", web.token)
    assert.equal(JSON.parse(missing.body).keepDays, 9)
    const id = "ses/odd"
    assert.notEqual(sessionKey(id), id)
    const writer = attachTranscript(join(p.dir, ".board"), { owns: () => true, show: () => ["text"] })
    const stream = await openStream(web.port, web.token)
    await delay(50)
    writer.onEvent({ type: "message.part.updated", data: { sessionID: id, part: { id: "tx", type: "text", text: "hashed", time: { end: 1 } } } })
    writer.flush()
    let hit = ""
    for (let i = 0; i < 40 && !hit.includes("event: log"); i++) {
      hit = stream.events.find((event) => event.includes("event: log")) ?? ""
      if (!hit) await delay(50)
    }
    stream.close()
    writer.close()
    const data = JSON.parse(hit.split("data: ")[1] ?? "{}")
    assert.equal(data.session, id)
    assert.equal(data.lines[0].add, "hashed")
    const http = await call(web.port, `/api/session/${encodeURIComponent(id)}/log`, web.token)
    assert.equal(http.status, 200)
    const body = JSON.parse(http.body)
    assert.equal(body.id, id)
    assert.equal(body.lines[0].add, "hashed")
    const bad = await call(web.port, "/api/session/%E0%A4%A/log", web.token)
    assert.equal(bad.status, 400)
    const odd = "id..\\tail"
    const again = attachTranscript(join(p.dir, ".board"), { owns: () => true, show: () => ["text"] })
    again.onEvent({ type: "message.part.updated", data: { sessionID: odd, part: { id: "tx", type: "text", text: "kept-odd", time: { end: 1 } } } })
    const wide = "é".repeat(40)
    assert.ok(encodeURIComponent(wide).length > 200)
    assert.ok(wide.length <= 200)
    again.onEvent({ type: "message.part.updated", data: { sessionID: wide, part: { id: "ty", type: "text", text: "kept-wide", time: { end: 1 } } } })
    again.flush()
    again.close()
    const dotted = await call(web.port, "/api/session/id%2e%2e%5Ctail/log", web.token)
    assert.equal(dotted.status, 200, dotted.body)
    assert.equal(JSON.parse(dotted.body).lines.at(-1).add, "kept-odd")
    const encoded = await call(web.port, `/api/session/${encodeURIComponent(wide)}/log`, web.token)
    assert.equal(encoded.status, 200, encoded.body)
    assert.equal(JSON.parse(encoded.body).id, wide)
    assert.equal(JSON.parse(encoded.body).lines.at(-1).add, "kept-wide")
    const tooLong = await call(web.port, `/api/session/${"a".repeat(201)}/log`, web.token)
    assert.equal(tooLong.status, 400)
    assert.equal(JSON.parse(tooLong.body).error, "bad_id")
  } finally { await web.close() }
})
