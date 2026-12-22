import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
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

test("withConfigLock recovers from interrupted reaper and serializes competing processes", async () => {
  const root = mkdtempSync(join(tmpdir(), "ob-lock-"))
  try {
    mkdirSync(join(root, ".board"), { recursive: true })
    writeFileSync(join(root, ".board/config.yaml"), "version: 1\n")
    // Simulate crashed primary holder left behind
    writeFileSync(join(root, ".board/.config.lock"), JSON.stringify({ pid: 99999999, start: "0", id: "deadlock" }))

    const { spawn } = await import("node:child_process")
    const worker = `
      import { readFileSync, writeFileSync } from "node:fs";
      import { withConfigLock } from ${JSON.stringify(join(process.cwd(), "src/install.ts"))};
      const root = process.argv[1], id = process.argv[2];
      for (let i = 0; i < 4; i++) {
        withConfigLock(root, () => {
          const p = root + "/.board/counter.txt";
          const n = Number((() => { try { return readFileSync(p, "utf8").trim() } catch { return "0" } })());
          writeFileSync(p, String(n + 1));
        });
      }
      process.stdout.write(id);
    `
    const runChild = (id: string) => new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", worker, root, id], { stdio: "pipe" })
      let stderr = ""
      child.stderr.on("data", (d) => { stderr += String(d) })
      child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`child ${id} failed (${code}): ${stderr}`)))
    })
    await Promise.all([runChild("A"), runChild("B"), runChild("C")])
    assert.equal(readFileSync(join(root, ".board/counter.txt"), "utf8").trim(), "12")
    assert.equal(readFileSync(join(root, ".board/.config.lock"), "utf8"), "")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("shallow clone uses temporary fallback without persisting a random seed", () => {
  const origin = repo()
  const parent = mkdtempSync(join(tmpdir(), "ob-avatar-shallow-"))
  try {
    git(origin, "commit", "--allow-empty", "-qm", "second")
    git(parent, "clone", "-q", "--depth", "1", `file://${origin}`, "shallow")
    const shallowRoot = join(parent, "shallow")
    const before = read(shallowRoot)
    const tempSeed = ensureAvatarSeed(shallowRoot)
    assert.equal(tempSeed, fallbackAvatarSeed(shallowRoot))
    assert.equal(read(shallowRoot), before)
    git(shallowRoot, "fetch", "-q", "--unshallow")
    assert.equal(ensureAvatarSeed(shallowRoot), ensureAvatarSeed(origin))
  } finally {
    rmSync(origin, { recursive: true, force: true })
    rmSync(parent, { recursive: true, force: true })
  }
})

test("ensureAvatarSeed persists even when config.yaml has unrelated settings errors", () => {
  const root = repo()
  try {
    writeFileSync(join(root, ".board/config.yaml"), "# keep comment\nrunner:\n  unknown_invalid_key: true\n")
    const seed = ensureAvatarSeed(root)
    assert.match(seed, AVATAR_SEED)
    assert.match(read(root), new RegExp(`avatar_seed: ${seed}`))
    assert.match(read(root), /# keep comment/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("avatar_seed: null is left untouched without duplicating keys", () => {
  const root = repo()
  writeFileSync(join(root, ".board/config.yaml"), `${CONFIG}avatar_seed: null\n`)
  assert.equal(ensureAvatarSeed(root), fallbackAvatarSeed(root))
  assert.equal(read(root), `${CONFIG}avatar_seed: null\n`)
  assert.equal(loadConfig(join(root, ".board")).avatarSeed, undefined)
})

test("flow-style mapping and explicit document terminator remain valid YAML", () => {
  const flowRoot = repo()
  writeFileSync(join(flowRoot, ".board/config.yaml"), "{ lease_minutes: 40 }\n")
  const flowSeed = ensureAvatarSeed(flowRoot)
  assert.match(flowSeed, AVATAR_SEED)
  assert.equal(loadConfig(join(flowRoot, ".board")).avatarSeed, flowSeed)

  const termRoot = repo()
  writeFileSync(join(termRoot, ".board/config.yaml"), "lease_minutes: 40\n...\n")
  const termSeed = ensureAvatarSeed(termRoot)
  assert.match(termSeed, AVATAR_SEED)
  assert.equal(loadConfig(join(termRoot, ".board")).avatarSeed, termSeed)
})
