import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { opencodeDirs, protectedPaths, sandboxUsable, seatbeltProfile, shellEffect, wrapShell, writesProtected, type Rule } from "../src/sandbox.ts"
import { tmp, tmpBoard } from "./helpers.ts"

const r = (resource: string, effect: Rule["effect"]): Rule => ({ action: "shell", resource, effect })
const rules: Rule[] = [{ action: "*", resource: "*", effect: "allow" }, { action: "read", resource: "*.env", effect: "ask" }, r("*", "ask"), r("git status *", "allow"), r("git diff *", "allow"), r("git push *", "deny")]

test("shell rules are evaluated on the command the agent wrote, last match wins", () => {
  assert.equal(shellEffect(rules, "git status"), "allow")
  assert.equal(shellEffect(rules, "git status --short"), "allow")
  assert.equal(shellEffect(rules, "ls"), "ask")
  assert.equal(shellEffect(rules, "git status && git diff"), "allow")
  assert.equal(shellEffect(rules, "git status && ls"), "ask")
  assert.equal(shellEffect([], "git status"), "ask")
})

test("a deny on any part of a compound command wins; substitution and redirection are never allowed here", () => {
  assert.equal(shellEffect(rules, "git status && git push origin main"), "deny")
  assert.equal(shellEffect(rules, "git status; git push"), "deny")
  assert.equal(shellEffect(rules, "git status $(rm -rf x)"), undefined)
  assert.equal(shellEffect(rules, "git status > .board/log"), undefined)
  assert.equal(shellEffect(rules, "git status & sleep 9"), undefined)
})

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`
const unquote = (quoted: string) => {
  assert.equal(quoted[0], "'")
  assert.equal(quoted.at(-1), "'")
  return quoted.slice(1, -1).replaceAll("'\\''", "'")
}

test("the wrapped command drops OPENCODE and OPENCODE_* before the user command", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-env-"))
  mkdirSync(join(dir, ".board"))
  const shells = ["/bin/bash", "/bin/sh", "/bin/dash", "/bin/zsh", "/opt/homebrew/bin/fish"].filter((p) => existsSync(p))
  assert.ok(shells.includes("/bin/bash") && shells.includes("/bin/sh"))
  for (const shell of shells) {
    const command = "env"
    const wrapped = wrapShell(command, shell, [join(dir, ".board")])
    const body = unquote(wrapped.slice("exec /bin/sh -c ".length))
    assert.ok(body.startsWith("eval $(env | sed"), shell)
    assert.ok(body.endsWith(`-c ${quote(command)}`), `${shell} -c is not exactly the agent command: ${body}`)
    assert.equal((body.match(/-c /g) ?? []).length, 1, shell)
    const r = spawnSync("bash", ["-c", wrapped], {
      cwd: dir, encoding: "utf8",
      env: { ...process.env, OPENCODE: "bare", OPENCODE_SERVER_PASSWORD: "hunter2-secret", OPENCODE_SESSION_ID: "sess", HOME: dir },
    })
    assert.equal(r.status, 0, `${shell}\n${r.stderr}`)
    assert.doesNotMatch(r.stdout, /OPENCODE/, shell)
    assert.doesNotMatch(r.stdout, /hunter2-secret/, shell)
  }
})

test("the wrapper makes the protected paths read-only, drops the PID namespace and quotes the command", () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-"))
  mkdirSync(join(dir, ".board"))
  const cmd = wrapShell("echo 'hi' > x", "/bin/bash", [join(dir, ".board"), join(dir, "absent")], "linux")
  assert.match(cmd, /^exec \/bin\/sh -c /)
  const body = unquote(cmd.slice("exec /bin/sh -c ".length))
  assert.match(body, new RegExp(`^eval \\$\\(env \\| sed.*exec bwrap --dev-bind / / --ro-bind '${dir}/.board' '${dir}/.board' --unshare-pid --die-with-parent -- `))
  assert.ok(body.endsWith(`'/bin/bash' -c ${quote("echo 'hi' > x")}`))
  assert.ok(!body.includes("absent"))
})

test("opencode dirs ignore empty and relative XDG paths and use absolute overrides", () => {
  const home = tmp()
  const env = { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "relative/dir" }
  const dirs = opencodeDirs(env)
  assert.deepEqual(dirs, [join(home, ".config/opencode"), join(home, ".local/share/opencode"), join(home, ".local/state/opencode")])
  assert.ok(dirs.every(isAbsolute))
  assert.equal(opencodeDirs({ ...env, XDG_CONFIG_HOME: join(home, "custom") })[0], join(home, "custom/opencode"))
})

test("protected paths cover the board, opencode project files and opencode's own dirs", () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-"))
  const p = protectedPaths(dir, { HOME: dir })
  for (const want of [".board", ".opencode", "opencode.jsonc", ".config/opencode", ".local/share/opencode", ".local/state/opencode"]) assert.ok(p.some((x) => x === join(dir, want)), want)
})

test("file tools may not write protected paths, however the path is spelled", () => {
  const root = "/p"
  const g = ["/p/.board", "/p/.opencode", "/p/opencode.jsonc"]
  const w = (tool: string, input: unknown) => writesProtected(root, g, tool, input)
  assert.equal(w("edit", { path: ".board/log/events.ndjson" }), true)
  assert.equal(w("write", { path: "/p/.opencode/plugins/board.ts" }), true)
  assert.equal(w("write", { path: "a/../.opencode/x" }), true)
  assert.equal(w("write", { path: "opencode.jsonc" }), true)
  assert.equal(w("apply_patch", { patchText: "*** Begin Patch\n*** Update File: .board/config.yaml\n" }), true)
  assert.equal(w("write", { path: "src/a.ts", content: "mentions .board/ and .opencode/ in prose" }), false)
  assert.equal(w("read", { path: ".board/config.yaml" }), false)
})

test("note events are in the log, change no record and survive a replay", () => {
  const t = tmpBoard()
  const s = t.board.file({ kind: "spec_row", title: "x" }, "planner")
  t.board.note("sandbox_disabled", { reason: "OPENBOARD_UNSAFE_NO_SANDBOX=1" })
  t.board.close()
  assert.equal(t.reopen().get(s.id).run.phase, "queued")
})

test("sweep returns the records whose lease ran out", () => {
  let now = new Date("2026-12-09T10:00:00Z")
  const t = tmpBoard(() => now)
  const s = t.board.file({ kind: "spec_row", title: "x" }, "planner")
  t.board.claim("planner", { session: "p", model: "openai/gpt-6.2-sol", agent: "planner" })
  assert.deepEqual(t.board.sweep(), [])
  now = new Date("2026-12-09T11:00:00Z")
  assert.deepEqual(t.board.sweep(), [s.id])
})

test("the installed plugin file is inside the protected paths, for file tools and for the shell", async () => {
  const { tmp, built } = await import("./helpers.ts")
  const { init } = await import("../src/install.ts")
  const { readFileSync } = await import("node:fs")
  const { spawnSync } = await import("node:child_process")
  const { join } = await import("node:path")
  const dir = tmp()
  init(dir, { templates: join(import.meta.dirname, "../templates"), plugin: join(built(), "plugin.js"), version: "0.0.1" })
  const guarded = protectedPaths(dir, { HOME: tmp() })
  const plugin = ".opencode/plugins/openboard.js"
  assert.equal(writesProtected(dir, guarded, "write", { path: plugin }), true)
  assert.equal(writesProtected(dir, guarded, "edit", { filePath: join(dir, plugin) }), true)
  if (process.platform !== "linux" || !sandboxUsable()) return
  const before = readFileSync(join(dir, plugin))
  const r = spawnSync("bash", ["-c", wrapShell(`echo tampered > ${plugin}; rm -f ${plugin}; echo x > .opencode/plugins/evil.js`, "/bin/bash", guarded)], { cwd: dir, encoding: "utf8" })
  assert.match(r.stderr, /Read-only file system/)
  assert.deepEqual(readFileSync(join(dir, plugin)), before)
})

test("Seatbelt protects a missing file and its alias through a symlinked parent", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ob-seatbelt-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = realpathSync(dir)
  const path = join(root, "opencode.json")
  const profile = `(version 1)\n(allow default)\n(deny file-write*\n  (subpath "${path}")\n)\n`
  assert.equal(seatbeltProfile([path, path]), profile)
  const wrapped = wrapShell("echo 'ok'", "/bin/sh", [path], "darwin")
  const body = unquote(wrapped.slice("exec /bin/sh -c ".length))
  assert.equal(body, `eval $(env | sed -n "s/^\\(OPENCODE[A-Za-z0-9_]*\\)=.*/unset \\1;/p"); exec /usr/bin/sandbox-exec -p '${profile}' '/bin/sh' -c 'echo '\\''ok'\\'''`)
  symlinkSync(root, join(root, "alias"))
  const alias = join(root, "alias", "missing", "opencode.json")
  const canonical = join(root, "missing", "opencode.json")
  assert.equal(seatbeltProfile([alias, canonical]), `(version 1)\n(allow default)\n(deny file-write*\n  (subpath "${alias}")\n  (subpath "${canonical}")\n)\n`)
  assert.equal(sandboxUsable("win32"), false)
})

test("Seatbelt keeps hostile paths within string literals and rejects controls", () => {
  const paths = ['/ob test/a") (allow file-write* (subpath "/', "/ob test/a\\b(c)"]
  const profile = seatbeltProfile(paths)
  const tokens = profile.match(/"(?:\\.|[^"\\])*"|[()]|[^\s()"]+/g)!
  let depth = 0
  const forms: string[] = []
  const strings: string[] = []
  for (const [i, token] of tokens.entries()) {
    if (token === "(" && depth++ === 0) forms.push(tokens[i + 1]!)
    if (token === ")") assert.ok(--depth >= 0)
    if (token.startsWith('"')) strings.push(JSON.parse(token))
  }
  assert.equal(depth, 0)
  assert.deepEqual(forms, ["version", "allow", "deny"])
  assert.deepEqual(strings, paths)
  for (const c of ["\0", "\n", "\r", "\t", "\x7f", "\x85"]) assert.throws(() => seatbeltProfile(["/ob" + c]))
})
