import assert from "node:assert/strict"
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { enforceReadTools, SandboxError, type ReadProbe } from "../../src/sandbox.ts"
import { guardReadFailure } from "../../src/stall/read-hook.ts"

const tools = ["grep", "glob"] as const

function tree() {
  const root = mkdtempSync(join(tmpdir(), "ob-stall-"))
  const outside = mkdtempSync(join(tmpdir(), "ob-stall-out-"))
  mkdirSync(join(root, "src"))
  writeFileSync(join(root, "src", "ok.txt"), "ok")
  mkdirSync(join(root, "node_modules", "pkg"), { recursive: true })
  symlinkSync(join(root, "missing-target"), join(root, "node_modules", "pkg", "broken"))
  mkdirSync(join(root, ".git"))
  symlinkSync(join(outside, "nope"), join(root, ".git", "broken"))
  return { root, outside }
}

test("a broken in-project symlink under node_modules is skipped", () => {
  const { root, outside } = tree()
  try {
    for (const tool of tools) {
      assert.doesNotThrow(() => enforceReadTools({
        sandbox: "on", role: "builder", tool, root,
        input: tool === "grep" ? { pattern: "ok", path: root } : { pattern: "**/*", path: root },
      }))
    }
    assert.doesNotThrow(() => enforceReadTools({
      sandbox: "on", role: "builder", tool: "read", root,
      input: { path: join(root, "node_modules", "pkg", "broken") },
    }))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test("a broken symlink whose target leaves the project is a SandboxError", () => {
  const { root, outside } = tree()
  const escape = join(root, "escape")
  symlinkSync(join(outside, "secret"), escape)
  try {
    assert.throws(
      () => enforceReadTools({ sandbox: "on", role: "builder", tool: "read", root, input: { path: escape } }),
      (err: unknown) => err instanceof SandboxError && err.code === "outside_project",
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test("a root walk skips node_modules and .git unless the start is inside them", () => {
  const { root, outside } = tree()
  const seen: string[] = []
  const fs: ReadProbe = {
    lstat(path) {
      seen.push(path)
      const st = lstatSync(path)
      return { isSymbolicLink: () => st.isSymbolicLink(), isDirectory: () => st.isDirectory(), isFile: () => st.isFile() }
    },
    readdir: (path) => readdirSync(path).map(String),
    readFile: (path) => readFileSync(path, "utf8"),
    readlink: (path) => readlinkSync(path),
    realpath: (path) => realpathSync(path),
  }
  try {
    enforceReadTools({
      sandbox: "on", role: "reviewer", tool: "glob", root, fs,
      input: { pattern: "**/*", path: root },
    })
    assert.equal(seen.some((path) => path.includes(`${join("node_modules", "pkg")}`)), false)
    assert.equal(seen.some((path) => path.includes(`${join(".git", "broken")}`)), false)
    seen.length = 0
    enforceReadTools({
      sandbox: "on", role: "reviewer", tool: "glob", root, fs,
      input: { pattern: "**/*", path: join(root, "node_modules") },
    })
    assert.ok(seen.some((path) => path.includes("pkg")))
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test("a non-SandboxError filesystem failure is not an outside_project denial", () => {
  const noted: string[] = []
  const err = Object.assign(new Error("permission"), { code: "EACCES", path: "/work/src/secret" })
  assert.throws(
    () => guardReadFailure(err, () => noted.push("denied"), (message) => new Error(JSON.stringify({ error: "outside_project", message })), () => "read, grep and glob are confined to /work"),
    (thrown: unknown) => {
      const text = thrown instanceof Error ? thrown.message : String(thrown)
      return text.includes("EACCES") && text.includes("/work/src/secret") && !text.includes("outside_project")
    },
  )
  assert.deepEqual(noted, [])
  const confined = new SandboxError("read, grep and glob are confined to /work")
  assert.throws(
    () => guardReadFailure(confined, () => noted.push("denied"), (message) => new Error(JSON.stringify({ error: "outside_project", message })), () => confined.message),
    /outside_project/,
  )
  assert.deepEqual(noted, ["denied"])
})
