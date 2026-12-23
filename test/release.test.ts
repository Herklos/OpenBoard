import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync, statSync, readdirSync, mkdtempSync, rmSync } from "node:fs"
import { execFileSync, spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ROOT, built } from "./helpers.ts"
import { sandboxUsable } from "../src/sandbox.ts"

const read = (p: string) => readFileSync(join(ROOT, p), "utf8")

test("version and a dated changelog with Known limitations", () => {
  const version = JSON.parse(read("package.json")).version as string
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const c = read("CHANGELOG.md")
  assert.match(c, new RegExp(`^## ${version.replaceAll(".", "\\.")} - \\d{4}-\\d{2}-\\d{2}$`, "m"))
  assert.match(c, /^### Known limitations$/m)
  for (const w of ["XDG", "OPENBOARD_UNSAFE_NO_SANDBOX", "UTC", "not verified"])
    assert.ok(c.includes(w), `CHANGELOG does not mention ${w}`)
})

test("THREAT_MODEL and REVIEW have the required structure", () => {
  const t = read("docs/THREAT_MODEL.md")
  for (const h of ["Assets", "Actors", "Boundaries", "Threats", "Known limits"]) assert.match(t, new RegExp(`^##+ .*${h}`, "m"), h)
  for (const w of ["journal", "plugin", "provider", "owner", "compromised", "remote client", "another local process", "Tier 3", "unverified"]) assert.ok(t.toLowerCase().includes(w.toLowerCase()), `THREAT_MODEL lacks ${w}`)
  const review = read("docs/agents/REVIEW.md")
  for (const w of ["guard", "atomic", "family", "RPC", "protected path", "projection", "runner", "hash chain", "Commits are authored"]) assert.ok(review.includes(w), `REVIEW lacks ${w}`)
})

test("scripts/release.sh never publishes: no tag, push, release or upload command in it", () => {
  const p = join(ROOT, "scripts/release.sh")
  assert.ok(statSync(p).mode & 0o100, "executable")
  const code = readFileSync(p, "utf8").split("\n").filter((l) => !/^\s*#/.test(l)).join("\n")
  for (const bad of [/\bgit\s+(tag|push|remote)\b/, /\bgh\s/, /\bnpm\s+publish\b/, /\bcurl\b/, /\bwget\b/, /github\.com/])
    assert.doesNotMatch(code, bad)
  assert.match(code, /shasum -a 256/)
  assert.match(code, /^export COPYFILE_DISABLE=1$/m)
  assert.match(code, /tar_supports\(\)/)
  assert.match(code, /tar "\$1" -cf \/dev\/null -T \/dev\/null/)
  assert.doesNotMatch(code, /tar --help/)
  assert.match(code, /TAR_FLAGS\+=\(--no-xattrs\)/)
  assert.match(code, /TAR_FLAGS\+=\(--no-mac-metadata\)/)
  assert.match(code, /tar \$\{TAR_FLAGS\[@\]\+"\$\{TAR_FLAGS\[@\]\}"\} -czf/)
})

test("release.sh builds the archive, checksums it, installs it in a temp dir and runs doctor there; no tag or ref changes", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const out = mkdtempSync(join(tmpdir(), "openboard-release-"))
  const refs = () => execFileSync("git", ["for-each-ref"], { cwd: ROOT, encoding: "utf8" })
  const before = refs()
  const r = spawnSync("bash", [join(ROOT, "scripts/release.sh")], { cwd: ROOT, encoding: "utf8", env: { ...process.env, OB_RELEASE_OUT: out } })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const version = JSON.parse(read("package.json")).version as string
  assert.deepEqual(readdirSync(out).sort(), ["SHA256SUMS", `openboard-${version}.tar.gz`])
  assert.match(readFileSync(join(out, "SHA256SUMS"), "utf8"), new RegExp(`^[0-9a-f]{64}\\s+openboard-${version.replaceAll(".", "\\.")}\\.tar\\.gz$`, "m"))
  assert.match(r.stdout, /sha256: [0-9a-f]{64}/)
  assert.match(r.stdout, /doctor ok/)
  const names = execFileSync("tar", ["-tzf", join(out, `openboard-${version}.tar.gz`)], { encoding: "utf8" })
  for (const p of ["dist/cli.js", "dist/plugin.js", "dist/tui.js", "dist/expo-app.json", "templates/board/config.yaml", "bin/openboard", "docs/OPERATING.md", "docs/RELEASE.md", "docs/DESKTOP_NOTES.md", "docs/VIEWS_CONTRACT.md", "test/fixtures/snapshots/format-4/snapshot.json", "LICENSE"]) assert.ok(names.includes(p), p)
  assert.doesNotMatch(names, /node_modules|\.board\/log|spikes\/|(^|\/)\._/m)
  const extract = spawnSync("tar", ["-xzf", join(out, `openboard-${version}.tar.gz`), "-C", out], { encoding: "utf8" })
  assert.equal(extract.status, 0, extract.stderr)
  assert.doesNotMatch(`${extract.stdout}${extract.stderr}`, /LIBARCHIVE\.xattr|SCHILY\.xattr|Ignoring unknown extended header/i)
  assert.equal(refs(), before)
  rmSync(out, { recursive: true, force: true })
})

test("release.sh inits and runs doctor from a linked worktree, in that worktree's own temp project", { skip: !sandboxUsable() && "sandbox not usable" }, () => {
  const base = mkdtempSync(join(tmpdir(), "openboard-rel-wt-"))
  const repo = join(base, "repo")
  const wt = join(base, "wt")
  mkdirSync(repo)
  const git = (args: string[], cwd = repo) => spawnSync("git", args, { cwd, encoding: "utf8" })
  try {
    assert.equal(git(["init", "-q"]).status, 0, "git init")
    writeFileSync(join(repo, "README"), "x\n")
    assert.equal(git(["add", "README"]).status, 0)
    assert.equal(git(["-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "init"]).status, 0)
    const added = git(["worktree", "add", "--detach", wt, "HEAD"])
    assert.equal(added.status, 0, added.stderr)
    const proj = mkdtempSync(join(wt, "proj-"))
    const home = mkdtempSync(join(tmpdir(), "openboard-rel-home-"))
    const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: wt, encoding: "utf8" }).trim()
    const r = spawnSync("bash", [join(ROOT, "scripts/release.sh"), "--smoke", join(built(), "cli.js"), proj, home], {
      cwd: wt,
      encoding: "utf8",
      env: { ...process.env, TMPDIR: wt, GIT_DIR: gitDir, GIT_WORK_TREE: wt },
    })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /doctor ok/)
    assert.doesNotMatch(r.stdout + r.stderr, /linked_worktree/)
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: repo })
    rmSync(base, { recursive: true, force: true })
  }
})
