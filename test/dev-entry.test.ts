import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { tmpProject, ROOT } from "./helpers.ts"

const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string
const warning = `plugin loads from this checkout's src/plugin.ts (dev entry), not the installed openboard ${version}`

function devEntry(dir: string, spec: string) {
  const path = join(dir, ".opencode/plugins")
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, "board.ts"), `export { default } from "${spec}"\n`)
}

test("doctor warns when board.ts re-exports this checkout's src/plugin.ts", () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  assert.doesNotMatch(project.cli(["doctor"]).out, /dev entry/)
  devEntry(project.dir, "../../src/plugin.ts")
  const doctor = project.cli(["doctor"])
  assert.equal(doctor.code, 0)
  assert.match(doctor.out, new RegExp(`warn\\s+plugin:.*\\.opencode/plugins/board\\.ts.*${warning.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
  assert.match(doctor.out, /Edits to src\/ reload the plugin and end the builder's session\. Set roles\.builder\.isolation: worktree\./)
  const cfg = join(project.dir, ".board/config.yaml")
  writeFileSync(cfg, readFileSync(cfg, "utf8").replace(/class: executor\n/, "class: executor\n    isolation: worktree\n"))
  assert.doesNotMatch(project.cli(["doctor"]).out, /Edits to src\/ reload the plugin/)
  devEntry(project.dir, "./openboard.js")
  assert.doesNotMatch(project.cli(["doctor"]).out, /dev entry/)
  assert.doesNotMatch(project.cli(["doctor"]).out, /Edits to src\/ reload the plugin/)
})

test("up prints the dev-entry warning at start", async () => {
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  devEntry(project.dir, "../../src/plugin.ts")
  let out = ""
  const child = spawn(process.execPath, [join(ROOT, "src/main.ts"), "up", "--no-opencode", "--port", "0"], {
    cwd: project.dir,
    env: { ...process.env },
    stdio: ["ignore", "pipe", "pipe"],
  })
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (c) => { out += c })
  child.stderr.on("data", (c) => { out += c })
  const start = Date.now()
  while (!out.includes("OpenBoard ") && Date.now() - start < 8000) await new Promise((r) => setTimeout(r, 50))
  child.kill("SIGKILL")
  const at = out.indexOf(warning)
  const banner = out.indexOf("OpenBoard ")
  const reload = out.indexOf("Edits to src/ reload the plugin and end the builder's session. Set roles.builder.isolation: worktree.")
  assert.ok(at >= 0 && reload > at && banner > reload, out)
})

test("sync:skills copies engineering skills over a temp checkout's .opencode/skills", () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-skills-"))
  try {
    const skill = join(dir, "templates/domains/engineering/skills/plan")
    mkdirSync(skill, { recursive: true })
    writeFileSync(join(skill, "SKILL.md"), "from template\n")
    mkdirSync(join(dir, ".opencode/skills/plan"), { recursive: true })
    writeFileSync(join(dir, ".opencode/skills/plan/SKILL.md"), "stale\n")
    const r = spawnSync(process.execPath, [join(ROOT, "scripts/sync-skills.mjs"), dir], { encoding: "utf8" })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(join(dir, ".opencode/skills/plan/SKILL.md"), "utf8"), "from template\n")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
