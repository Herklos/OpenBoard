import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { desktopPluginStatus, tuiPluginStatus } from "../src/install.ts"
import { opencodeDirs } from "../src/sandbox.ts"
import { approvalHowTo, groupBoard, recordDetail, recordLine } from "../clients/shared/board.ts"

const r = (id: string, status: string, phase: string, title = "Title " + id) => ({ id, kind: "task", title, status, phase, body: "details of " + id })

test("the board view lists Needs you first, then the other statuses, and never repeats a record", () => {
  const all = [r("T-1", "open", "queued"), r("S-1", "open", "awaiting_approval"), r("T-2", "done", "done"), r("T-3", "held", "held"), r("T-4", "approved", "done")]
  const groups = groupBoard(all, [all[1]!, all[3]!])
  assert.deepEqual(groups.map((g) => g.title), ["Needs you", "open", "approved", "done"])
  assert.deepEqual(groups.map((g) => g.records.map((x) => x.id)), [["S-1", "T-3"], ["T-1"], ["T-4"], ["T-2"]])
  assert.deepEqual(groupBoard([], []), [])
  assert.match(recordLine(r("S-1", "open", "awaiting_approval", "Retries")), /S-1.*Retries.*awaiting_approval/)
  const d = recordDetail({ ...r("S-1", "open", "awaiting_approval"), step: "gate:human", links: [{ type: "depends_on", direction: "out", target: "S-0" }], tags: ["a"] } as never)
  assert.match(d, /details of S-1/)
  assert.match(approvalHowTo(r("S-1", "open", "awaiting_approval")), /\/approve S-1 approve/)
})

test("the TUI bundle is built, plain, and imports nothing from the project", async () => {
  const f = join(built(), "tui.js")
  const src = readFileSync(f, "utf8")
  assert.deepEqual([...src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]!).filter((s) => !s.startsWith("node:")), [])
  const p = (await import(f)).default
  assert.equal(p.id, "openboard.view")
  assert.equal(typeof p.setup, "function")
})

test("init --clients needs an explicit --client-config, installs only the TUI part there and prints the line to add", () => {
  const p = tmpProject()
  const none = p.cli(["init", "--clients"])
  assert.equal(none.code, 1)
  assert.match(none.out, /--client-config/)
  assert.deepEqual(readdirSync(p.dir), [])
  const dest = join(tmp(), "client-config")
  mkdirSync(dest)
  writeFileSync(join(dest, "cli.json"), '{"plugins":["keep"]}')
  const home = tmp()
  const ok = p.cli(["init", "--clients", "--client-config", dest], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "" })
  assert.equal(ok.code, 0, ok.out)
  assert.ok(existsSync(join(dest, "openboard/tui.js")))
  const real = realpathSync(dest)
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const def = opencodeDirs({ HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "" })[0]!
  assert.ok(ok.out.includes(`Default: ${def}`), ok.out)
  assert.match(ok.out, new RegExp(`"plugins": \\["${esc(join(real, "openboard"))}"\\]`))
  assert.equal(readFileSync(join(dest, "cli.json"), "utf8"), '{"plugins":["keep"]}')
  assert.deepEqual(readdirSync(p.dir), [])
  assert.equal(p.cli(["init", "--clients", "--client-config", dest]).code, 0)
  assert.equal(p.cli(["init", "--clients", "--client-config", join(dest, "missing")]).code, 1)
})

test("doctor tui plugin line is not installed, installed, or a stale bundle", () => {
  const bundle = join(built(), "tui.js")
  const home = tmp()
  const installed = join(home, ".config", "opencode", "openboard", "tui.js")
  assert.equal(tuiPluginStatus(bundle, installed), "not installed")
  const p = tmpProject()
  const missing = p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" })
  assert.match(missing.out, /warn\s+tui plugin: not installed/)
  const dest = join(home, ".config", "opencode")
  mkdirSync(dest, { recursive: true })
  const placed = p.cli(["init", "--clients", "--client-config", dest], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "" })
  assert.equal(placed.code, 0, placed.out)
  assert.equal(tuiPluginStatus(bundle, installed), "installed")
  assert.match(p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" }).out, /ok\s+tui plugin: installed/)
  writeFileSync(installed, readFileSync(installed, "utf8") + "\n")
  assert.equal(tuiPluginStatus(bundle, installed), "bundle version/hash differs from the package")
  assert.match(p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" }).out, /warn\s+tui plugin: bundle version\/hash differs from the package/)
})

test("/needs-you and /approve rely on board_list and the approval form or the owner agent", () => {
  const needs = readFileSync(join(ROOT, "templates/opencode/commands/needs-you.md"), "utf8")
  assert.match(needs, /board_list/)
  assert.match(needs, /needs_you/)
  assert.match(needs, /approval form/i)
  const approve = readFileSync(join(ROOT, "templates/opencode/commands/approve.md"), "utf8")
  assert.match(approve, /board_list/)
  assert.match(approve, /board_decide/)
  assert.match(approve, /approval form/i)
})

test("doctor desktop plugin line is installed or not, and never says the app ran", () => {
  const home = tmp()
  const installed = join(home, ".config", "opencode", "openboard", "gui.js")
  assert.equal(desktopPluginStatus(installed), "not installed")
  const p = tmpProject()
  const missing = p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" })
  assert.match(missing.out, /warn\s+desktop plugin: not installed/)
  assert.doesNotMatch(missing.out, /desktop plugin:.*(?:works|fonctionne)/i)
  mkdirSync(dirname(installed), { recursive: true })
  writeFileSync(installed, "bundle-bytes")
  assert.match(desktopPluginStatus(installed), /^installed, bundle [0-9a-f]{12}$/)
  const ok = p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" })
  assert.match(ok.out, /ok\s+desktop plugin: installed, bundle [0-9a-f]{12}/)
  assert.doesNotMatch(ok.out, /desktop plugin:.*(?:works|fonctionne)/i)
})
