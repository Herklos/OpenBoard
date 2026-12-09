import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { execFile, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ROOT, tmp } from "./helpers.ts"

const INSTALL = join(ROOT, "install.sh")
let server: Server
let base = ""
const served = new Map<string, string>()
const made: string[] = []
let ownDist = ""
const dist = () => {
  if (!ownDist) {
    ownDist = tmp()
    made.push(ownDist)
    execFileSync("node", [join(ROOT, "scripts/build.mjs"), ownDist], { cwd: ROOT, stdio: "pipe" })
  }
  return ownDist
}

before(async () => {
  server = createServer((req, res) => {
    const m = /^\/releases\/(?:latest\/download|download\/v([^/]+))\/([^/]+)$/.exec(req.url ?? "")
    const dir = m ? served.get(m[1] ?? "latest") : undefined
    const file = dir && m ? join(dir, m[2]!) : ""
    if (!file || !existsSync(file)) { res.writeHead(404).end(); return }
    res.writeHead(200).end(readFileSync(file))
  })
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => {
  server.closeAllConnections()
  server.close()
  for (const d of made) rmSync(d, { recursive: true, force: true })
})

const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex")

/** A release directory shaped like scripts/release.sh output: the archive and SHA256SUMS. */
function release(version: string, mutate?: (stage: string) => void, opts: { latest?: boolean } = {}) {
  const out = tmp(), stage = tmp()
  made.push(out, stage)
  const top = join(stage, `openboard-${version}`)
  mkdirSync(top)
  cpSync(dist(), join(top, "dist"), { recursive: true })
  for (const p of ["bin", "templates", "docs", "LICENSE", "README.md", "CHANGELOG.md"]) cpSync(join(ROOT, p), join(top, p), { recursive: true })
  writeFileSync(join(top, "package.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")), version }))
  mutate?.(stage)
  const name = `openboard-${version}.tar.gz`
  execFileSync("tar", ["-czf", join(out, name), "-C", stage, ...readdirSync(stage)])
  writeFileSync(join(out, "SHA256SUMS"), `${sha(join(out, name))}  ${name}\n`)
  served.set(version, out)
  if (opts.latest !== false) served.set("latest", out)
  return out
}

function sandbox() {
  const home = tmp(), root = tmp()
  made.push(home, root)
  return { home, prefix: join(root, "prefix") }
}
const run = (s: { home: string; prefix: string }, args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string; err: string }>((ok) => {
    execFile("bash", [INSTALL, ...args, "--prefix", s.prefix], { env: { PATH: process.env.PATH!, HOME: s.home, OPENBOARD_RELEASE_BASE: base, ...env }, encoding: "utf8" }, (e, out, err) =>
      ok({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err }))
  })
const versionOf = (s: { prefix: string }) => readlinkSync(join(s.prefix, "share/openboard/current"))
const installed = (s: { prefix: string }) => existsSync(join(s.prefix, "share/openboard")) || existsSync(join(s.prefix, "bin/openboard"))
const openboard = (s: { home: string; prefix: string }, args: string[], cwd: string) =>
  execFileSync(join(s.prefix, "bin/openboard"), args, { cwd, env: { PATH: process.env.PATH!, HOME: s.home }, encoding: "utf8" })

test("install.sh is executable-safe bash and --help lists install, update, uninstall and the options", async () => {
  const s = sandbox()
  execFileSync("bash", ["-n", INSTALL])
  const r = await run(s, ["--help"])
  assert.equal(r.code, 0, r.err)
  for (const w of ["install", "update", "uninstall", "--version", "--prefix", "--force", "--dry-run"]) assert.ok((r.out + r.err).includes(w), w)
  assert.equal(installed(s), false)
})

test("install puts the release under the prefix, links bin/openboard, and the installed command runs init", async () => {
  release("0.1.0")
  const s = sandbox()
  const r = await run(s, ["install"])
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /Installed openboard 0\.1\.0/)
  assert.ok(lstatSync(join(s.prefix, "bin/openboard")).isSymbolicLink())
  assert.equal(versionOf(s), "0.1.0")
  assert.ok(existsSync(join(s.prefix, "share/openboard/0.1.0/dist/cli.js")))
  assert.match(r.err + r.out, /PATH/, "tells the user to add the bin directory to PATH")
  const project = tmp()
  made.push(project)
  assert.match(openboard(s, ["init", project], project), /openboard .*created/)
  assert.ok(existsSync(join(project, ".board/config.yaml")))
})

test("the default command is install, and the script works when piped to bash -s like curl | bash", async () => {
  release("0.1.0")
  const s = sandbox()
  const out = await new Promise<{ code: number; out: string; err: string }>((ok) => {
    const p = execFile("bash", ["-s", "--", "--prefix", s.prefix], { env: { PATH: process.env.PATH!, HOME: s.home, OPENBOARD_RELEASE_BASE: base }, encoding: "utf8" }, (e, o, er) => ok({ code: e ? 1 : 0, out: o, err: er }))
    p.stdin!.end(readFileSync(INSTALL))
  })
  assert.equal(out.code, 0, out.err)
  assert.equal(versionOf(s), "0.1.0")
})

test("installing again is a no-op, and --force reinstalls", async () => {
  release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  const marker = join(s.prefix, "share/openboard/0.1.0/marker")
  writeFileSync(marker, "x")
  const again = await run(s, ["install"])
  assert.equal(again.code, 0, again.err)
  assert.match(again.out, /Already installed: 0\.1\.0/)
  assert.ok(existsSync(marker))
  const forced = await run(s, ["install", "--force"])
  assert.equal(forced.code, 0, forced.err)
  assert.match(forced.out, /Installed openboard 0\.1\.0/)
  assert.ok(!existsSync(marker))
  assert.equal(versionOf(s), "0.1.0")
})

test("a checksum mismatch stops the install and leaves nothing behind", async () => {
  const dir = release("0.1.0")
  const name = "openboard-0.1.0.tar.gz"
  writeFileSync(join(dir, "SHA256SUMS"), `${"0".repeat(64)}  ${name}\n`)
  const s = sandbox()
  const r = await run(s, ["install"])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /checksum mismatch/)
  assert.equal(installed(s), false)
})

test("a tampered archive fails against the published checksum, also on update, and keeps the installed version", async () => {
  release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  const dir = release("0.2.0")
  writeFileSync(join(dir, "openboard-0.2.0.tar.gz"), "not the archive that was signed")
  const r = await run(s, ["update"])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /checksum mismatch/)
  assert.equal(versionOf(s), "0.1.0")
  assert.ok(existsSync(join(s.prefix, "share/openboard/0.1.0/dist/cli.js")))
})

test("an archive with a link, or with files outside its top directory, is refused", async () => {
  release("0.1.0", (stage) => symlinkSync("/etc/passwd", join(stage, "openboard-0.1.0/passwd")))
  const s = sandbox()
  const a = await run(s, ["install"])
  assert.notEqual(a.code, 0)
  assert.match(a.err, /links|unsafe|unexpected/)
  assert.equal(installed(s), false)
  release("0.1.0", (stage) => writeFileSync(join(stage, "stray.txt"), "x"))
  const b = await run(s, ["install"])
  assert.notEqual(b.code, 0)
  assert.match(b.err, /unexpected|unsafe/)
  assert.equal(installed(s), false)
})

test("http is refused outside loopback, and a missing release gives a clear error", async () => {
  const s = sandbox()
  const a = await run(s, ["install"], { OPENBOARD_RELEASE_BASE: "http://example.com/Herklos/OpenBoard" })
  assert.notEqual(a.code, 0)
  assert.match(a.err, /HTTPS/)
  const b = await run(s, ["install", "--version", "9.9.9"])
  assert.notEqual(b.code, 0)
  assert.match(b.err, /release unavailable|404/)
  assert.equal(installed(s), false)
})

test("--version installs that release instead of the latest", async () => {
  release("0.1.0", undefined, { latest: false })
  release("0.2.0")
  const s = sandbox()
  const r = await run(s, ["install", "--version", "0.1.0"])
  assert.equal(r.code, 0, r.err)
  assert.equal(versionOf(s), "0.1.0")
})

test("update installs the latest release, keeps the project data and the other projects' files, and drops the old version", async () => {
  release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  const project = tmp()
  made.push(project)
  openboard(s, ["init", project], project)
  writeFileSync(join(project, ".board/mine.txt"), "user data")
  const before = readFileSync(join(project, ".board/config.yaml"), "utf8")
  const stray = join(s.prefix, "bin/other-tool")
  writeFileSync(stray, "x")
  release("0.2.0")
  const r = await run(s, ["update"])
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /Updated openboard 0\.1\.0 -> 0\.2\.0/)
  assert.equal(versionOf(s), "0.2.0")
  assert.deepEqual(readdirSync(join(s.prefix, "share/openboard")).sort(), ["0.2.0", "current"])
  assert.equal(readFileSync(join(project, ".board/mine.txt"), "utf8"), "user data")
  assert.equal(readFileSync(join(project, ".board/config.yaml"), "utf8"), before)
  assert.ok(existsSync(stray))
  assert.match(openboard(s, ["init", project], project), /openboard/)
})

test("update with nothing newer says so and changes nothing, --version selects a release, a downgrade needs --force", async () => {
  release("0.2.0")
  const s = sandbox()
  await run(s, ["install"])
  const same = await run(s, ["update"])
  assert.equal(same.code, 0, same.err)
  assert.match(same.out, /Already up to date: 0\.2\.0/)
  release("0.1.0", undefined, { latest: false })
  const down = await run(s, ["update", "--version", "0.1.0"])
  assert.notEqual(down.code, 0)
  assert.match(down.err, /downgrade/)
  assert.equal(versionOf(s), "0.2.0")
  const forced = await run(s, ["update", "--version", "0.1.0", "--force"])
  assert.equal(forced.code, 0, forced.err)
  assert.equal(versionOf(s), "0.1.0")
})

test("update when OpenBoard is not installed fails and points at install", async () => {
  release("0.1.0")
  const s = sandbox()
  const r = await run(s, ["update"])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /not installed.*install/s)
  assert.equal(installed(s), false)
})

test("update --dry-run and install --dry-run describe the operation and change nothing", async () => {
  release("0.1.0")
  const s = sandbox()
  const a = await run(s, ["install", "--dry-run"])
  assert.equal(a.code, 0, a.err)
  assert.match(a.out, /dry run/i)
  assert.equal(installed(s), false)
  await run(s, ["install"])
  release("0.2.0")
  const b = await run(s, ["update", "--dry-run"])
  assert.equal(b.code, 0, b.err)
  assert.match(b.out, /0\.2\.0/)
  assert.equal(versionOf(s), "0.1.0")
})

test("uninstall removes the command and the files it installed, and nothing else", async () => {
  release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  const project = tmp()
  made.push(project)
  openboard(s, ["init", project], project)
  const stray = join(s.prefix, "bin/other-tool")
  writeFileSync(stray, "x")
  writeFileSync(join(s.home, ".bashrc"), "# mine\n")
  const r = await run(s, ["uninstall"])
  assert.equal(r.code, 0, r.err)
  assert.match(r.out, /Removed openboard/)
  assert.ok(!existsSync(join(s.prefix, "share/openboard")))
  assert.ok(!existsSync(join(s.prefix, "bin/openboard")))
  assert.ok(existsSync(stray))
  assert.ok(existsSync(join(project, ".board/config.yaml")), "projects keep their data")
  assert.ok(existsSync(join(project, ".opencode/plugins/openboard.js")))
  assert.equal(readFileSync(join(s.home, ".bashrc"), "utf8"), "# mine\n", "no shell profile is edited")
  assert.deepEqual(readdirSync(s.home).sort(), [".bashrc"])
})

test("uninstall --dry-run lists what it would remove and removes nothing; uninstall when not installed is a clear no-op", async () => {
  release("0.1.0")
  const s = sandbox()
  const none = await run(s, ["uninstall"])
  assert.equal(none.code, 0, none.err)
  assert.match(none.out + none.err, /not installed/)
  await run(s, ["install"])
  const d = await run(s, ["uninstall", "--dry-run"])
  assert.equal(d.code, 0, d.err)
  assert.ok(d.out.includes(join(s.prefix, "share/openboard")))
  assert.equal(versionOf(s), "0.1.0")
  assert.ok(existsSync(join(s.prefix, "bin/openboard")))
})

test("uninstall leaves a bin/openboard it did not install", async () => {
  release("0.1.0")
  const s = sandbox()
  mkdirSync(join(s.prefix, "bin"), { recursive: true })
  writeFileSync(join(s.prefix, "bin/openboard"), "mine")
  const r = await run(s, ["install"])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /not installed by this script/)
  assert.equal(readFileSync(join(s.prefix, "bin/openboard"), "utf8"), "mine")
  const u = await run(s, ["uninstall"])
  assert.equal(readFileSync(join(s.prefix, "bin/openboard"), "utf8"), "mine")
  assert.match(u.out + u.err, /not installed under/)
})

test("install again after uninstall works", async () => {
  release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  await run(s, ["uninstall"])
  const r = await run(s, ["install"])
  assert.equal(r.code, 0, r.err)
  assert.equal(versionOf(s), "0.1.0")
})

test("a prefix with ., .. or empty components is refused before anything is read or removed", async () => {
  release("0.1.0")
  const s = sandbox()
  for (const bad of ["/.", "//", "/usr/..", "/usr/local/../..", `${s.prefix}/a/../b`, `${s.prefix}//x`])
    for (const cmd of ["install", "update", "uninstall"]) {
      const r = await run({ ...s, prefix: bad }, [cmd, "--dry-run"])
      assert.notEqual(r.code, 0, `${cmd} ${bad}`)
      assert.match(r.err, /unsafe prefix/, `${cmd} ${bad}`)
    }
  assert.equal(installed(s), false)
})

test("a prefix with spaces installs, updates and uninstalls", async () => {
  release("0.1.0")
  const s = sandbox()
  const root = tmp()
  made.push(root)
  s.prefix = join(root, "my prefix", "x y")
  assert.equal((await run(s, ["install"])).code, 0)
  assert.equal(versionOf(s), "0.1.0")
  release("0.2.0")
  assert.equal((await run(s, ["update"])).code, 0)
  assert.equal(versionOf(s), "0.2.0")
  assert.equal((await run(s, ["uninstall"])).code, 0)
  assert.equal(installed(s), false)
})

test("a forced reinstall whose download is corrupt leaves the installed version working", async () => {
  const dir = release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  writeFileSync(join(dir, "openboard-0.1.0.tar.gz"), "broken")
  const r = await run(s, ["install", "--force"])
  assert.notEqual(r.code, 0)
  assert.equal(versionOf(s), "0.1.0")
  assert.ok(existsSync(join(s.prefix, "share/openboard/0.1.0/dist/cli.js")))
  assert.deepEqual(readdirSync(join(s.prefix, "share/openboard")).sort(), ["0.1.0", "current"])
})

test("a forced reinstall that cannot write into the install directory leaves the installed version working", { skip: process.getuid?.() === 0 && "root ignores permissions" }, async () => {
  release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  const share = join(s.prefix, "share/openboard")
  chmodSync(share, 0o555)
  try {
    const r = await run(s, ["install", "--force"])
    assert.notEqual(r.code, 0)
  } finally {
    chmodSync(share, 0o755)
  }
  assert.equal(versionOf(s), "0.1.0")
  assert.ok(existsSync(join(share, "0.1.0/dist/cli.js")))
  assert.deepEqual(readdirSync(share).sort(), ["0.1.0", "current"])
})

test("a prefix that is a symlink to / is refused", async () => {
  release("0.1.0")
  const s = sandbox()
  const root = tmp()
  made.push(root)
  symlinkSync("/", join(root, "rootlink"))
  for (const cmd of ["install", "update", "uninstall"]) {
    const r = await run({ ...s, prefix: join(root, "rootlink") }, [cmd, "--dry-run"])
    assert.notEqual(r.code, 0, cmd)
    assert.match(r.err, /unsafe prefix/, cmd)
  }
})

test("when the command link cannot be swapped after the new tree is in place, the previous release copy is kept", { skip: process.getuid?.() === 0 && "root ignores permissions" }, async () => {
  release("0.1.0")
  const s = sandbox()
  await run(s, ["install"])
  const bin = join(s.prefix, "bin")
  chmodSync(bin, 0o555)
  try {
    const r = await run(s, ["install", "--force"])
    assert.notEqual(r.code, 0)
  } finally {
    chmodSync(bin, 0o755)
  }
  const names = readdirSync(join(s.prefix, "share/openboard"))
  assert.ok(names.some((n) => n.startsWith(".prev.")), names.join(","))
  assert.ok(existsSync(join(s.prefix, "share/openboard/0.1.0/dist/cli.js")))
})
