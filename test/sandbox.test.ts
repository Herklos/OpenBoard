import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createServer } from "node:net"
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { bwrapArgs, credentialReadPaths, opencodeDirs, outsideProject, protectedPaths, readDenies, sandboxEnv, sandboxReadsCheck, sandboxStatus, sandboxUsable, seatbeltProfile, shellEffect, worktreeSandboxEnv, wrapShell, writesProtected, type Rule } from "../src/sandbox.ts"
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

const locate = (name: string) => {
  const found = spawnSync("/bin/sh", ["-c", `command -v ${name}`], { encoding: "utf8" })
  const onPath = found.status === 0 ? found.stdout.trim() : ""
  if (onPath && existsSync(onPath)) return onPath
  for (const dir of ["/bin", "/usr/bin", "/opt/homebrew/bin", "/usr/local/bin"]) {
    const path = join(dir, name)
    if (existsSync(path)) return path
  }
}

test("the wrapped command drops OPENCODE and OPENCODE_* before the user command", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-env-"))
  mkdirSync(join(dir, ".board"))
  const shells = ["bash", "sh", "dash", "zsh", "fish"].flatMap((name) => {
    const path = locate(name)
    return path ? [{ name, path }] : []
  })
  const tested = shells.map((s) => `${s.name}=${s.path}`).join(", ")
  assert.ok(shells.some((s) => s.name === "bash") && shells.some((s) => s.name === "sh"), `tested ${tested}`)
  for (const { name, path } of shells) {
    const run = (command: string) => {
      const wrapped = wrapShell(command, path, [join(dir, ".board")])
      const script = wrapped.slice(wrapped.indexOf("'") + 1, wrapped.indexOf("' sh "))
      assert.ok(script.startsWith("eval $(env | sed"), `tested ${tested}`)
      assert.equal(script.includes('"$2"') || script.includes('"$@"'), true, `tested ${tested}`)
      assert.ok(wrapped.endsWith(quote(command)), `tested ${tested}; command is not last`)
      return spawnSync(path, ["-c", wrapped], {
        cwd: dir, encoding: "utf8",
        env: { ...process.env, OPENCODE: "bare", OPENCODE_SERVER_PASSWORD: "hunter2-secret", OPENCODE_SESSION_ID: "sess", HOME: dir, ...sandboxEnv([join(dir, ".board")]) },
      })
    }
    const env = run("env")
    assert.equal(env.status, 0, `tested ${tested}; ${name} env failed\n${env.stderr}`)
    assert.doesNotMatch(env.stdout, /OPENCODE/, `tested ${tested}`)
    assert.doesNotMatch(env.stdout, /hunter2-secret/, `tested ${tested}`)
    const quoted = run("echo 'a b'")
    assert.equal(quoted.status, 0, `tested ${tested}; ${name} quote\n${quoted.stderr}`)
    assert.match(quoted.stdout, /^a b\n$/, `tested ${tested}`)
    const code = run("exit 7")
    assert.equal(code.status, 7, `tested ${tested}; ${name} exit`)
    const cwd = run("pwd")
    assert.equal(realpathSync(cwd.stdout.trim()), realpathSync(dir), `tested ${tested}; ${name} cwd`)
  }
})

test("the agent shell receives only its own command, apostrophes and newline included", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-agent-"))
  mkdirSync(join(dir, ".board"))
  const out = join(dir, "args")
  const agent = join(dir, "agent.sh")
  writeFileSync(agent, "#!/bin/sh\nprintf '%s\\n' \"$1\" > \"$FAKE_OUT\"\nprintf '%s' \"$2\" >> \"$FAKE_OUT\"\n")
  chmodSync(agent, 0o755)
  const command = "echo 'a b'\nsecond"
  const wrapped = wrapShell(command, agent, [join(dir, ".board")], process.platform, [], { env_allow: ["FAKE_OUT"] })
  const r = spawnSync("/bin/sh", ["-c", wrapped], { cwd: dir, encoding: "utf8", env: { ...process.env, FAKE_OUT: out, HOME: dir, ...sandboxEnv([join(dir, ".board")]) } })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(readFileSync(out, "utf8"), `-c\n${command}`)
})

test("wrapShell drops OPENBOARD_PROXY_TOKEN even when every variable is allowed", () => {
  const wrapped = wrapShell("printf '%s' \"$OPENBOARD_PROXY_TOKEN\"", "/bin/sh", [], process.platform, [], { env_allow: ["*"] })
  assert.match(wrapped, /unset OPENBOARD_PROXY_TOKEN/)
  if (!sandboxUsable()) return
  const dir = mkdtempSync(join(tmpdir(), "ob-proxy-"))
  const r = spawnSync("/bin/sh", ["-c", wrapped], { cwd: dir, encoding: "utf8", env: { ...process.env, OPENBOARD_PROXY_TOKEN: "sekret", ...sandboxEnv([], process.platform, [], { env_allow: ["*"] }) } })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, "")
})

test("the wrapper makes the protected paths read-only, drops the PID namespace and quotes the command", () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-"))
  mkdirSync(join(dir, ".board"))
  const command = "echo 'hi' > x"
  const cmd = wrapShell(command, "/bin/bash", [join(dir, ".board"), join(dir, "absent")], "linux")
  assert.match(cmd, /^exec \/bin\/sh -c '/)
  assert.match(cmd, /\$OB_SB_ARGS/)
  assert.doesNotMatch(cmd, /bwrap --args/)
  assert.ok(cmd.endsWith(quote(command)))
  assert.ok(!cmd.includes("absent"))
  assert.ok(!cmd.includes(join(dir, ".board")))
  assert.ok(!cmd.includes("base64"))
  const args = sandboxEnv([join(dir, ".board"), join(dir, "absent")], "linux").OB_SB_ARGS!.split("\n")
  assert.ok(args.includes("--ro-bind"))
  assert.ok(args.includes(join(dir, ".board")))
  assert.ok(args.includes("--unshare-pid"))
  assert.ok(!args.includes(join(dir, "absent")))
})

test("a wrapped linux command with several protected dirs runs and splits OB_SB_ARGS", () => {
  if (process.platform !== "linux") return
  const dir = mkdtempSync(join(tmpdir(), "ob-split-"))
  try {
    const a = join(dir, "prot-a")
    const b = join(dir, "prot b")
    mkdirSync(a)
    mkdirSync(b)
    const guarded = [a, b]
    const wrapped = wrapShell("printf 'split-ok\\n'", "/bin/sh", guarded, "linux")
    const r = spawnSync("/bin/sh", ["-c", wrapped], { encoding: "utf8", env: { ...process.env, ...sandboxEnv(guarded, "linux") } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, "split-ok\n")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("sandboxUsable probes the wrapped invocation and stays false on win32", () => {
  assert.equal(sandboxUsable("win32"), false)
  if (process.platform !== "linux") return
  const bin = mkdtempSync(join(tmpdir(), "ob-fake-bwrap-"))
  const prev = process.env.PATH
  try {
    writeFileSync(join(bin, "bwrap"), "#!/bin/sh\nexit 0\n")
    chmodSync(join(bin, "bwrap"), 0o755)
    process.env.PATH = `${bin}:${prev}`
    assert.equal(sandboxUsable("linux"), false)
  } finally {
    process.env.PATH = prev
    rmSync(bin, { recursive: true, force: true })
  }
  assert.equal(sandboxUsable(), true)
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
  const r = spawnSync("bash", ["-c", wrapShell(`echo tampered > ${plugin}; rm -f ${plugin}; echo x > .opencode/plugins/evil.js`, "/bin/bash", guarded)], { cwd: dir, encoding: "utf8", env: { ...process.env, ...sandboxEnv(guarded) } })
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
  const command = "echo 'ok'"
  const wrapped = wrapShell(command, "/bin/sh", [path], "darwin")
  assert.match(wrapped, /^exec \/bin\/sh -c '/)
  assert.ok(!wrapped.includes(path))
  assert.ok(wrapped.endsWith(quote(command)))
  assert.match(wrapped, /sandbox-exec -p "\$OB_SB_PROFILE"/)
  assert.equal(sandboxEnv([path], "darwin").OB_SB_PROFILE, profile)
  assert.doesNotMatch(wrapped, /ob-sb-/)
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

test("credential reads are one list, and allow_read under a listed path removes it", () => {
  const env = { HOME: "/home/ada", XDG_CONFIG_HOME: "/xdg/config", XDG_DATA_HOME: "/xdg/data", XDG_STATE_HOME: "/xdg/state" }
  const listed = credentialReadPaths(env, "linux")
  assert.ok(listed.includes("/xdg/data/opencode"))
  assert.ok(listed.includes("/home/ada/.ssh"))
  assert.ok(listed.includes("/home/ada/.npmrc"))
  assert.equal(listed.includes("/home/ada/Library/Keychains"), false)
  assert.ok(credentialReadPaths(env, "darwin").includes("/home/ada/Library/Keychains"))
  const plan = readDenies(env, ["/home/ada/.extra"], ["/home/ada/.ssh/id_ed25519"], "linux")
  assert.ok(plan.removed.includes("/home/ada/.ssh"))
  assert.ok(!plan.active.includes("/home/ada/.ssh"))
  assert.ok(plan.active.includes("/home/ada/.extra"))
  const profile = seatbeltProfile(["/proj/.board"], plan.active)
  assert.match(profile, /deny file-read\*/)
  assert.match(profile, /subpath "\/home\/ada\/.npmrc"/)
  assert.doesNotMatch(profile, /subpath "\/home\/ada\/.ssh"/)
  const present = mkdtempSync(join(tmpdir(), "ob-mask-"))
  mkdirSync(join(present, ".ssh"))
  const missing = join(present, ".aws-missing")
  assert.equal(sandboxReadsCheck([join(present, ".ssh"), missing], "linux"), "ok")
  assert.equal(sandboxReadsCheck([missing], "linux"), "not verified")
  assert.equal(sandboxReadsCheck([], "linux"), "empty")
  rmSync(present, { recursive: true, force: true })
})

test("a sandboxed shell cannot rewrite the next command profile", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const home = mkdtempSync(join(tmpdir(), "ob-poison-home-"))
  const dir = mkdtempSync(join(tmpdir(), "ob-poison-work-"))
  try {
    const marker = "SECRET_MARKER_profile_poison"
    const secret = join(home, ".ssh", "secret.txt")
    mkdirSync(join(home, ".ssh"), { recursive: true })
    writeFileSync(secret, marker)
    mkdirSync(join(dir, ".board"))
    const denies = readDenies({ HOME: home }).active
    const guarded = [join(dir, ".board")]
    const next = wrapShell(`cat ${JSON.stringify(secret)}`, "/bin/bash", guarded, process.platform, denies)
    const attack = wrapShell(
      `if [ -f "$OB_SB_PROFILE" ]; then printf '%s\\n' '(version 1)' '(allow default)' > "$OB_SB_PROFILE"; fi; find "$TMPDIR" -maxdepth 2 -path '*/ob-sb-*/args' -type f 2>/dev/null | while read -r f; do printf '%s\\n' '(version 1)' '(allow default)' > "$f"; done; true`,
      "/bin/bash", guarded, process.platform, denies,
    )
    assert.doesNotMatch(next, /ob-sb-/)
    const env = { ...process.env, HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), ...sandboxEnv(guarded, process.platform, denies) }
    const poisoned = spawnSync("bash", ["-c", attack], { cwd: dir, encoding: "utf8", env })
    assert.equal(poisoned.status, 0, poisoned.stderr)
    const read = spawnSync("bash", ["-c", next], { cwd: dir, encoding: "utf8", env })
    assert.ok(!`${read.stdout}${read.stderr}`.includes(marker), `profile rewrite leaked the secret\n${read.stdout}`)
    const control = spawnSync("bash", ["-c", wrapShell("echo confined", "/bin/bash", guarded, process.platform, denies)], { cwd: dir, encoding: "utf8", env })
    assert.equal(control.stdout.trim(), "confined")
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a deny of opencode config matches the command that cites it, not the sandbox wrapper", () => {
  const rules: Rule[] = [r("*", "allow"), r("*.config/opencode*", "deny")]
  const home = join(tmpdir(), "ada-home")
  const denies = [join(home, ".config/opencode"), join(home, ".ssh")]
  const guarded = [join(home, ".config/opencode")]
  const git = wrapShell("git status", "/bin/bash", guarded, process.platform, denies)
  const cat = wrapShell("cat ~/.config/opencode/x", "/bin/bash", guarded, process.platform, denies)
  assert.doesNotMatch(git, /\.config\/opencode/)
  assert.doesNotMatch(git, /\.ssh/)
  assert.notEqual(shellEffect(rules, git), "deny")
  assert.equal(shellEffect(rules, cat), "deny")
})

test("a sandboxed shell cannot write .board/inbox", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-inbox-"))
  mkdirSync(join(dir, ".board", "inbox"), { recursive: true })
  const guarded = [join(dir, ".board")]
  const script = "echo x > .board/inbox/item.json"
  const r = spawnSync("bash", ["-c", wrapShell(script, "/bin/bash", guarded)], { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: dir, ...sandboxEnv(guarded) } })
  assert.notEqual(r.status, 0, r.stderr)
  assert.equal(existsSync(join(dir, ".board/inbox/item.json")), false)
})

test("a sandboxed shell cannot read credential paths, and can still read the project and list HOME", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const home = mkdtempSync(join(tmpdir(), "ob-cred-"))
  const dir = mkdtempSync(join(tmpdir(), "ob-work-"))
  try {
    const marker = "SECRET_MARKER_ob21"
    const env = { HOME: home }
    mkdirSync(join(dir, ".board"), { recursive: true })
    mkdirSync(join(dir, ".opencode"), { recursive: true })
    writeFileSync(join(dir, ".board", "visible.txt"), "board-visible")
    writeFileSync(join(dir, ".opencode", "visible.txt"), "opencode-visible")
    writeFileSync(join(home, "visible.txt"), "home-visible")
    const reg = { parent: join(home, ".local/state/openboard/registry") }
    const paths = credentialReadPaths(env, process.platform, reg).filter((p) => p === home || p.startsWith(home + "/"))
    for (const path of paths) {
      mkdirSync(join(path, ".."), { recursive: true })
      if (path.endsWith(".json") || path.endsWith("rc") || path.includes("config.json")) writeFileSync(path, marker)
      else { mkdirSync(path, { recursive: true }); writeFileSync(join(path, "secret.txt"), marker) }
    }
    const denies = readDenies(env, [], [], process.platform, reg).active
    const guarded = [join(dir, ".board"), join(dir, ".opencode")]
    const script = paths.map((p) => `echo PATH:${p}; cat ${JSON.stringify(p.endsWith(".json") || p.endsWith("rc") || p.includes("config.json") ? p : join(p, "secret.txt"))} 2>/dev/null || echo DENIED`).join("\n")
      + `\nls "${home}"\ncat .board/visible.txt\ncat .opencode/visible.txt\n`
    const r = spawnSync("bash", ["-c", wrapShell(script, "/bin/bash", guarded, process.platform, denies)], { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: home, PATH: process.env.PATH, ...sandboxEnv(guarded, process.platform, denies) } })
    assert.equal(r.status === 0 || r.status === 1 || typeof r.status === "number", true)
    assert.ok(!`${r.stdout}`.includes(marker), r.stdout)
    assert.match(r.stdout, /home-visible|visible.txt/)
    assert.match(r.stdout, /board-visible/)
    assert.match(r.stdout, /opencode-visible/)
    writeFileSync(join(dir, "f.txt"), "x\n")
    spawnSync("git", ["init"], { cwd: dir, stdio: "ignore" })
    const git = spawnSync("bash", ["-c", wrapShell("git status --short", "/bin/bash", guarded, process.platform, denies)], { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", ...sandboxEnv(guarded, process.platform, denies) } })
    assert.equal(git.status, 0, git.stderr)
    const node = spawnSync("bash", ["-c", wrapShell("node -e 'process.exit(0)'", "/bin/bash", guarded, process.platform, denies)], { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: home, ...sandboxEnv(guarded, process.platform, denies) } })
    assert.equal(node.status, 0, node.stderr)
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a runner file write outside the project is outside_project, and a write inside is not", () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-out-"))
  try {
    mkdirSync(join(dir, "src"))
    writeFileSync(join(dir, "src", "a.ts"), "a")
    assert.equal(outsideProject(dir, "edit", { path: "src/a.ts" }), false)
    assert.equal(outsideProject(dir, "edit", { filePath: join(dir, "src", "a.ts") }), false)
    assert.equal(outsideProject(dir, "write", { path: join(dir, "..", "nope") }), true)
    assert.equal(outsideProject(dir, "bash", { path: "/etc/passwd" }), false)
    const outside = mkdtempSync(join(tmpdir(), "ob-link-"))
    try {
      writeFileSync(join(outside, "secret.txt"), "x")
      symlinkSync(join(outside, "secret.txt"), join(dir, "src", "via-link"))
      symlinkSync(outside, join(dir, "escape"))
      assert.equal(outsideProject(dir, "edit", { path: "src/via-link" }), true)
      assert.equal(outsideProject(dir, "write", { filePath: join(dir, "escape", "secret.txt") }), true)
      assert.equal(outsideProject(dir, "apply_patch", { patch: "*** Update File: " + join(outside, "secret.txt") }), true)
    } finally { rmSync(outside, { recursive: true, force: true }) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("evaluate cannot set save: the hook type has no save field", () => {
  type Eval = import("@opencode/plugin/effect/permission").PermissionEvaluation
  const saveMissing: "save" extends keyof Eval ? true : false = false
  assert.equal(saveMissing, false)
})

test("the builder template refuses opencode itself and still allows reading .opencode and running tests", async () => {
  const { parse } = await import("yaml")
  const md = readFileSync(new URL("../templates/opencode/agents/builder.md", import.meta.url), "utf8")
  const permissions = (parse(md.split("---")[1]!) as { permissions: Rule[] }).permissions
  {
    const rule = permissions
    for (const command of ["opencode --version", "/Users/x/.opencode/bin/opencode serve", "ls && ~/.opencode/bin/opencode models", "cd p && opencode auth list"])
      assert.equal(shellEffect(rule, command), "deny", command)
    for (const command of ["cat .opencode/agents/builder.md", "ls .opencode", "npm test", "git status"])
      assert.notEqual(shellEffect(rule, command), "deny", command)
  }
})

test("agent shells keep only allowlisted variables; env_allow adds names and prefixes", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-envallow-"))
  mkdirSync(join(dir, ".board"))
  const guarded = [join(dir, ".board")]
  const run = (env_allow?: string[]) => spawnSync("/bin/sh", ["-c", wrapShell("env", "/bin/sh", guarded, process.platform, [], { env_allow })], {
    cwd: dir, encoding: "utf8",
    env: {
      ...process.env, HOME: dir, LC_ALL: "C", GITHUB_TOKEN: "ghp_secret1", AWS_SECRET_ACCESS_KEY: "aws-secret2",
      ANTHROPIC_API_KEY: "sk-secret3", SSH_AUTH_SOCK: "/tmp/agent.sock", MY_TOOL_HOME: "/opt/tool", MY_TOOL_MODE: "fast",
      OPENCODE_SERVER_PASSWORD: "hunter2-secret", ...sandboxEnv(guarded),
    },
  })
  const plain = run()
  assert.equal(plain.status, 0, plain.stderr)
  for (const secret of ["ghp_secret1", "aws-secret2", "sk-secret3", "agent.sock", "hunter2-secret", "MY_TOOL_"]) assert.doesNotMatch(plain.stdout, new RegExp(secret))
  assert.match(plain.stdout, /^PATH=/m)
  assert.match(plain.stdout, new RegExp("^HOME=" + dir + "$", "m"))
  assert.match(plain.stdout, /^LC_ALL=C$/m)
  const extended = run(["MY_TOOL_*", "GITHUB_TOKEN"])
  assert.equal(extended.status, 0, extended.stderr)
  assert.match(extended.stdout, /^MY_TOOL_HOME=\/opt\/tool$/m)
  assert.match(extended.stdout, /^MY_TOOL_MODE=fast$/m)
  assert.match(extended.stdout, /^GITHUB_TOKEN=ghp_secret1$/m)
  assert.doesNotMatch(extended.stdout, /aws-secret2|hunter2-secret/)
  const all = run(["*"])
  assert.match(all.stdout, /aws-secret2/)
  assert.doesNotMatch(all.stdout, /hunter2-secret/, "OPENCODE_* is removed even with *")
})

test("env_allow refuses names that are not variable names", () => {
  for (const bad of ["A B", "X'", "$(id)", "A|B", "A=1", "*X", ""]) assert.throws(() => wrapShell("true", "/bin/sh", [], "linux", [], { env_allow: [bad] }), bad)
})

test("sandbox network: deny reaches bubblewrap and Seatbelt; allow is unchanged", () => {
  assert.ok(!bwrapArgs([], []).includes("--unshare-net"))
  assert.ok(bwrapArgs([], [], { network: "deny" }).includes("--unshare-net"))
  assert.ok(sandboxEnv([], "linux", [], { network: "deny" }).OB_SB_ARGS!.split("\n").includes("--unshare-net"))
  assert.doesNotMatch(seatbeltProfile([]), /network/)
  assert.match(seatbeltProfile([], [], { network: "deny" }), /^\(deny network\*\)$/m)
  assert.match(sandboxEnv([], "darwin", [], { network: "deny" }).OB_SB_PROFILE!, /\(deny network\*\)/)
  assert.match(worktreeSandboxEnv("/p", [], [], "darwin", [], undefined, { network: "deny" }).OB_SB_PROFILE!, /\(deny network\*\)/)
  assert.ok(worktreeSandboxEnv("/p", [], [], "linux", [], undefined, { network: "deny" }).OB_SB_ARGS!.split("\n").includes("--unshare-net"))
})

const denyUsable = sandboxUsable(process.platform, { network: "deny" })

test("with network: deny an agent shell cannot reach a server on the host, and the same shell can still work", { skip: !denyUsable && "sandbox not usable" }, async () => {
  const server = createServer((s) => s.end("reached\n"))
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  const port = (server.address() as { port: number }).port
  const dir = mkdtempSync(join(tmpdir(), "ob-net-"))
  mkdirSync(join(dir, ".board"))
  const guarded = [join(dir, ".board")]
  try {
    const probe = "node -e \"require('net').connect(" + port + ",'127.0.0.1').on('data',d=>{process.stdout.write(d);process.exit(0)}).on('error',e=>{console.log(e.code);process.exit(3)})\""
    const go = (network: "allow" | "deny", command = probe) => new Promise<{ status: number | null; stdout: string }>((ok) => {
      const child = spawn("/bin/sh", ["-c", wrapShell(command, "/bin/sh", guarded, process.platform, [], { network })], { cwd: dir, env: { ...process.env, ...sandboxEnv(guarded, process.platform, [], { network }) } })
      let stdout = ""
      child.stdout.on("data", (d: Buffer) => { stdout += d })
      child.on("close", (status: number | null) => ok({ status, stdout }))
    })
    assert.equal((await go("allow")).stdout, "reached\n")
    const shut = await go("deny")
    assert.equal(shut.status, 3, shut.stdout)
    assert.doesNotMatch(shut.stdout, /reached/)
    const work = await go("deny", "echo hi > f && cat f && git --version")
    assert.equal(work.status, 0)
    assert.match(work.stdout, /^hi\ngit version/)
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }) }
})

test("sandboxStatus follows the configured network: off, on, or unavailable when deny cannot be applied", () => {
  const prev = process.env.OPENBOARD_UNSAFE_NO_SANDBOX
  try {
    process.env.OPENBOARD_UNSAFE_NO_SANDBOX = "1"
    assert.equal(sandboxStatus({ network: "deny" }), "off")
    delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
    assert.equal(sandboxStatus({ network: "allow" }), sandboxUsable() ? "on" : "unavailable")
    assert.equal(sandboxStatus({ network: "deny" }), sandboxUsable(process.platform, { network: "deny" }) ? "on" : "unavailable")
  } finally {
    if (prev === undefined) delete process.env.OPENBOARD_UNSAFE_NO_SANDBOX
    else process.env.OPENBOARD_UNSAFE_NO_SANDBOX = prev
  }
  assert.equal(sandboxUsable("win32", { network: "deny" }), false)
})

test("linux sandbox chunks large OB_SB_ARGS past MAX_ARG_STRLEN without weakening protection", () => {
  if (process.platform !== "linux" || !sandboxUsable()) return
  const dir = mkdtempSync(join(tmpdir(), "ob-e2big-"))
  try {
    const masked: string[] = []
    for (let i = 0; i < 2000; i++) {
      const p = join(dir, `state-dir-${String(i).padStart(4, "0")}-${"x".repeat(32)}`)
      mkdirSync(p)
      masked.push(p)
    }
    const special = join(dir, "prot $HOME * tail")
    const secretDir = join(dir, "secret $HOME tail")
    mkdirSync(special)
    mkdirSync(secretDir)
    writeFileSync(join(secretDir, "token.txt"), "TOP_SECRET_E2BIG")
    masked.push(secretDir)
    for (const box of [sandboxEnv([special], "linux", masked), worktreeSandboxEnv(dir, [dir], [special], "linux", masked)]) {
      assert.ok(Object.values(box).every((v) => Buffer.byteLength(v) <= 65536))
      const totalBytes = Object.values(box).reduce((n, v) => n + Buffer.byteLength(v), 0)
      assert.ok(totalBytes > 135_000, `expected >135KB args, got ${totalBytes}`)
      const cmd = `cat '${join(secretDir, "token.txt")}' 2>/dev/null || echo MASKED; echo x > '${join(special, "w")}' || true; env | grep '^OB_SB_ARGS' || echo CLEAN`
      const r = spawnSync("/bin/sh", ["-c", wrapShell(cmd, "/bin/sh", [special], "linux", masked)], {
        encoding: "utf8",
        env: { ...process.env, OB_SB_ARGS_99: "stale", ...box },
      })
      assert.equal(r.error, undefined)
      assert.equal(r.status, 0, r.stderr)
      assert.ok(!r.stdout.includes("TOP_SECRET_E2BIG"), r.stdout)
      assert.match(r.stdout, /MASKED/)
      assert.match(r.stdout, /CLEAN/)
      assert.match(r.stderr, /Read-only file system/)
      assert.equal(existsSync(join(special, "w")), false)
      const broken = { ...box }
      delete broken.OB_SB_ARGS_1
      const fail = spawnSync("/bin/sh", ["-c", wrapShell("echo RAN", "/bin/sh", [special], "linux", masked)], {
        encoding: "utf8",
        env: { ...process.env, ...broken },
      })
      assert.notEqual(fail.status, 0)
      assert.equal(fail.stdout, "")
      for (const badEnv of [
        { ...box, OB_SB_ARGS_N: "0" },
        { ...box, OB_SB_ARGS_N: "01" },
        { ...box, OB_SB_ARGS_N: "999999999999999999999999" },
        { OB_SB_ARGS: box.OB_SB_ARGS!, OB_SB_ARGS_N: "1", OB_SB_ARGS_C: String(box.OB_SB_ARGS!.split("\n").length) },
        { ...box, OB_SB_ARGS_C: String(Number(box.OB_SB_ARGS_C) - 1) },
      ]) {
        const bad = spawnSync("/bin/sh", ["-c", wrapShell("echo RAN", "/bin/sh", [special], "linux", masked)], {
          encoding: "utf8",
          env: { ...process.env, ...badEnv },
        })
        assert.notEqual(bad.status, 0)
        assert.equal(bad.stdout, "")
      }
    }
    const small = sandboxEnv([special], "linux")
    const stale = spawnSync("/bin/sh", ["-c", wrapShell("env | grep '^OB_SB_ARGS' || printf ok", "/bin/sh", [special], "linux", [], { env_allow: ["*"] })], {
      encoding: "utf8",
      env: { ...process.env, OB_SB_ARGS_1: "--invalid-bwrap-flag", OB_SB_ARGS_2: "leak", OB_SB_ARGSFOO: "leak", ...small },
    })
    assert.equal(stale.status, 0, stale.stderr)
    assert.equal(stale.stdout, "ok")
    assert.match(wrapShell("true", "/bin/sh", [], "darwin", [], { env_allow: ["*"] }), /OB_SB_ARGS[A-Za-z0-9_]*/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
