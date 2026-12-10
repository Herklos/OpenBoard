import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { ROOT, built, tmp, tmpProject } from "./helpers.ts"
import { desktopPluginStatus, fishClientInit, tuiPluginStatus } from "../src/install.ts"
import { opencodeDirs } from "../src/sandbox.ts"
import { approvalHowTo, groupBoard, recordDetail, recordLine } from "../clients/shared/board.ts"
import { COLUMN_LABELS, renderViews, VIEW_MENU } from "../clients/shared/render.ts"
import { COLUMN_LABELS as viewColumns } from "../src/views.ts"

const r = (id: string, status: string, phase: string, title = "Title " + id) => ({ id, kind: "task", title, status, phase, body: "details of " + id })

test("the board view lists Needs you first, then the other statuses, and never repeats a record", () => {
  const all = [r("T-1", "open", "queued"), r("S-1", "open", "awaiting_approval"), r("T-2", "done", "done"), r("T-3", "held", "held"), r("T-4", "approved", "done")]
  const groups = groupBoard(all, [all[1]!, all[3]!])
  assert.deepEqual(groups.map((g) => g.title), ["Needs you", "open", "approved", "done"])
  assert.deepEqual(groups.map((g) => g.records.map((x) => x.id)), [["S-1", "T-3"], ["T-1"], ["T-4"], ["T-2"]])
  assert.deepEqual(groupBoard([], []), [])
  assert.deepEqual(groupBoard([r("T-1", "open", "queued")], []).map((g) => g.title), ["open"])
})

test("a record line carries id, title and phase; the detail has the body and how to approve", () => {
  assert.match(recordLine(r("S-1", "open", "awaiting_approval", "Retries")), /S-1.*Retries.*awaiting_approval/)
  const d = recordDetail({ ...r("S-1", "open", "awaiting_approval"), step: "gate:human", links: [{ type: "depends_on", direction: "out", target: "S-0" }], tags: ["a"] } as never)
  assert.match(d, /S-1/)
  assert.match(d, /details of S-1/)
  assert.match(d, /depends_on.*S-0/)
  assert.match(approvalHowTo(r("S-1", "open", "awaiting_approval")), /owner/)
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
  // The printed paths are the resolved ones (on macOS /var is /private/var), the same in both parts of the line.
  const real = realpathSync(dest)
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const def = opencodeDirs({ HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "" })[0]!
  assert.match(ok.out, /Client config dir/)
  assert.ok(ok.out.includes(`Default: ${def}`), ok.out)
  assert.ok(ok.out.includes(real), ok.out)
  assert.match(ok.out, new RegExp(`"plugins": \\["${esc(join(real, "openboard"))}"\\]`))
  assert.ok(ok.out.includes(`Add to ${join(real, "cli.json")}:`), ok.out)
  assert.equal(readFileSync(join(dest, "cli.json"), "utf8"), '{"plugins":["keep"]}')
  assert.deepEqual(readdirSync(p.dir), [])
  assert.equal(p.cli(["init", "--clients", "--client-config", dest]).code, 0)
  assert.equal(p.cli(["init", "--clients", "--client-config", join(dest, "missing")]).code, 1)
})

test("init prints the fish command, leaves client config alone, and a second init changes nothing", () => {
  const p = tmpProject()
  const marker = join(p.dir, "cli.json")
  writeFileSync(marker, "{\"plugins\":[\"keep\"]}\n")
  const fish = fishClientInit({ HOME: "/tmp/ob", XDG_CONFIG_HOME: "" })
  assert.equal(fish, 'openboard init --clients --client-config "$HOME/.config/opencode"')
  assert.equal(fishClientInit({ XDG_CONFIG_HOME: "/abs/cfg" }), 'openboard init --clients --client-config "$XDG_CONFIG_HOME/opencode"')
  const first = p.cli(["init", p.dir], { HOME: tmp(), XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "" })
  assert.equal(first.code, 0, first.out)
  assert.ok(first.out.includes(fish), first.out)
  assert.equal(existsSync(join(p.dir, ".opencode/plugins/openboard/tui.js")), false)
  assert.equal(readFileSync(marker, "utf8"), "{\"plugins\":[\"keep\"]}\n")
  const hash = (dir: string) => createHash("sha256").update(readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort()
    .map((f) => f + "\0" + readFileSync(f).toString("hex")).join("\n")).digest("hex")
  const before = hash(p.dir)
  const second = p.cli(["init", p.dir], { HOME: tmp(), XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "" })
  assert.equal(second.code, 0, second.out)
  assert.ok(second.out.includes(fish), second.out)
  assert.match(second.out, /0 created/)
  assert.equal(hash(p.dir), before)
  assert.equal(readFileSync(marker, "utf8"), "{\"plugins\":[\"keep\"]}\n")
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
  const ok = p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" })
  assert.match(ok.out, /ok\s+tui plugin: installed/)
  writeFileSync(installed, readFileSync(installed, "utf8") + "\n")
  assert.equal(tuiPluginStatus(bundle, installed), "bundle version/hash differs from the package")
  const stale = p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" })
  assert.match(stale.out, /warn\s+tui plugin: bundle version\/hash differs from the package/)
  assert.equal(p.cli(["init", "--clients", "--client-config", dest]).code, 0)
  assert.equal(readFileSync(installed, "utf8"), readFileSync(bundle, "utf8"))
})

test("the release archive keeps dist/tui.js and install.sh deposits it", () => {
  assert.match(readFileSync(join(ROOT, "scripts/build.mjs"), "utf8"), /tui:/)
  assert.match(readFileSync(join(ROOT, "scripts/release.sh"), "utf8"), /dist\/tui\.js/)
  assert.match(readFileSync(join(ROOT, "install.sh"), "utf8"), /dist\/tui\.js/)
  assert.ok(existsSync(join(built(), "tui.js")))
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

test("the GUI and the TUI import the same render module and the same view names", () => {
  const gui = readFileSync(join(ROOT, "clients/gui/index.ts"), "utf8")
  const tui = readFileSync(join(ROOT, "clients/tui/index.ts"), "utf8")
  for (const src of [gui, tui]) {
    assert.match(src, /from "\.\.\/shared\/render\.ts"/)
    assert.match(src, /\bVIEW_MENU\b/)
    assert.match(src, /\brenderViews\b/)
    assert.doesNotMatch(src, /queued:\s*"Queued"/)
  }
  assert.match(tui, /\bCOLUMN_LABELS\b/)
  assert.deepEqual(COLUMN_LABELS, viewColumns)
  assert.deepEqual(VIEW_MENU.map(([id]) => id), ["needs", "board", "agents", "failures", "roadmap", "release", "activity"])
  assert.equal(COLUMN_LABELS.needs_you, "Needs you")
  const rendered = renderViews({
    board: { kind: "task", columns: [{ id: "needs_you", cards: [] }] },
  })
  assert.match(rendered, /Needs you/)
  assert.doesNotMatch(gui + tui, /Needs yu/)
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
  const detail = desktopPluginStatus(installed)
  assert.match(detail, /^installed, bundle [0-9a-f]{12}$/)
  const ok = p.cli(["doctor"], { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", XDG_STATE_HOME: "", PATH: "/usr/bin:/bin" })
  assert.match(ok.out, /ok\s+desktop plugin: installed, bundle [0-9a-f]{12}/)
  assert.doesNotMatch(ok.out, /desktop plugin:.*(?:works|fonctionne)/i)
})

test("the clients type-check, and the GUI part compiles to a bundle", async () => {
  const tsc = spawnSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", join(ROOT, "clients/tsconfig.json")], { encoding: "utf8" })
  assert.equal(tsc.status, 0, tsc.stdout + tsc.stderr)
  const { build } = await import("esbuild")
  const r = await build({ entryPoints: [join(ROOT, "clients/gui/index.ts")], bundle: true, write: false, format: "esm", platform: "neutral", external: ["@opencode/*", "solid-js", "solid-js/*", "effect", "effect/*"], logLevel: "silent" })
  assert.ok(r.outputFiles[0]!.text.includes("needs-you"))
  assert.match(readFileSync(join(ROOT, "clients/gui/README.md"), "utf8"), /UNVERIFIED \(no desktop\)/)
})
