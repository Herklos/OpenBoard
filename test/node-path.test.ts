import { test } from "node:test"
import assert from "node:assert/strict"
import { delimiter, join } from "node:path"
import { nodeOnPathDecision } from "../src/node-path.ts"

const execPath = "/opt/node/bin/node"
const bin = (manager: string) => join("/home/me", `.${manager}`, "versions", "bin")
const nodeAt = (dir: string) => join(dir, "node")

test("node on PATH is ok for a normal binary and warns for shell-init managers", () => {
  const dir = "/usr/local/bin"
  const hit = nodeOnPathDecision({
    path: `${dir}${delimiter}/usr/bin`,
    execPath,
    envNodeOk: true,
    exists: (file) => file === nodeAt(dir),
  })
  assert.equal(hit.level, "ok")
  assert.equal(hit.detail, nodeAt(dir))

  for (const manager of ["nvm", "fnm", "volta", "asdf"]) {
    const managerDir = bin(manager)
    const resolved = nodeAt(managerDir)
    const warn = nodeOnPathDecision({
      path: managerDir,
      execPath,
      envNodeOk: true,
      exists: (file) => file === resolved,
    })
    assert.equal(warn.level, "warn", manager)
    assert.equal(
      warn.detail,
      `node comes from ${manager} (${resolved}): programs started without your shell profile will not find it. Fix: ln -s ${execPath} ~/.local/bin/node, or add ${managerDir} to PATH for those programs.`,
    )
  }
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
