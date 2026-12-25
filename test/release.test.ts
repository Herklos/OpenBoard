import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, readdirSync, mkdtempSync, rmSync } from "node:fs"
import { execFileSync, spawnSync } from "node:child_process"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ROOT, built } from "./helpers.ts"
import { sandboxUsable } from "../src/sandbox.ts"

const read = (p: string) => readFileSync(join(ROOT, p), "utf8")
const docs = ["docs/THREAT_MODEL.md", "docs/agents/REVIEW.md", "docs/OPERATING.md", "docs/PLAN-STATUS.md", "docs/DESIGN.md", "docs/REUSE.md", "README.md", "CHANGELOG.md", "conformance/README.md"]

test("version 0.13.1 and a dated changelog with Known limitations", () => {
  const version = JSON.parse(read("package.json")).version as string
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const c = read("CHANGELOG.md")
  assert.match(c, new RegExp(`^## ${version.replaceAll(".", "\\.")} - \\d{4}-\\d{2}-\\d{2}$`, "m"))
  assert.match(c, /^## 0\.13\.1 - 2026-12-25\n[\s\S]*?^## 0\.13\.0 - 2026-12-23\n[\s\S]*?^## 0\.12\.6 - 2026-12-18\n[\s\S]*?^## 0\.12\.5 - 2026-12-17\n[\s\S]*?^## 0\.12\.4 - 2026-12-17\n[\s\S]*?^## 0\.12\.3 - 2026-12-17\n[\s\S]*?^## 0\.12\.2 - 2026-12-17\n[\s\S]*?^## 0\.12\.1 - 2026-12-17\n[\s\S]*?^## 0\.12\.0 - 2026-12-16\n[\s\S]*?^## 0\.11\.2 - 2026-12-16\n[\s\S]*?^## 0\.11\.1 - 2026-12-15\n[\s\S]*?^## 0\.11\.0 - 2026-12-15\n[\s\S]*?^## 0\.10\.0 - 2026-12-15\n[\s\S]*?^## 0\.9\.3 - 2026-12-15\n[\s\S]*?^## 0\.9\.2 - 2026-12-15\n[\s\S]*?^## 0\.9\.1 - 2026-12-15\n[\s\S]*?^## 0\.9\.0 - 2026-12-15\n[\s\S]*?^## 0\.8\.8 - 2026-12-15\n[\s\S]*?^## 0\.8\.7 - 2026-12-14\n[\s\S]*?^## 0\.8\.6 - 2026-12-14\n[\s\S]*?^## 0\.8\.5 - 2026-12-14\n[\s\S]*?^## 0\.8\.4 - 2026-12-14\n[\s\S]*?^## 0\.8\.3 - 2026-12-14\n[\s\S]*?^## 0\.8\.2 - 2026-12-14\n[\s\S]*?^## 0\.8\.1 - 2026-12-14\n[\s\S]*?^## 0\.8\.0 - 2026-12-14\n[\s\S]*?^## 0\.7\.4 - 2026-12-14\n[\s\S]*?^## 0\.7\.3 - 2026-12-14\n[\s\S]*?^## 0\.7\.2 - 2026-12-13\n[\s\S]*?^## 0\.7\.1 - 2026-12-13\n[\s\S]*?^## 0\.7\.0 - 2026-12-13\n[\s\S]*?^## 0\.6\.1 - 2026-12-13\n[\s\S]*?^## 0\.6\.0 - 2026-12-13\n[\s\S]*?^## 0\.5\.0 - 2026-12-13\n[\s\S]*?^## 0\.4\.2 - 2026-12-13\n[\s\S]*?^## 0\.4\.1 - 2026-12-12\n[\s\S]*?^## 0\.4\.0 - 2026-12-12\n[\s\S]*?^## 0\.3\.4 - 2026-12-12\n[\s\S]*?^## 0\.3\.3 - 2026-12-12$/m)
  const v0131 = c.split(/^## 0\.13\.1 - 2026-12-25\n/m)[1]!.split(/^## 0\.13\.0/m)[0]!
  for (const w of ["Ask", "offline", "Retry", "Migration", "Known limitations"]) assert.ok(v0131.includes(w), w)
  const v0130 = c.split(/^## 0\.13\.0 - 2026-12-23\n/m)[1]!.split(/^## 0\.12\.6/m)[0]!
  for (const w of ["planner-first", "openboard pair", "/legacy", "Known limitations", "Migration"]) assert.ok(v0130.includes(w), w)
  const v0126 = c.split(/^## 0\.12\.6 - 2026-12-18\n/m)[1]!.split(/^## 0\.12\.5/m)[0]!
  for (const w of ["suggestion", "stall", "loop guard", "symlink", "doctor", "Migration"]) assert.ok(v0126.includes(w), w)
  const v0125 = c.split(/^## 0\.12\.5 - 2026-12-17\n/m)[1]!.split(/^## 0\.12\.4/m)[0]!
  for (const w of ["attachments.commit", "HEIC", "Git LFS", "Migration"]) assert.ok(v0125.includes(w), w)
  const v0124 = c.split(/^## 0\.12\.4 - 2026-12-17\n/m)[1]!.split(/^## 0\.12\.3/m)[0]!
  for (const w of ["Linked", "Approval sent", "Retry approval", "Migration"]) assert.ok(v0124.includes(w), w)
  const v0123 = c.split(/^## 0\.12\.3 - 2026-12-17\n/m)[1]!.split(/^## 0\.12\.2/m)[0]!
  for (const w of ["Rejected inbox files", "Details", "Migration"]) assert.ok(v0123.includes(w), w)
  const v0122 = c.split(/^## 0\.12\.2 - 2026-12-17\n/m)[1]!.split(/^## 0\.12\.1/m)[0]!
  for (const w of ["Attachments", "Agents can attach", "Migration"]) assert.ok(v0122.includes(w), w)
  const v0121 = c.split(/^## 0\.12\.1 - 2026-12-17\n/m)[1]!.split(/^## 0\.12\.0/m)[0]!
  for (const w of ["Attachments", "Generate from the repo", "Standing rules", "Migration"]) assert.ok(v0121.includes(w), w)
  const v0120 = c.split(/^## 0\.12\.0 - 2026-12-16\n/m)[1]!.split(/^## 0\.11\.2/m)[0]!
  for (const w of ["Relations", "Task types", "Repeat cards", "Saved views", "Board filters", "Two surfaces"]) assert.ok(v0120.includes(w), w)
  const v0112 = c.split(/^## 0\.11\.2 - 2026-12-16\n/m)[1]!.split(/^## 0\.11\.1/m)[0]!
  for (const w of ["significant digits", "home domain", "partial"]) assert.ok(v0112.includes(w), w)
  const v0111 = c.split(/^## 0\.11\.1 - 2026-12-15\n/m)[1]!.split(/^## 0\.11\.0/m)[0]!
  for (const w of ["jumps to Home", "card placeholder", "Open spec"]) assert.ok(v0111.includes(w), w)
  const v0110 = c.split(/^## 0\.11\.0 - 2026-12-15\n/m)[1]!.split(/^## 0\.10\.0/m)[0]!
  for (const w of ["Context", "orchestrator", "Migration"]) assert.ok(v0110.includes(w), w)
  const v0100 = c.split(/^## 0\.10\.0 - 2026-12-15\n/m)[1]!.split(/^## 0\.9\.3/m)[0]!
  for (const w of ["acceptance", "context", "setup", "Migration"]) assert.ok(v0100.includes(w), w)
  const v093 = c.split(/^## 0\.9\.3 - 2026-12-15\n/m)[1]!.split(/^## 0\.9\.2/m)[0]!
  for (const w of ["drawer", "Timeline", "Migration"]) assert.ok(v093.includes(w), w)
  const v092 = c.split(/^## 0\.9\.2 - 2026-12-15\n/m)[1]!.split(/^## 0\.9\.1/m)[0]!
  for (const w of ["drawer", "Timeline", "Migration"]) assert.ok(v092.includes(w), w)
  const v091 = c.split(/^## 0\.9\.1 - 2026-12-15\n/m)[1]!.split(/^## 0\.9\.0/m)[0]!
  for (const w of ["quota", "doctor", "No board server", "Migration"]) assert.ok(v091.includes(w), w)
  const v090 = c.split(/^## 0\.9\.0 - 2026-12-15\n/m)[1]!.split(/^## 0\.8\.8/m)[0]!
  for (const w of ["/api/health", "board_next", "handoff", "/next", "usage.stop", "Migration"]) assert.ok(v090.includes(w), w)
  const v088 = c.split(/^## 0\.8\.8 - 2026-12-15\n/m)[1]!.split(/^## 0\.8\.7/m)[0]!
  for (const w of ["decisions/", "usage.stop", "/api/agents", "plugin_reloaded", "Migration"]) assert.ok(v088.includes(w), w)
  const v087 = c.split(/^## 0\.8\.7 - 2026-12-14\n/m)[1]!.split(/^## 0\.8\.6/m)[0]!
  for (const w of ["Needs me", "lease", "SIGTERM", "Migration"]) assert.ok(v087.includes(w), w)
  const v086 = c.split(/^## 0\.8\.6 - 2026-12-14\n/m)[1]!.split(/^## 0\.8\.5/m)[0]!
  for (const w of ["Needs me", "blocker", "Migration"]) assert.ok(v086.includes(w), w)
  const v085 = c.split(/^## 0\.8\.5 - 2026-12-14\n/m)[1]!.split(/^## 0\.8\.4/m)[0]!
  for (const w of ["Chrome", "worktree", "structured"]) assert.ok(v085.includes(w), w)
  const v084 = c.split(/^## 0\.8\.4 - 2026-12-14\n/m)[1]!.split(/^## 0\.8\.3/m)[0]!
  for (const w of ["Today", "env_allow", "symlink", "### Breaking"]) assert.ok(v084.includes(w), w)
  const v083 = c.split(/^## 0\.8\.3 - 2026-12-14\n/m)[1]!.split(/^## 0\.8\.2/m)[0]!
  for (const w of ["cancel", "domain", "evidence"]) assert.ok(v083.includes(w), w)
  const v082 = c.split(/^## 0\.8\.2 - 2026-12-14\n/m)[1]!.split(/^## 0\.8\.1/m)[0]!
  for (const w of ["providers", "fallback", "doctor"]) assert.ok(v082.includes(w), w)
  const v081 = c.split(/^## 0\.8\.1 - 2026-12-14\n/m)[1]!.split(/^## 0\.8\.0/m)[0]!
  for (const w of ["usage", "interrupted", "approve"]) assert.ok(v081.includes(w), w)
  assert.match(c.split(/^## 0\.8\.0 - 2026-12-14\n/m)[1]!.split(/^## 0\.7\.4/m)[0]!, /Working now[\s\S]*openboard tail[\s\S]*observability[\s\S]*linked git worktree/)
  assert.match(c.split(/^## 0\.7\.3 - 2026-12-14\n/m)[1]!.split(/^## 0\.7\.2/m)[0]!, /### Added[\s\S]*?openboard stop[\s\S]*?### Fixed[\s\S]*?provider login failure/)
  assert.match(c.split(/^## 0\.7\.1 - 2026-12-13\n/m)[1]!.split(/^## 0\.7\.0/m)[0]!, /### Changed[\s\S]*?runner is enabled by default[\s\S]*?### Fixed[\s\S]*?Doctor warns[\s\S]*?doctor --fix[\s\S]*?removes the legacy trigger/)
  assert.match(c.split(/^## 0\.7\.0 - 2026-12-13\n/m)[1]!.split(/^## 0\.6\.1/m)[0]!, /### Added[\s\S]*?openboard signal[\s\S]*?openboard stats/)
  assert.match(c.split(/^## 0\.6\.1 - 2026-12-13\n/m)[1]!.split(/^## 0\.6\.0/m)[0]!, /### Fixed[\s\S]*?principal runner[\s\S]*?### Verified[\s\S]*?two overlapping builder sessions[\s\S]*?two repositories/)
  assert.match(c.split(/^## 0\.6\.0 - 2026-12-13\n/m)[1]!.split(/^## 0\.5\.0/m)[0]!, /### Added[\s\S]*?review_notes[\s\S]*?runner\.signals\.incident_after[\s\S]*?--until[\s\S]*?rejections[\s\S]*?median lease cycle time[\s\S]*?app\.css 42 356 B[\s\S]*?app\.js 127 070 B/)
  assert.match(c, /^## 0\.4\.1 - 2026-12-12\n[\s\S]*?--field[\s\S]*?^## 0\.4\.0 - 2026-12-12$/m)
  assert.match(c, /^## 0\.4\.0 - 2026-12-12\n[\s\S]*?(?:Domains: `pm`|domain switcher)[\s\S]*?^## 0\.3\.4 - 2026-12-12$/m)
  assert.match(c, /^## 0\.3\.4 - 2026-12-12\n[\s\S]*?(?:bubblewrap|quick-jump|keyboard list cursor)[\s\S]*?^## 0\.3\.3 - 2026-12-12$/m)
  assert.match(c, /^## 0\.2\.0 - 2026-12-11$/m)
  assert.match(c, /^## 0\.1\.0 - 2026-\d\d-\d\d$/m)
  assert.match(c, /^### Known limitations$/m)
  for (const w of ["XDG", "shared by two domains", "renew", "OPENBOARD_UNSAFE_NO_SANDBOX", "UTC", "roadmap-planning", "push.clear", "t7_second_machine", "t12", "not verified"])
    assert.ok(c.includes(w), `CHANGELOG does not mention ${w}`)
})

test("the docs exist, every repository path they cite exists, and no file keeps a to-do line", () => {
  for (const d of docs) {
    assert.ok(existsSync(join(ROOT, d)), d)
    const text = read(d)
    assert.doesNotMatch(text, /\bTODO\b|\bto-do\b|\|\s*to ?do\s*\||^\s*[-*] \[ \]/im, `${d} has a to-do line`)
    for (const [, p] of text.matchAll(/`((?:src|test|spikes\/tests|spikes\/lib|docs|conformance|scripts|templates|clients)\/[A-Za-z0-9_./-]+)`/g))
      assert.ok(existsSync(join(ROOT, p!.replace(/\/$/, ""))), `${d} cites ${p}, which does not exist`)
  }
})

test("PLAN-STATUS gives every plan item its lot, merge SHA and verdict", () => {
  const t = read("docs/PLAN-STATUS.md")
  for (const sha of ["e645f00", "3aac5f5", "328b72f", "2de7379", "6e8d534", "60eae91", "a487336", "97b095a"]) assert.ok(t.includes(sha), `no ${sha}`)
  for (const lot of ["OB1", "OB2", "OB3", "OB4", "OB4b", "OB5", "OB6", "OB7", "OB8", "OB8b", "OB9"]) assert.match(t, new RegExp(`\\b${lot}\\b`), lot)
  for (const w of ["Option C", "S1", "real phone", "desktop GUI"]) assert.ok(t.includes(w), `non-goal ${w} missing`)
  const rows = t.split("\n").filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l) && !/^\|\s*(Item|Lot)\b/i.test(l))
  assert.ok(rows.length >= 11, `${rows.length} rows`)
  for (const r of rows) assert.match(r, /\b(verified|not verified)\b/i, `no verdict: ${r}`)
})

test("THREAT_MODEL and REVIEW have the required structure", () => {
  const t = read("docs/THREAT_MODEL.md")
  for (const h of ["Assets", "Actors", "Boundaries", "Threats", "Known limits"]) assert.match(t, new RegExp(`^##+ .*${h}`, "m"), h)
  for (const w of ["journal", "plugin", "provider", "owner", "compromised", "remote client", "another local process", "Tier 3", "unverified"]) assert.ok(t.toLowerCase().includes(w.toLowerCase()), `THREAT_MODEL lacks ${w}`)
  const review = read("docs/agents/REVIEW.md")
  for (const w of ["guard", "atomic", "family", "RPC", "protected path", "projection", "runner", "hash chain", "Commits are authored"]) assert.ok(review.includes(w), `REVIEW lacks ${w}`)
})

test("OPERATING covers the operator tasks and the evidence procedure", () => {
  const t = read("docs/OPERATING.md")
  for (const w of ["Start and stop", "approve", "restart", "runner", "emergency", ".board/runner.stop", "Backup", "events.ndjson", "install.json", "Restore", "opencode", "doctor", "verify", "rebuild", "corrupt", "run_all.sh", "t12_seatbelt", "rows.json", "Linux", "evidence", "push.clear", "UTC"])
    assert.ok(t.includes(w), `OPERATING lacks ${w}`)
})

test("README: what it is, prerequisites, install and a first board in 10 minutes, what the sandbox imposes", () => {
  const t = read("README.md")
  for (const w of ["Prerequisites", "Node", "22.18", "bubblewrap", "Seatbelt", "npm ci", "npm run build", "openboard init", "10 minutes", "npm run conformance", "docs/OPERATING.md", "docs/THREAT_MODEL.md"])
    assert.ok(t.includes(w), `README lacks ${w}`)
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

test("release.sh flag detection does not need --help text and empty TAR_FLAGS is set -u safe", () => {
  const bin = mkdtempSync(join(tmpdir(), "openboard-fake-tar-"))
  const fake = join(bin, "tar")
  const realTar = execFileSync("bash", ["-c", "command -v tar"], { encoding: "utf8" }).trim()
  // Fake tar: --help lists nothing; --no-* probes fail; other ops delegate to the real tar.
  writeFileSync(fake, `#!/bin/bash
case "$*" in
  *--help*) exit 0 ;;
  *--no-xattrs*|*--no-mac-metadata*) exit 1 ;;
esac
exec ${JSON.stringify(realTar)} "$@"
`, { mode: 0o755 })
  const snippet = `
set -euo pipefail
export PATH=${JSON.stringify(bin)}:$PATH
tar_supports() { tar "$1" -cf /dev/null -T /dev/null >/dev/null 2>&1; }
TAR_FLAGS=()
if tar_supports --no-xattrs; then TAR_FLAGS+=(--no-xattrs); fi
if tar_supports --no-mac-metadata; then TAR_FLAGS+=(--no-mac-metadata); fi
test "\${#TAR_FLAGS[@]}" -eq 0
tar \${TAR_FLAGS[@]+"\${TAR_FLAGS[@]}"} -cf /dev/null -T /dev/null
echo ok
`
  const r = spawnSync("bash", ["-c", snippet], { encoding: "utf8", env: process.env })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /^ok$/m)
  rmSync(bin, { recursive: true, force: true })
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

test("RELEASE.md prepares 0.13.1 and does not wait on a visual check", () => {
  const t = read("docs/RELEASE.md")
  assert.match(t, /does nothing/)
  assert.match(t, /scripts\/release\.sh/)
  assert.match(t, /sh scripts\/gate\.sh/)
  assert.match(t, /spikes\/run_all\.sh/)
  assert.match(t, /Release 0\.13\.1/)
  assert.match(t, /git tag -a v0\.13\.1/)
  assert.match(t, /git push origin v0\.13\.1/)
  assert.match(t, /Not verified/)
  assert.match(t, /desktop panel/)
  assert.doesNotMatch(t, /Do them only after the visual check/)
  assert.doesNotMatch(t, /Visual check/)
  assert.doesNotMatch(t, /Choose the language of the web page and decide OB14c/)
  const c = read("CHANGELOG.md")
  assert.match(c, /waiting: merge <branch> into <base> first/)
  assert.match(c, /A squash or rebase merge keeps the card waiting until that branch is deleted/)
  assert.match(c, /Web: all copy in English from one module/)
  assert.match(c, /D26-OB19-5: fixed/)
  assert.match(c, /D26-OB22-1/)
  const version = JSON.parse(read("package.json")).version as string
  assert.match(c, new RegExp(`^## ${version.replaceAll(".", "\\.")} - \\d{4}-\\d{2}-\\d{2}$`, "m"))
})

test("README documents the curl install, update and uninstall, and CHANGELOG lists the installer", () => {
  const t = read("README.md")
  for (const w of ["curl -fsSL https://raw.githubusercontent.com/Herklos/OpenBoard/main/install.sh | bash", "bash -s -- update", "bash -s -- uninstall", "--prefix", "--version", "--dry-run", "--force", "latest release", "PATH", ".board/"])
    assert.ok(t.includes(w), `README lacks ${w}`)
  assert.match(read("CHANGELOG.md"), /install\.sh/)
})
