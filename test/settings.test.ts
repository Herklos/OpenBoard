import assert from "node:assert/strict"
import http from "node:http"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { createHash } from "node:crypto"
import { activityPage } from "../src/activity-page.ts"
import { readSettings, setPaused, writeSettings } from "../src/settings.ts"
import { tmp, tmpProject } from "./helpers.ts"

const hash = (text: string) => createHash("sha256").update(text).digest("hex")
const emptyHash = hash("")

const CONFIG = `# header stays
custom_note: keep me
lease_minutes: 40
roles:
  builder:
    class: executor
    writes: [task]
    description: Builds
  reviewer:
    class: validator
    writes: []
    independent_of: builder
    description: Checks
runner:
  enabled: true
  max_concurrent: 1 # stay
families:
  - { contains: grok, family: xai }
  - { contains: gpt, family: openai }
`

const REVIEWER = `---
description: reviewer
model: openai/gpt-6.2-sol
---
Body stays.
`

const BUILDER = `---
description: builder
model: xai/grok-4.7
---
Builder body.
`

function board(config = CONFIG) {
  const root = tmp()
  mkdirSync(join(root, ".board"), { recursive: true })
  mkdirSync(join(root, ".opencode/agents"), { recursive: true })
  writeFileSync(join(root, ".board/config.yaml"), config)
  writeFileSync(join(root, ".opencode/agents/reviewer.md"), REVIEWER)
  writeFileSync(join(root, ".opencode/agents/builder.md"), BUILDER)
  return root
}

const cfgFile = ".board/config.yaml"
const reviewerFile = ".opencode/agents/reviewer.md"

test("readSettings reports values, defaults, apply labels, models and pause", () => {
  const root = board()
  const read = readSettings(root)
  assert.equal(read.version, hash(CONFIG))
  assert.equal(read.path, cfgFile)
  assert.equal(read.versions[cfgFile], hash(CONFIG))
  assert.equal(read.versions[reviewerFile], hash(REVIEWER))
  assert.equal(read.values["runner.max_concurrent"], 1)
  assert.equal(read.values["custom_note"], undefined)
  assert.equal(read.defaults["runner.max_concurrent"], 1)
  assert.equal(read.defaults["observability.keep_days"], 14)
  assert.equal(read.apply["runner.max_concurrent"], "live")
  assert.equal(read.apply["server.lock_retry_seconds"], "restart")
  assert.equal(read.apply["roles.reviewer.description"], "next_session")
  assert.equal(read.models.reviewer.model, "openai/gpt-6.2-sol")
  assert.equal(read.models.reviewer.family, "openai")
  assert.equal(read.models.reviewer.version, hash(REVIEWER))
  assert.equal(read.models.builder.family, "xai")
  assert.equal(read.stop.paused, false)
  assert.equal(read.readonly, undefined)
  assert.ok(Array.isArray(read.families.rules))
  assert.ok(read.families.rules.some((rule) => rule.family === "xai"))
  assert.equal(read.errors.length, 0)
})

test("a round trip keeps comments, order and unknown keys", () => {
  const root = board()
  const before = readFileSync(join(root, cfgFile), "utf8")
  const read = readSettings(root)
  const wrote = writeSettings(root, {
    files: { [cfgFile]: read.version },
    changes: [{ key: "runner.max_concurrent", value: 2 }],
  })
  const after = readFileSync(join(root, cfgFile), "utf8")
  assert.match(after, /max_concurrent: 2/)
  const untouched = (text: string) => text.split("\n").filter((line) => !line.includes("max_concurrent"))
  assert.deepEqual(untouched(after), untouched(before))
  assert.match(after, /custom_note: keep me/)
  assert.match(after, /# header stays/)
  assert.equal(wrote.files[0].lines[0].apply, "live")
  assert.equal(wrote.files[0].version, hash(after))
})

test("a stale version writes nothing", () => {
  const root = board()
  const before = readFileSync(join(root, cfgFile), "utf8")
  assert.throws(() => writeSettings(root, {
    files: { [cfgFile]: "0".repeat(64) },
    changes: [{ key: "runner.max_concurrent", value: 4 }],
  }), (error: unknown) => {
    const err = error as { code?: string; file?: string; version?: string }
    assert.equal(err.code, "settings_stale")
    assert.equal(err.file, cfgFile)
    assert.equal(err.version, hash(before))
    return true
  })
  assert.equal(readFileSync(join(root, cfgFile), "utf8"), before)
})

test("an invalid value names the key and writes nothing", () => {
  const root = board()
  const before = readFileSync(join(root, cfgFile), "utf8")
  assert.throws(() => writeSettings(root, {
    files: { [cfgFile]: hash(before) },
    changes: [{ key: "runner.max_concurrent", value: 0 }],
  }), (error: unknown) => {
    const err = error as { code?: string; key?: string; message?: string }
    assert.equal(err.code, "settings_invalid")
    assert.equal(err.key, "runner.max_concurrent")
    assert.match(err.message ?? "", /positive integer/)
    return true
  })
  assert.throws(() => writeSettings(root, {
    files: { [cfgFile]: hash(before) },
    changes: [{ key: "roles.builder.isolation", value: "pod" }],
  }), (error: unknown) => {
    const err = error as { code?: string; key?: string }
    assert.equal(err.code, "settings_invalid")
    assert.equal(err.key, "roles.builder.isolation")
    return true
  })
  assert.equal(readFileSync(join(root, cfgFile), "utf8"), before)
  assert.equal(readdirSync(join(root, ".board")).some((name) => name.includes(".tmp")), false)
})

test("a read-only key is refused", () => {
  const root = board()
  const version = hash(readFileSync(join(root, cfgFile), "utf8"))
  assert.throws(() => writeSettings(root, {
    files: { [cfgFile]: version },
    changes: [{ key: "runner.triggers", value: [] }],
  }), (error: unknown) => (error as { code?: string }).code === "settings_readonly")
  assert.throws(() => writeSettings(root, {
    files: { [cfgFile]: version },
    changes: [{ key: "sandbox.network", value: "deny" }],
  }), (error: unknown) => (error as { code?: string; key?: string }).code === "settings_readonly" && (error as { key?: string }).key === "sandbox.network")
})

test("reset removes the key and the read shows the default", () => {
  const root = board()
  const version = hash(readFileSync(join(root, cfgFile), "utf8"))
  writeSettings(root, {
    files: { [cfgFile]: version },
    changes: [{ key: "runner.max_concurrent", reset: true }],
  })
  const text = readFileSync(join(root, cfgFile), "utf8")
  assert.equal(text.includes("max_concurrent"), false)
  assert.match(text, /custom_note: keep me/)
  const read = readSettings(root)
  assert.equal(read.values["runner.max_concurrent"], undefined)
  assert.equal(read.defaults["runner.max_concurrent"], 1)
})

test("dryRun returns the diff and leaves the file", () => {
  const root = board()
  const before = readFileSync(join(root, cfgFile), "utf8")
  const wrote = writeSettings(root, {
    files: { [cfgFile]: hash(before) },
    changes: [{ key: "lease_minutes", value: 15 }],
    dryRun: true,
  })
  assert.equal(readFileSync(join(root, cfgFile), "utf8"), before)
  assert.match(wrote.files[0].diff, /lease_minutes/)
  assert.match(wrote.files[0].diff, /\+lease_minutes: 15|\+lease_minutes: 15/)
  assert.equal(wrote.files[0].lines[0].apply, "live")
})

test("restart, live and model apply labels", () => {
  const root = board()
  const configVersion = hash(readFileSync(join(root, cfgFile), "utf8"))
  const modelVersion = hash(REVIEWER)
  const wrote = writeSettings(root, {
    files: { [cfgFile]: configVersion, [reviewerFile]: modelVersion },
    changes: [
      { key: "server.lock_retry_seconds", value: 9 },
      { key: "models.reviewer", value: "openai/gpt-5" },
    ],
  })
  const byKey = Object.fromEntries(wrote.files.flatMap((file) => file.lines.map((line) => [line.key, line.apply])))
  assert.equal(byKey["server.lock_retry_seconds"], "restart")
  assert.equal(byKey["models.reviewer"], "next_session")
  const reviewer = readFileSync(join(root, reviewerFile), "utf8")
  assert.equal(reviewer, REVIEWER.replace("model: openai/gpt-6.2-sol", "model: openai/gpt-5"))
})

test("the same family as the builder is refused", () => {
  const root = board()
  assert.throws(() => writeSettings(root, {
    files: { [reviewerFile]: hash(REVIEWER) },
    changes: [{ key: "models.reviewer", value: "xai/grok-4" }],
  }), (error: unknown) => {
    const err = error as { code?: string; message?: string }
    assert.equal(err.code, "settings_invalid")
    assert.match(err.message ?? "", /xai family/)
    assert.match(err.message ?? "", /different family/)
    return true
  })
  assert.equal(readFileSync(join(root, reviewerFile), "utf8"), REVIEWER)
})

test("a syntax error is read-only and writes are refused", () => {
  const root = board("runner: [\n  max_concurrent: 1\n")
  const read = readSettings(root)
  assert.deepEqual(read.values, {})
  assert.equal(read.version, hash("runner: [\n  max_concurrent: 1\n"))
  assert.ok(read.readonly?.reason)
  assert.ok(read.errors.some((error) => /line/i.test(error)))
  assert.throws(() => writeSettings(root, {
    files: { [cfgFile]: read.version },
    changes: [{ key: "lease_minutes", value: 10 }],
  }), (error: unknown) => (error as { code?: string }).code === "settings_unreadable")
  assert.equal(readFileSync(join(root, cfgFile), "utf8"), "runner: [\n  max_concurrent: 1\n")
})

test("a missing config hashes as empty", () => {
  const root = tmp()
  mkdirSync(join(root, ".board"), { recursive: true })
  const read = readSettings(root)
  assert.equal(read.version, emptyHash)
  assert.equal(read.versions[cfgFile], emptyHash)
})

test("defaults cover every allow-listed key, including roles, usage and families", () => {
  const emptyRoot = tmp()
  mkdirSync(join(emptyRoot, ".board"), { recursive: true })
  const empty = readSettings(emptyRoot)
  for (const key of Object.keys(empty.apply)) assert.ok(Object.hasOwn(empty.defaults, key), key)
  assert.deepEqual(empty.defaults["usage.warn"], {})
  assert.equal(empty.defaults["usage.stop"], null)
  assert.equal(empty.defaults["usage.warn.tokens"], null)
  assert.equal(empty.defaults["usage.warn.cost"], null)
  assert.equal(empty.defaults["usage.stop.tokens"], null)
  assert.equal(empty.defaults["usage.stop.cost"], null)
  assert.equal(empty.defaults["runner.base_branch"], null)
  assert.equal(empty.defaults["runner.worktrees_dir"], null)
  assert.ok(Array.isArray(empty.defaults.families) && empty.defaults.families.length > 0)
  assert.equal(Object.keys(empty.defaults).some((key) => key.startsWith("roles.")), false)

  const root = board()
  const read = readSettings(root)
  for (const key of Object.keys(read.apply)) assert.ok(Object.hasOwn(read.defaults, key), key)
  assert.deepEqual(read.defaults["roles.builder.writes"], [])
  assert.equal(read.defaults["roles.builder.description"], null)
  assert.equal(read.defaults["roles.reviewer.independent_of"], null)
  assert.equal(read.defaults["roles.reviewer.isolation"], null)
  const version = hash(readFileSync(join(root, cfgFile), "utf8"))
  writeSettings(root, {
    files: { [cfgFile]: version },
    changes: [{ key: "roles.builder.writes", reset: true }],
  })
  const after = readSettings(root)
  assert.equal(after.values["roles.builder.writes"], undefined)
  assert.deepEqual(after.defaults["roles.builder.writes"], [])
})

test("pause creates and removes the stop file", () => {
  const root = board()
  assert.equal(setPaused(root, true).paused, true)
  assert.equal(existsSync(join(root, ".board/runner.stop")), true)
  assert.equal(readSettings(root).stop.paused, true)
  assert.equal(setPaused(root, false).paused, false)
  assert.equal(existsSync(join(root, ".board/runner.stop")), false)
})

test("settings_saved is OpenBoard saved settings", () => {
  const page = activityPage({
    events: [{ ts: "2026-06-01T12:00:00.000Z", type: "settings_saved", data: { files: [cfgFile], keys: ["runner.max_concurrent"] } }],
    now: new Date("2026-06-01T13:00:00.000Z"),
  })
  assert.equal(page.rows[0]?.summary, "OpenBoard saved settings")
})

function request(web: { port: number; token: string }, method: string, path: string, body?: string) {
  return new Promise<{ status: number; json: Record<string, unknown> }>((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: web.port, path, method,
      headers: {
        host: `127.0.0.1:${web.port}`,
        authorization: `Bearer ${web.token}`,
        origin: `http://127.0.0.1:${web.port}`,
        ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (chunk) => chunks.push(chunk))
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8")
        resolve({ status: res.statusCode ?? 0, json: text ? JSON.parse(text) as Record<string, unknown> : {} })
      })
    })
    req.on("error", reject)
    if (body) req.write(body)
    req.end()
  })
}

test("GET /api/settings and write-mode rules", async () => {
  const project = tmpProject()
  project.cli(["init", "."])
  const { startWeb } = await import("../src/web/server.ts")
  const readonly = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: false })
  try {
    const got = await request(readonly, "GET", "/api/settings")
    assert.equal(got.status, 200)
    assert.equal(typeof got.json.version, "string")
    assert.equal(typeof (got.json.models as { builder?: { model?: string } }).builder?.model, "string")
    assert.ok(got.json.versions)
    assert.equal((got.json.stop as { paused?: boolean }).paused, false)
    const denied = await request(readonly, "PUT", "/api/settings", JSON.stringify({ files: {}, changes: [] }))
    assert.equal(denied.status, 405)
    const paused = await request(readonly, "POST", "/api/settings/pause", JSON.stringify({ paused: true }))
    assert.equal(paused.status, 405)
  } finally { await readonly.close() }

  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true })
  try {
    const stale = await request(web, "PUT", "/api/settings", JSON.stringify({
      files: { ".board/config.yaml": "0".repeat(64) },
      changes: [{ key: "runner.max_concurrent", value: 2 }],
    }))
    assert.equal(stale.status, 409)
    assert.equal(stale.json.error, "settings_stale")
    assert.equal(stale.json.file, ".board/config.yaml")
    const saved = readSettings(project.dir)
    writeFileSync(join(project.dir, ".board/config.yaml"), readFileSync(join(project.dir, ".board/config.yaml"), "utf8"))
    const put = await request(web, "PUT", "/api/settings", JSON.stringify({
      files: { ".board/config.yaml": saved.version },
      changes: [{ key: "runner.max_concurrent", value: 2 }],
    }))
    assert.equal(put.status, 200)
    assert.equal(readSettings(project.dir).values["runner.max_concurrent"], 2)
    const log = readFileSync(project.log, "utf8")
    assert.match(log, /settings_saved/)
    const off = await request(web, "POST", "/api/settings/pause", JSON.stringify({ paused: true }))
    assert.equal(off.status, 200)
    assert.equal(existsSync(join(project.dir, ".board/runner.stop")), true)
  } finally { await web.close() }
})
