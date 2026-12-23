import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { spawnSync } from "node:child_process"
import { init, applyPlan, InitError, journalCommit, missingIgnoreLines, pluginDrift } from "../src/install.ts"
import { planFix } from "../src/fix.ts"

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex")
const opts = () => ({ templates: join(ROOT, "templates"), plugin: join(built(), "plugin.js"), version: "0.0.1" })
const tree = (d: string): string[] => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(d.length)).sort()
const code = (f: () => unknown) => {
  try { f() } catch (e) { return (e as InitError).code }
  return "no_error"
}

test("init installs the templates, the plugin bundle and install.json with a SHA-256 per file", () => {
  const dir = tmp()
  const r = init(dir, opts())
  assert.ok(existsSync(join(dir, ".opencode/plugins/openboard.js")))
  assert.ok(existsSync(join(dir, ".opencode/agents/builder.md")))
  assert.ok(existsSync(join(dir, ".board/config.yaml")))
  assert.match(readFileSync(join(dir, ".board/config.yaml"), "utf8"), /^runner:\n  enabled: true$/m)
  assert.ok(existsSync(join(dir, ".board/workflows/coding-task.yaml")))
  assert.ok(!existsSync(join(dir, ".board/log")))
  const inst = JSON.parse(readFileSync(join(dir, ".board/install.json"), "utf8"))
  assert.equal(inst.version, "0.0.1")
  assert.ok(Object.keys(inst.files).includes(".opencode/plugins/openboard.js"))
  for (const [p, h] of Object.entries(inst.files)) assert.equal(sha(join(dir, p)), h, p)
  assert.equal(r.created.length, Object.keys(inst.files).length)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, ".board/domains/installed.json"), "utf8")).domains), ["engineering", "general"])
  assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^\.board\/state\/$/m)
})

test("a file the person changed is never overwritten, not even with force; a file that is not ours is left alone", () => {
  const dir = tmp()
  init(dir, opts())
  const mine = join(dir, ".opencode/agents/builder.md")
  writeFileSync(mine, "my own builder\n")
  const r = init(dir, { ...opts(), force: true })
  assert.equal(readFileSync(mine, "utf8"), "my own builder\n")
  assert.ok(r.skipped.some((s) => s.path === ".opencode/agents/builder.md" && /modified/.test(s.reason)))
  const dir2 = tmp()
  mkdirSync(join(dir2, ".board"), { recursive: true })
  writeFileSync(join(dir2, ".board/config.yaml"), "lease_minutes: 1\n")
  const kept = init(dir2, opts())
  assert.equal(readFileSync(join(dir2, ".board/config.yaml"), "utf8"), "lease_minutes: 1\n")
  assert.ok(kept.skipped.some((s) => s.path === ".board/config.yaml" && /--force/.test(s.reason)))
  const r2 = init(dir2, { ...opts(), force: true })
  assert.equal(readFileSync(join(dir2, ".board/config.yaml"), "utf8"), "lease_minutes: 1\n")
  assert.ok(r2.skipped.some((s) => s.path === ".board/config.yaml" && /not installed by OpenBoard/.test(s.reason)))
  assert.ok(!r2.updated.includes(".board/config.yaml"))
})

test("an existing .gitignore keeps its lines and gets the missing ones", () => {
  const dir = tmp()
  writeFileSync(join(dir, ".gitignore"), "node_modules\ndist")
  init(dir, opts())
  assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), "node_modules\ndist\n.board/state/\n.board/records/\n.board/BOARD.md\n.board/log/\n.board/runner.stop\n.board/inbox/\n.board/chat/\n.board/attachments/\n.board/cache/\n.board/.domain-*/\n.board/**/*.bak-*\n.gitignore.bak-*\n")
  const slash = tmp()
  writeFileSync(join(slash, ".gitignore"), "dist/\n.board/state/\n.board/records/\n.board/BOARD.md\n.board/log/\n.board/runner.stop\n.board/inbox/\n.board/chat/\n.board/attachments/\n.board/cache/\n.board/.domain-*/\n.board/**/*.bak-*\n.gitignore.bak-*\n")
  assert.equal(init(slash, opts()).gitignore, "unchanged")
})

test("init creates a missing directory and refuses a path that is not a directory", () => {
  const dir = join(tmp(), "new-board")
  assert.equal(existsSync(dir), false)
  init(dir, opts())
  assert.ok(existsSync(join(dir, ".board/config.yaml")))
  const file = join(tmp(), "notdir")
  writeFileSync(file, "x")
  assert.equal(code(() => init(file, opts())), "not_a_directory")
})

test("refusals: inside node_modules, journal of another format", () => {
  const nm = join(tmp(), "node_modules", "pkg")
  mkdirSync(nm, { recursive: true })
  assert.equal(code(() => init(nm, opts())), "inside_node_modules")
  const dir = tmp()
  init(dir, opts())
  mkdirSync(join(dir, ".board/log"), { recursive: true })
  writeFileSync(join(dir, ".board/log/events.ndjson"), "")
  const p = join(dir, ".board/install.json")
  writeFileSync(p, readFileSync(p, "utf8").replace(/"logFormat": *\d+/, '"logFormat": 99'))
  assert.equal(code(() => init(dir, opts())), "log_format")
})

test("a failure half way leaves nothing behind", () => {
  const dir = tmp()
  mkdirSync(join(dir, "keep"))
  writeFileSync(join(dir, "keep/a"), "a")
  let total = 0
  init(tmp(), { ...opts(), write: (p, d) => { total++; writeFileSync(p, d) } })
  for (const n of [1, 5, 11, total - 1, total]) {
    let calls = 0
    const write = (p: string, d: string | Buffer) => { if (++calls === n) throw new Error("disk full"); writeFileSync(p, d) }
    assert.throws(() => init(dir, { ...opts(), write }), /disk full/)
    assert.deepEqual(tree(dir), ["/keep/a"], `after failing write ${n}`)
  }
  const ok = tmp()
  init(ok, opts())
  assert.ok(!tree(ok).some((f) => f.includes(".tmp")))
})

test("openboard init through the CLI prints a summary and the sandbox reminder", () => {
  const p = tmpProject()
  const r = p.cli(["init", p.dir])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /created/)
  assert.match(r.out, /bubblewrap|bwrap/)
  assert.match(r.out, /opencode/)
  const made = p.cli(["init", join(p.dir, "absent")])
  assert.equal(made.code, 0, made.out)
  assert.match(made.out, /created /)
  writeFileSync(join(p.dir, "notafile"), "x")
  assert.equal(p.cli(["init", join(p.dir, "notafile")]).code, 1)
})

test("pluginDrift reports a version mismatch and a plugin hash mismatch, and is undefined when matched", () => {
  const dir = tmp()
  init(dir, opts())
  const plugin = readFileSync(opts().plugin)
  assert.equal(pluginDrift(dir, { version: "0.0.1", plugin }), undefined)
  const version = pluginDrift(dir, { version: "9.9.9", plugin })
  assert.ok(version)
  assert.equal(version.installed, "0.0.1")
  assert.equal(version.current, "9.9.9")
  assert.match(version.reason, /version/i)
  const hash = pluginDrift(dir, { version: "0.0.1", plugin: Buffer.from("// other plugin\n") })
  assert.ok(hash)
  assert.match(hash.reason, /hash|plugin/i)
})

test("the journal is ignored unless journal.commit is on, and the ignore set pins local versus shared paths", () => {
  const dir = tmp()
  spawnSync("git", ["init", "-q"], { cwd: dir })
  init(dir, opts())
  const ignored = (path: string) => spawnSync("git", ["check-ignore", "-q", "--", path], { cwd: dir }).status === 0
  const local = [".board/state/up-serve.json", ".board/records/S-1.md", ".board/BOARD.md", ".board/log/events.ndjson", ".board/log/.lock", ".board/inbox/x.json", ".board/config.yaml.bak-0.7.3", ".gitignore.bak-0.7.3"]
  const shared = [".board/config.yaml", ".board/install.json", ".board/domains/engineering.yaml", ".board/domains/installed.json", ".board/workflows/coding-task.yaml", ".opencode/agents/planner.md", ".opencode/plugins/openboard.js"]
  assert.deepEqual(local.filter((p) => !ignored(p)), [])
  assert.deepEqual(shared.filter(ignored), [])
  assert.equal(missingIgnoreLines(readFileSync(join(dir, ".gitignore"), "utf8")).length, 0)
  assert.deepEqual(missingIgnoreLines("", { journal: true }).filter((l) => l.startsWith(".board/log")), [".board/log/*.tmp", ".board/log/.lock"])
  assert.deepEqual(missingIgnoreLines("", {}).filter((l) => l.startsWith(".board/log")), [".board/log/"])
  assert.equal(journalCommit(dir), false)
  writeFileSync(join(dir, ".board/config.yaml"), "journal:\n  commit: true\n")
  assert.equal(journalCommit(dir), true)
  init(dir, opts())
  assert.equal(ignored(".board/log/events.ndjson"), false)
  assert.equal(ignored(".board/log/.lock"), true)
  mkdirSync(join(dir, ".board/log"), { recursive: true })
  writeFileSync(join(dir, ".board/log/events.ndjson"), "")
  assert.equal(spawnSync("git", ["add", "--", ".board/log/events.ndjson"], { cwd: dir }).status, 0)
  const fixed = tmp()
  spawnSync("git", ["init", "-q"], { cwd: fixed })
  init(fixed, opts())
  writeFileSync(join(fixed, ".board/config.yaml"), "journal:\n  commit: true\n")
  applyPlan(fixed, planFix(fixed, { templates: opts().templates, plugin: opts().plugin, version: opts().version }).plan)
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".board/log/events.ndjson"], { cwd: fixed }).status === 0, false)
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".board/log/.lock"], { cwd: fixed }).status === 0, true)
})
