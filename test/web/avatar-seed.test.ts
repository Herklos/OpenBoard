import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { AVATAR_SEED, ensureAvatarSeed, fallbackAvatarSeed } from "../../src/web/avatar-seed.ts"
import { loadConfig } from "../../src/config.ts"

const CONFIG = "# keep this comment\nlease_minutes: 40\n"
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" })
function repo(commit = true): string {
  const root = mkdtempSync(join(tmpdir(), "ob-avatar-"))
  mkdirSync(join(root, ".board"))
  writeFileSync(join(root, ".board/config.yaml"), CONFIG)
  git(root, "init", "-q")
  if (commit) { git(root, "add", "."); git(root, "commit", "-qm", `first ${root}`) }
  return root
}
const read = (root: string) => readFileSync(join(root, ".board/config.yaml"), "utf8")

test("the first writable start saves a seed and keeps the rest of the file", () => {
  const root = repo(), seed = ensureAvatarSeed(root)
  assert.match(seed, AVATAR_SEED)
  assert.equal(read(root), `${CONFIG}avatar_seed: ${seed}\n`)
  assert.equal(loadConfig(join(root, ".board")).avatarSeed, seed)
})
test("restarts and new commits never change it", () => {
  const root = repo(), seed = ensureAvatarSeed(root), file = read(root)
  git(root, "commit", "-qam", "second")
  assert.equal(ensureAvatarSeed(root), seed)
  assert.equal(read(root), file)
})
test("two clones that start before anyone commits the seed agree", () => {
  const root = repo(), other = mkdtempSync(join(tmpdir(), "ob-avatar-clone-"))
  git(other, "clone", "-q", root, "copy")
  assert.equal(ensureAvatarSeed(join(other, "copy")), ensureAvatarSeed(root))
})
test("a read-only page shows the seed that a writable start would save", () => {
  const root = repo()
  assert.equal(fallbackAvatarSeed(root), ensureAvatarSeed(root))
})
test("a repo with no commits gets a random seed, saved once", () => {
  const root = repo(false), seed = ensureAvatarSeed(root)
  assert.match(seed, AVATAR_SEED)
  assert.equal(ensureAvatarSeed(root), seed)
})
test("a malformed value is left alone, ignored, and never breaks the config", () => {
  const root = repo()
  writeFileSync(join(root, ".board/config.yaml"), `${CONFIG}avatar_seed: hello\n`)
  assert.equal(loadConfig(join(root, ".board")).avatarSeed, undefined)
  assert.equal(ensureAvatarSeed(root), fallbackAvatarSeed(root))
  assert.match(read(root), /avatar_seed: hello/)
})

test("a symlinked .board directory is never written through outside the repo", () => {
  const outside = mkdtempSync(join(tmpdir(), "ob-avatar-outside-"))
  writeFileSync(join(outside, "config.yaml"), CONFIG)
  const root = mkdtempSync(join(tmpdir(), "ob-avatar-sym-"))
  symlinkSync(outside, join(root, ".board"))
  git(root, "init", "-q")
  const seed = ensureAvatarSeed(root)
  assert.equal(seed, fallbackAvatarSeed(root))
  assert.equal(readFileSync(join(outside, "config.yaml"), "utf8"), CONFIG)
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

test("ensureAvatarSeed preserves existing config.yaml file permissions", () => {
  const root = repo()
  const cfg = join(root, ".board/config.yaml")
  chmodSync(cfg, 0o600)
  const seed = ensureAvatarSeed(root)
  assert.match(seed, AVATAR_SEED)
  assert.equal(statSync(cfg).mode & 0o777, 0o600)
  rmSync(root, { recursive: true, force: true })
})
