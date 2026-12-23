import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { confineReadEffect, enforceReadTools, opencodeDirs, pathAllowed, readConfinementLine, readToolAllow, sandboxUsable, worktreeReadPermissions, type ReadProbe } from "../src/sandbox.ts"

const roles = ["builder", "reviewer", "planner"] as const
const tools = ["read", "grep", "glob"] as const

function spy(): { fs: ReadProbe; reads: string[]; dirs: string[] } {
  const reads: string[] = []
  const dirs: string[] = []
  return {
    reads, dirs,
    fs: {
      lstat: (path) => lstatSync(path),
      realpath: (path) => realpathSync(path),
      readlink: (path) => readlinkSync(path),
      readdir: (path) => { dirs.push(path); return readdirSync(path) },
      readFile: (path) => { reads.push(path); return readFileSync(path, "utf8") },
    },
  }
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ob-read-"))
  const outside = mkdtempSync(join(tmpdir(), "ob-out-"))
  mkdirSync(join(root, "sub"))
  writeFileSync(join(root, "inside.txt"), "inside")
  writeFileSync(join(root, "sub", "ok.txt"), "needle")
  writeFileSync(join(outside, "secret.txt"), "SECRET")
  mkdirSync(join(outside, "dir"))
  writeFileSync(join(outside, "dir", "nested.txt"), "NESTED")
  symlinkSync(join(outside, "secret.txt"), join(root, "link"))
  symlinkSync(outside, join(root, "dirlink"))
  symlinkSync(outside, join(root, "sub", "escape"))
  return { root, outside }
}

function input(tool: string, path: string): Record<string, string> {
  if (tool === "read") return { path }
  if (tool === "grep") return { pattern: "SECRET", path }
  return { pattern: "**/*", path }
}

test("read, grep and glob refuse outside paths before reading them, and allow inside paths", () => {
  const { root, outside } = fixture()
  const scope = readConfinementLine("on", root)
  try {
    for (const role of roles) {
      for (const tool of tools) {
        const direct = spy()
        assert.throws(() => enforceReadTools({ sandbox: "on", role, tool, root, input: input(tool, join(outside, "secret.txt")), fs: direct.fs }), new RegExp(realpathSync(root).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
        assert.equal(direct.reads.length, 0, `${role} ${tool} read the outside file`)
        assert.ok(!direct.dirs.some((p) => p === outside || p.startsWith(outside + sep)), `${role} ${tool} listed the outside directory`)

        const via = spy()
        const link = tool === "read" ? join(root, "link") : join(root, "dirlink")
        assert.throws(() => enforceReadTools({ sandbox: "on", role, tool, root, input: input(tool, link), fs: via.fs }), (err: unknown) => err instanceof Error && err.message === scope)
        assert.equal(via.reads.length, 0, `${role} ${tool} read through a symlink`)
        assert.ok(!via.dirs.some((p) => p === outside || p.startsWith(outside + sep)), `${role} ${tool} listed through a symlink`)

        const inside = spy()
        const ok = tool === "read" ? join(root, "inside.txt") : join(root, "sub")
        // sub/ holds ok.txt only when we point at a tree without the escape link. Use a clean file for read, and a path that does not walk the escape for search.
        if (tool === "read") {
          assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role, tool, root, input: { path: ok }, fs: inside.fs }))
          assert.equal(inside.reads.length, 0)
          assert.equal(readFileSync(ok, "utf8"), "inside")
        }
      }
    }
    const clean = mkdtempSync(join(tmpdir(), "ob-clean-"))
    try {
      writeFileSync(join(clean, "inside.txt"), "inside")
      for (const tool of ["grep", "glob"] as const) {
        const access = spy()
        assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role: "builder", tool, root: clean, input: tool === "grep" ? { pattern: "inside", path: clean } : { pattern: "**/*", path: clean }, fs: access.fs }))
        assert.equal(access.reads.length, 0)
        assert.ok(access.dirs.includes(realpathSync(clean)))
        assert.equal(readFileSync(join(clean, "inside.txt"), "utf8"), "inside")
      }
    } finally { rmSync(clean, { recursive: true, force: true }) }
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test("search traversal refuses an in-project symlink that resolves outside before listing or reading it", () => {
  const { root, outside } = fixture()
  try {
    for (const tool of ["grep", "glob"] as const) {
      const access = spy()
      assert.throws(
        () => enforceReadTools({ sandbox: "on", role: "reviewer", tool, root, input: tool === "grep" ? { pattern: "NESTED" } : { pattern: "**/*" }, fs: access.fs }),
        (err: unknown) => err instanceof Error && err.message === readConfinementLine("on", root, [], access.fs),
      )
      assert.equal(access.reads.length, 0)
      assert.ok(!access.dirs.some((p) => p === outside || p.startsWith(outside + sep)))
    }
    const file = spy()
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "planner", tool: "read", root, input: { filePath: "sub/escape" }, fs: file.fs }))
    assert.equal(file.reads.length, 0)
    assert.ok(!file.dirs.some((p) => p === outside || p.startsWith(outside + sep)))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test("an explicit allow list permits that outside path and still refuses any other", () => {
  const { root, outside } = fixture()
  const other = mkdtempSync(join(tmpdir(), "ob-other-"))
  writeFileSync(join(other, "nope.txt"), "NOPE")
  const allow = [outside]
  try {
    const permitted = spy()
    assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root, input: { path: join(outside, "secret.txt") }, allow, fs: permitted.fs }))
    assert.equal(permitted.reads.length, 0)
    assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "SECRET")
    const walked = spy()
    assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role: "planner", tool: "glob", root, input: { pattern: "**/*", path: outside }, allow, fs: walked.fs }))
    assert.ok(walked.dirs.includes(realpathSync(outside)))
    const refused = spy()
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "reviewer", tool: "grep", root, input: { pattern: "NOPE", path: other }, allow, fs: refused.fs }), (err: unknown) => err instanceof Error && err.message.includes(realpathSync(root)) && err.message.includes(realpathSync(outside)))
    assert.equal(refused.reads.length, 0)
    assert.equal(readConfinementLine("on", root, allow).includes(realpathSync(outside)), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test("confinement does not override an existing deny, and is off for other roles and when the sandbox is not on", () => {
  assert.equal(confineReadEffect("deny", false), "deny")
  assert.equal(confineReadEffect("deny", true), "deny")
  assert.equal(confineReadEffect("allow", false), "allow")
  assert.equal(confineReadEffect("allow", true), "deny")
  assert.equal(confineReadEffect("ask", false), "ask")
  assert.deepEqual(readToolAllow(), [])
  assert.match(readConfinementLine("off", "/proj"), /not confined \(sandbox off\)/)
  assert.match(readConfinementLine("unavailable", "/proj"), /not confined \(sandbox unavailable\)/)
  assert.doesNotMatch(readConfinementLine("off", "/proj"), /confined to/)
  const { root, outside } = fixture()
  try {
    assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role: "owner", tool: "read", root, input: { path: join(outside, "secret.txt") } }))
    assert.doesNotThrow(() => enforceReadTools({ sandbox: "off", role: "builder", tool: "grep", root, input: { pattern: "SECRET", path: outside } }))
    assert.doesNotThrow(() => enforceReadTools({ sandbox: "unavailable", role: "planner", tool: "glob", root, input: { pattern: join(outside, "**") } }))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test("doctor prints the same confinement line, and does not claim confinement when the sandbox is off", () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-doctor-"))
  const cli = new URL("../src/main.ts", import.meta.url).pathname
  const run = (env: Record<string, string>) => {
    const r = spawnSync(process.execPath, [cli, "doctor"], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } })
    return (r.stdout ?? "") + (r.stderr ?? "")
  }
  try {
    const off = run({ OPENBOARD_UNSAFE_NO_SANDBOX: "1" })
    const offLine = readConfinementLine("off", dir, readToolAllow())
    assert.equal(off.split("\n").filter((line) => line.includes("read, grep and glob")).length, 1, off)
    assert.ok(off.includes(offLine), off)
    assert.doesNotMatch(off, /read, grep and glob are confined to/)
    if (!sandboxUsable()) {
      const unavailable = run({})
      const unavailableLine = readConfinementLine("unavailable", dir, readToolAllow())
      assert.equal(unavailable.split("\n").filter((line) => line.includes("read, grep and glob")).length, 1, unavailable)
      assert.ok(unavailable.includes(unavailableLine), unavailable)
      assert.doesNotMatch(unavailable, /read, grep and glob are confined to/)
      return
    }
    const on = run({})
    const onLine = readConfinementLine("on", dir, readToolAllow(dir))
    assert.match(onLine, /may also open opencode's saved shell output files \(shell\/<id>\/\*\.out under opencode's data directory\)/)
    assert.equal(on.split("\n").filter((line) => line.includes("read, grep and glob")).length, 1, on)
    assert.ok(on.includes(onLine), on)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("a worktree session may read, grep and glob only inside its own worktree", () => {
  const dir = "/repo.worktrees/T-1"
  const rules = worktreeReadPermissions(dir)
  const covers = (action: string, resource: string) => rules.some((rule) => rule.effect === "allow" && rule.action === action && rule.resource === resource)
  for (const action of ["read", "grep", "glob", "external_directory"]) {
    assert.equal(covers(action, dir), true, action)
    assert.equal(covers(action, `${dir}/*`), true, action)
    assert.equal(covers(action, `${dir}/**`), true, action)
  }
  assert.equal(rules.every((rule) => rule.effect === "allow" && ["read", "grep", "glob", "edit", "external_directory"].includes(rule.action)), true)
  assert.equal(covers("edit", dir), true)
  assert.equal(rules.every((rule) => rule.resource === dir || rule.resource.startsWith(`${dir}/`)), true)
  assert.equal(worktreeReadPermissions(`${dir}/`).some((rule) => rule.resource.endsWith("//") || rule.resource.endsWith("//**")), false)
})

test("read tools may open a saved opencode shell output and nothing else in the data directory", () => {
  const root = mkdtempSync(join(tmpdir(), "ob-read-proj-"))
  const xdg = mkdtempSync(join(tmpdir(), "ob-read-xdg-"))
  const data = opencodeDirs({ HOME: root, XDG_DATA_HOME: xdg })[1]!
  const out = join(data, "shell", "x", "sh_1.out")
  const auth = join(data, "auth.json")
  const leak = join(data, "shell", "leak.out")
  const prev = process.env.XDG_DATA_HOME
  process.env.XDG_DATA_HOME = xdg
  try {
    mkdirSync(join(data, "shell", "x"), { recursive: true })
    writeFileSync(out, "stdout")
    writeFileSync(auth, "secret")
    symlinkSync(auth, leak)
    const allow = (path: string) => pathAllowed(root, path)
    assert.equal(allow(out), true)
    assert.equal(allow(auth), false)
    assert.equal(allow(join(data, "shell", "..", "auth.json")), false)
    assert.equal(allow(leak), false)
    assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root, input: { path: out } }))
    for (const tool of ["grep", "glob"] as const) {
      assert.doesNotThrow(() => enforceReadTools({ sandbox: "on", role: "builder", tool, root, input: input(tool, out) }))
    }
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root, input: { path: auth } }))
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root, input: { path: join(data, "shell", "..", "auth.json") } }))
    assert.throws(() => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root, input: { path: leak } }))
  } finally {
    if (prev === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = prev
    rmSync(root, { recursive: true, force: true })
    rmSync(xdg, { recursive: true, force: true })
  }
})
