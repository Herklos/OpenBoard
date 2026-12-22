import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { archiveFile, deleteArchivedFile, deleteWorkspaceFile, listProjectFiles, restoreFile } from "../../src/archive/files.ts"
import { codeOf, tmp } from "../helpers.ts"

function setupRepo() {
  const root = tmp()
  mkdirSync(join(root, ".git"), { recursive: true })
  writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/main\n")
  mkdirSync(join(root, ".board", "notes"), { recursive: true })
  mkdirSync(join(root, ".board", "log"), { recursive: true })
  mkdirSync(join(root, "docs"), { recursive: true })
  mkdirSync(join(root, "node_modules", "pkg"), { recursive: true })
  writeFileSync(join(root, ".board", "config.yaml"), "version: 1\n")
  writeFileSync(join(root, ".board", "log", "events.ndjson"), "")
  writeFileSync(join(root, ".board", "notes", "2026-12-22-note.md"), "# Note\n")
  writeFileSync(join(root, "docs", "spec.md"), "# Spec\n")
  writeFileSync(join(root, "README.md"), "# Hello\n")
  writeFileSync(join(root, "node_modules", "pkg", "index.js"), "")
  return root
}

test("listProjectFiles exposes allowed board notes and workspace files while excluding protected internals", () => {
  const root = setupRepo()
  const listed = listProjectFiles(root)
  const paths = listed.files.map((f) => f.path)
  assert.ok(paths.includes(".board/notes/2026-12-22-note.md"))
  assert.ok(paths.includes("docs/spec.md"))
  assert.ok(paths.includes("README.md"))
  assert.equal(paths.some((p) => p.startsWith(".git")), false)
  assert.equal(paths.includes(".board/config.yaml"), false)
  assert.equal(paths.includes(".board/log/events.ndjson"), false)
  assert.equal(paths.some((p) => p.startsWith("node_modules")), false)
  assert.deepEqual(listed.archived, [])
})

test("archiveFile moves file to .board/archive and restoreFile puts it back cleanly", () => {
  const root = setupRepo()
  const entry = archiveFile(root, "docs/spec.md")
  assert.equal(entry.originalPath, "docs/spec.md")
  assert.equal(existsSync(join(root, "docs", "spec.md")), false)

  const listed = listProjectFiles(root)
  assert.equal(listed.files.some((f) => f.path === "docs/spec.md"), false)
  assert.equal(listed.archived.length, 1)
  assert.equal(listed.archived[0]!.id, entry.id)

  // Refuses overwrite if a file already exists at originalPath
  writeFileSync(join(root, "docs", "spec.md"), "new content")
  assert.equal(codeOf(() => restoreFile(root, entry.id)), "already_exists")

  // Deleting replacement and restoring works
  deleteWorkspaceFile(root, "docs/spec.md")
  const restored = restoreFile(root, entry.id)
  assert.equal(restored.path, "docs/spec.md")
  assert.equal(readFileSync(join(root, "docs", "spec.md"), "utf8"), "# Spec\n")
  assert.equal(listProjectFiles(root).archived.length, 0)
})

test("deleteWorkspaceFile and deleteArchivedFile permanently remove allowed files", () => {
  const root = setupRepo()
  deleteWorkspaceFile(root, ".board/notes/2026-12-22-note.md")
  assert.equal(existsSync(join(root, ".board", "notes", "2026-12-22-note.md")), false)

  const archived = archiveFile(root, "README.md")
  deleteArchivedFile(root, archived.id)
  assert.equal(listProjectFiles(root).archived.length, 0)
})

test("file operations strictly enforce path containment, reject symlinks, directories, and protected files", () => {
  const root = setupRepo()
  const outside = tmp()
  writeFileSync(join(outside, "secret.txt"), "top-secret")
  symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"))
  symlinkSync(outside, join(root, "linkdir"))

  for (const bad of ["", "../outside.txt", "docs/../../outside.txt", "/etc/passwd", "a\0b"]) {
    assert.equal(codeOf(() => archiveFile(root, bad)), "invalid_path", bad)
    assert.equal(codeOf(() => deleteWorkspaceFile(root, bad)), "invalid_path", bad)
  }
  for (const prot of [".git/HEAD", ".git", ".board/config.yaml", ".board/log/events.ndjson", ".board/archive/manifest.json", "node_modules/pkg/index.js"]) {
    assert.equal(codeOf(() => archiveFile(root, prot)), "protected_path", prot)
    assert.equal(codeOf(() => deleteWorkspaceFile(root, prot)), "protected_path", prot)
  }
  assert.equal(codeOf(() => archiveFile(root, "link.txt")), "symlink_forbidden")
  assert.equal(codeOf(() => deleteWorkspaceFile(root, "link.txt")), "symlink_forbidden")
  assert.equal(codeOf(() => archiveFile(root, "linkdir/secret.txt")), "symlink_forbidden")
  assert.equal(codeOf(() => deleteWorkspaceFile(root, "linkdir/secret.txt")), "symlink_forbidden")
  assert.equal(codeOf(() => deleteWorkspaceFile(root, "docs")), "not_a_file")
  assert.equal(existsSync(join(outside, "secret.txt")), true)
})
