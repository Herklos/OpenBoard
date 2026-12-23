import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join, dirname, basename } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { execFile, spawnSync } from "node:child_process"
import { createServer } from "node:http"
import { init, applyPlan, checkInstall, InitError, journalCommit, missingIgnoreLines, pluginDrift } from "../src/install.ts"
import { planFix } from "../src/fix.ts"

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex")
const copyDist = (src: string, dest: string) => cpSync(src, dest, { recursive: true, filter: (source) => !basename(source).startsWith(".stage-") })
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
  const ig = readFileSync(join(dir, ".gitignore"), "utf8")
  assert.match(ig, /^\.board\/state\/$/m)
  assert.doesNotMatch(ig, /^dist$/m)
})

test("init twice changes nothing", () => {
  const dir = tmp()
  init(dir, opts())
  const files = tree(dir), hashes = files.map((f) => sha(dir + f))
  const r = init(dir, opts())
  assert.deepEqual(r.created.concat(r.updated), [])
  assert.deepEqual(tree(dir), files)
  assert.deepEqual(files.map((f) => sha(dir + f)), hashes)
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

test("a newer template replaces an untouched original only with force", () => {
  const dir = tmp()
  init(dir, opts())
  const t2 = tmp()
  cpSync(join(ROOT, "templates"), t2, { recursive: true })
  writeFileSync(join(t2, "opencode/agents/builder.md"), "new builder\n")
  const r = init(dir, { ...opts(), templates: t2 })
  assert.ok(r.skipped.some((s) => s.path === ".opencode/agents/builder.md" && /force/.test(s.reason)))
  assert.notEqual(readFileSync(join(dir, ".opencode/agents/builder.md"), "utf8"), "new builder\n")
  const r2 = init(dir, { ...opts(), templates: t2, force: true })
  assert.deepEqual(r2.updated, [".opencode/agents/builder.md"])
  assert.equal(readFileSync(join(dir, ".opencode/agents/builder.md"), "utf8"), "new builder\n")
  assert.equal(JSON.parse(readFileSync(join(dir, ".board/install.json"), "utf8")).files[".opencode/agents/builder.md"], sha(join(dir, ".opencode/agents/builder.md")))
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

test("a development checkout with its own plugin entry does not get the bundle as a second plugin", () => {
  const dir = tmp()
  mkdirSync(join(dir, ".opencode/plugins"), { recursive: true })
  writeFileSync(join(dir, ".opencode/plugins/board.ts"), "export {}\n")
  const r = init(dir, opts())
  assert.ok(!existsSync(join(dir, ".opencode/plugins/openboard.js")))
  assert.ok(r.skipped.some((s) => s.path === ".opencode/plugins/openboard.js"))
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

test("checkInstall reports missing and modified files", () => {
  const dir = tmp()
  assert.equal(checkInstall(dir), undefined)
  init(dir, opts())
  assert.ok(checkInstall(dir)!.every((c) => c.state === "ok"))
  writeFileSync(join(dir, ".opencode/agents/owner.md"), "x")
  rmSync(join(dir, ".board/config.yaml"))
  const s = Object.fromEntries(checkInstall(dir)!.map((c) => [c.path, c.state]))
  assert.equal(s[".opencode/agents/owner.md"], "modified")
  assert.equal(s[".board/config.yaml"], "missing")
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

test("pluginDrift is undefined when install matches the CLI package", () => {
  const dir = tmp()
  init(dir, opts())
  const plugin = readFileSync(opts().plugin)
  assert.equal(pluginDrift(dir, { version: "0.0.1", plugin }), undefined)
})

test("pluginDrift reports a version mismatch and a plugin hash mismatch", () => {
  const dir = tmp()
  init(dir, opts())
  const plugin = readFileSync(opts().plugin)
  const version = pluginDrift(dir, { version: "9.9.9", plugin })
  assert.ok(version)
  assert.equal(version.installed, "0.0.1")
  assert.equal(version.current, "9.9.9")
  assert.match(version.reason, /version/i)
  const other = Buffer.from("// other plugin\n")
  const hash = pluginDrift(dir, { version: "0.0.1", plugin: other })
  assert.ok(hash)
  assert.equal(hash.installed, "0.0.1")
  assert.equal(hash.current, "0.0.1")
  assert.match(hash.reason, /hash|plugin/i)
})

test("the journal is ignored unless journal.commit is on, and the ignore set pins local versus shared paths", async () => {
  const dir = tmp()
  spawnSync("git", ["init", "-q"], { cwd: dir })
  init(dir, opts())
  const ignored = (path: string) => spawnSync("git", ["check-ignore", "-q", "--", path], { cwd: dir }).status === 0
  const local = [".board/state/up-serve.json", ".board/state/login-refreshed.json", ".board/records/S-1.md", ".board/BOARD.md", ".board/log/events.ndjson", ".board/log/.lock", ".board/log/events.ndjson.tmp", ".board/runner.stop", ".board/inbox/x.json", ".board/chat/x.json", ".board/.domain-ab12/config.yaml", ".board/config.yaml.bak-0.7.3", ".board/domains/projects.yaml.bak-1", ".gitignore.bak-0.7.3"]
  const shared = [".board/config.yaml", ".board/install.json", ".board/domains/engineering.yaml", ".board/domains/installed.json", ".board/workflows/coding-task.yaml", ".opencode/agents/planner.md", ".opencode/plugins/openboard.js"]
  assert.deepEqual(local.filter((p) => !ignored(p)), [])
  assert.deepEqual(shared.filter(ignored), [])
  const text = readFileSync(join(dir, ".gitignore"), "utf8")
  assert.equal(missingIgnoreLines(text).length, 0)
  assert.deepEqual(missingIgnoreLines("", { journal: true }).filter((l) => l.startsWith(".board/log")), [".board/log/*.tmp", ".board/log/.lock"])
  assert.deepEqual(missingIgnoreLines("", {}).filter((l) => l.startsWith(".board/log")), [".board/log/"])
  assert.equal(journalCommit(dir), false)
  writeFileSync(join(dir, ".board/config.yaml"), "journal:\n  commit: true\n")
  assert.equal(journalCommit(dir), true)
  init(dir, opts())
  assert.equal(ignored(".board/log/events.ndjson"), false)
  assert.equal(ignored(".board/log/.lock"), true)
  assert.equal(ignored(".board/log/events.ndjson.tmp"), true)
  mkdirSync(join(dir, ".board/log"), { recursive: true })
  writeFileSync(join(dir, ".board/log/events.ndjson"), "")
  assert.equal(spawnSync("git", ["add", "--", ".board/log/events.ndjson"], { cwd: dir }).status, 0)

  const fixed = tmp()
  spawnSync("git", ["init", "-q"], { cwd: fixed })
  init(fixed, opts())
  writeFileSync(join(fixed, ".board/config.yaml"), "journal:\n  commit: true\n")
  const repair = planFix(fixed, { templates: opts().templates, plugin: opts().plugin, version: opts().version })
  applyPlan(fixed, repair.plan)
  const ignoredAfterFix = (path: string) => spawnSync("git", ["check-ignore", "-q", "--", path], { cwd: fixed }).status === 0
  assert.equal(ignoredAfterFix(".board/log/events.ndjson"), false)
  assert.equal(ignoredAfterFix(".board/log/.lock"), true)
  mkdirSync(join(fixed, ".board/log"), { recursive: true })
  writeFileSync(join(fixed, ".board/log/events.ndjson"), "")
  assert.equal(spawnSync("git", ["add", "--", ".board/log/events.ndjson"], { cwd: fixed }).status, 0)

  const anchored = tmp()
  spawnSync("git", ["init", "-q"], { cwd: anchored })
  init(anchored, opts())
  writeFileSync(join(anchored, ".board/config.yaml"), "journal:\n  commit: true\n")
  writeFileSync(join(anchored, ".gitignore"), readFileSync(join(anchored, ".gitignore"), "utf8").replaceAll(".board/log/", "/.board/log/"))
  init(anchored, opts())
  mkdirSync(join(anchored, ".board/log"), { recursive: true })
  writeFileSync(join(anchored, ".board/log/events.ndjson"), "")
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".board/log/events.ndjson"], { cwd: anchored }).status === 0, false)
  assert.equal(spawnSync("git", ["add", "--", ".board/log/events.ndjson"], { cwd: anchored }).status, 0)
  const anchoredFix = tmp()
  spawnSync("git", ["init", "-q"], { cwd: anchoredFix })
  init(anchoredFix, opts())
  writeFileSync(join(anchoredFix, ".board/config.yaml"), "journal:\n  commit: true\n")
  writeFileSync(join(anchoredFix, ".gitignore"), readFileSync(join(anchoredFix, ".gitignore"), "utf8").replaceAll(".board/log/", "/.board/log/"))
  const anchoredRepair = planFix(anchoredFix, { templates: opts().templates, plugin: opts().plugin, version: opts().version })
  applyPlan(anchoredFix, anchoredRepair.plan)
  mkdirSync(join(anchoredFix, ".board/log"), { recursive: true })
  writeFileSync(join(anchoredFix, ".board/log/events.ndjson"), "")
  assert.equal(spawnSync("git", ["add", "--", ".board/log/events.ndjson"], { cwd: anchoredFix }).status, 0)
})

test("copying a built dist skips .stage-* so a release build can remove that directory mid-copy", () => {
  const src = tmp()
  writeFileSync(join(src, "plugin.js"), "plugin")
  mkdirSync(join(src, ".stage-dead"))
  writeFileSync(join(src, ".stage-dead", "cli.js"), "partial")
  const dest = join(tmp(), "dist")
  copyDist(src, dest)
  assert.equal(existsSync(join(dest, "plugin.js")), true)
  assert.equal(existsSync(join(dest, ".stage-dead")), false)
})

test("install.sh notes a node under /.nvm/ and stays quiet for a node that is not a shell-init manager", async () => {
  const version = "0.9.0"
  const out = tmp()
  const stage = tmp()
  const top = join(stage, `openboard-${version}`)
  mkdirSync(top)
  copyDist(built(), join(top, "dist"))
  for (const p of ["bin", "templates", "docs", "LICENSE", "README.md", "CHANGELOG.md"]) cpSync(join(ROOT, p), join(top, p), { recursive: true })
  writeFileSync(join(top, "package.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")), version }))
  const name = `openboard-${version}.tar.gz`
  spawnSync("tar", ["-czf", join(out, name), "-C", stage, `openboard-${version}`], { stdio: "pipe" })
  const digest = createHash("sha256").update(readFileSync(join(out, name))).digest("hex")
  writeFileSync(join(out, "SHA256SUMS"), `${digest}  ${name}\n`)
  const server = createServer((req, res) => {
    const file = req.url?.endsWith(name) ? join(out, name) : req.url?.endsWith("SHA256SUMS") ? join(out, "SHA256SUMS") : ""
    if (!file) { res.writeHead(404).end(); return }
    res.writeHead(200).end(readFileSync(file))
  })
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const run = (path: string) => new Promise<{ code: number; err: string; out: string }>((ok, fail) => {
    const home = tmp()
    const prefix = join(tmp(), "prefix")
    execFile("bash", [join(ROOT, "install.sh"), "install", "--prefix", prefix], {
      env: { PATH: path, HOME: home, OPENBOARD_RELEASE_BASE: base },
      encoding: "utf8",
    }, (error, stdout, stderr) => {
      if (error && typeof (error as { code?: number }).code !== "number") fail(error)
      else ok({ code: error ? ((error as { code?: number }).code ?? 1) : 0, err: stderr, out: stdout })
    })
  })
  try {
    const nvmBin = join(tmp(), ".nvm", "versions", "node", "v22.18.0", "bin")
    mkdirSync(nvmBin, { recursive: true })
    symlinkSync(process.execPath, join(nvmBin, "node"))
    const warned = await run(`${nvmBin}:${process.env.PATH}`)
    assert.equal(warned.code, 0, warned.err)
    assert.match(warned.out, /Installed openboard/)
    const resolved = join(nvmBin, "node")
    assert.match(warned.err, new RegExp(`node comes from nvm \\(${resolved}\\): programs started without your shell profile will not find it\\. Fix: ln -s ${process.execPath} ~/.local/bin/node, or add ${dirname(resolved)} to PATH for those programs\\.`))
    const plainBin = join(tmp(), "bin")
    mkdirSync(plainBin)
    symlinkSync(process.execPath, join(plainBin, "node"))
    const plain = await run(`${plainBin}:${process.env.PATH}`)
    assert.equal(plain.code, 0, plain.err)
    assert.match(plain.out, /Installed openboard/)
    assert.doesNotMatch(plain.err, /node comes from/)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})
