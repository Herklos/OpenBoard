import { test } from "node:test"
import assert from "node:assert/strict"
import { delimiter, join } from "node:path"
import { nodeOnPathDecision } from "../src/node-path.ts"

const execPath = "/opt/node/bin/node"
const bin = (manager: string) => join("/home/me", `.${manager}`, "versions", "bin")
const nodeAt = (dir: string) => join(dir, "node")

test("node on PATH is ok when env node works and the binary is not a shell-init manager", () => {
  const dir = "/usr/local/bin"
  const hit = nodeOnPathDecision({
    path: `${dir}${delimiter}/usr/bin`,
    execPath,
    envNodeOk: true,
    exists: (file) => file === nodeAt(dir),
  })
  assert.equal(hit.level, "ok")
  assert.equal(hit.detail, nodeAt(dir))
})

test("node on PATH warns for each shell-init manager and names the shim fix", () => {
  for (const manager of ["nvm", "fnm", "volta", "asdf"]) {
    const dir = bin(manager)
    const resolved = nodeAt(dir)
    const hit = nodeOnPathDecision({
      path: dir,
      execPath,
      envNodeOk: true,
      exists: (file) => file === resolved,
    })
    assert.equal(hit.level, "warn", manager)
    assert.equal(
      hit.detail,
      `node comes from ${manager} (${resolved}): programs started without your shell profile will not find it. Fix: ln -s ${execPath} ~/.local/bin/node, or add ${dir} to PATH for those programs.`,
    )
  }
})

test("node on PATH decision level is only ok or warn", () => {
  const hit = nodeOnPathDecision({
    path: "/usr/bin",
    execPath,
    envNodeOk: true,
    exists: () => false,
  })
  const level: "ok" | "warn" = hit.level
  assert.ok(level === "ok" || level === "warn")
})

test("node on PATH warns when env node --version fails and names the shim", () => {
  const hit = nodeOnPathDecision({
    path: "/usr/bin",
    execPath,
    envNodeOk: false,
    exists: () => false,
  })
  assert.equal(hit.level, "warn")
  assert.match(hit.detail, /bin\/openboard/)
  assert.match(hit.detail, /#!\/usr\/bin\/env node/)
  assert.match(hit.detail, /env node --version/)
  assert.match(hit.detail, new RegExp(`ln -s ${execPath} ~/.local/bin/node`))
})
