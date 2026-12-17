import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ROOT } from "../helpers.ts"
import { readFileSync } from "node:fs"
import { boardTab, stageOf } from "../../src/board-stage.ts"
import { familyOf, loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { recordUsage, todayUsage } from "../../src/stats.ts"
import { SEED_AT } from "../../scripts/readme-shots/cards.mjs"
import { heroClock } from "../../scripts/readme-shots/record.mjs"
import {
  BAND_PX,
  FALLBACKS,
  FRAMES,
  HERO,
  HERO_BEATS,
  OUTPUTS,
  SECTIONS,
  SOCIAL,
  STILL,
  assertBytes,
  bandCss,
  boardHeight,
  captureJobs,
  concatList,
  encodeCommand,
  frameCount,
  needsShotText,
  selectedFrameIndexes,
} from "../../scripts/readme-shots/plan.mjs"
import { DEMO_MODELS, fileHero, reopen, seedDemo } from "../../scripts/readme-shots/seed.mjs"

test("readme hero storyboard is a 12s loop at 12 fps", () => {
  assert.equal(HERO.width, 1440)
  assert.equal(HERO.height, 810)
  assert.equal(HERO.gifWidth, 1200)
  assert.equal(HERO.quality, 80)
  assert.equal(HERO.fps, 12)
  assert.equal(HERO.seconds, 12)
  assert.equal(HERO.maxBytes, 5_000_000)
  assert.equal(frameCount(HERO), 144)
  assert.deepEqual(FALLBACKS, [
    { gifWidth: 1080, fps: 12 },
    { gifWidth: 1080, fps: 10 },
  ])
  assert.deepEqual(FRAMES.map((row) => [row.t0, row.t1, row.caption]), [
    [0, 1.5, "OpenBoard: a local board where agents do the work"],
    [1.5, 3, "You add a task"],
    [3, 7, "A builder agent picks it up in its own worktree"],
    [7, 8.5, "A reviewer from another model family checks it"],
    [8.5, 10.2, "You approve with one click"],
    [10.2, 12, "Approved. Every step is in the repo’s journal."],
  ])
  assert.equal(FRAMES[0].t0, 0)
  assert.equal(FRAMES.at(-1).t1, HERO.seconds)
  for (let i = 1; i < FRAMES.length; i++) assert.equal(FRAMES[i].t0, FRAMES[i - 1].t1)
})

test("readme stills are 1100px crops in both themes under 350KB", () => {
  assert.equal(STILL.width, 1100)
  assert.equal(STILL.dpr, 2)
  assert.equal(STILL.maxBytes, 350_000)
  assert.deepEqual(SECTIONS.map((row) => row.id), ["drawer", "needs", "activity", "cli"])
  for (const row of SECTIONS) assert.deepEqual(row.themes, ["dark", "light"])
  assert.deepEqual(SOCIAL, { width: 1280, height: 640, theme: "light" })
})

function binOnPath(name) {
  const path = process.env.PATH ?? ""
  return path.split(":").some((dir) => dir && existsSync(join(dir, name)))
}

test("the 10 fps fallback keeps a frame only when its time bucket changes", () => {
  const indexes = selectedFrameIndexes(HERO.fps * HERO.seconds, HERO.fps, 10)
  assert.equal(indexes.length, 120)
  assert.deepEqual(indexes.slice(0, 4), [0, 2, 3, 4])
  const frames = indexes.map((index) => `/frames/${String(index).padStart(3, "0")}.png`)
  const list = concatList(frames, 10)
  assert.match(list, /000\.png/)
  assert.equal(list.includes("001.png"), false)
  assert.match(list, /002\.png/)
  const cmd = encodeCommand({ bin: "ffmpeg", out: "hero.gif", fps: 10, width: 1080, quality: 80, frames, listFile: "hero.concat.txt" })
  assert.equal(cmd[0], "ffmpeg")
  assert.ok(cmd.includes("-f"))
  assert.ok(cmd.includes("concat"))
  assert.ok(cmd.includes("hero.concat.txt"))
  assert.equal(cmd.some((part) => String(part).includes("%03d")), false)
  assert.ok(cmd.includes("hero.gif"))
})

test("gifski is preferred and ffmpeg is the fallback encoder", () => {
  const gifski = encodeCommand({ bin: "gifski", out: "hero.gif", fps: 12, width: 1200, quality: 80, frames: ["a.png"] })
  assert.equal(gifski[0], "gifski")
  assert.ok(gifski.includes("--quality"))
  assert.ok(gifski.includes("80"))
  assert.ok(gifski.includes("--width"))
  assert.ok(gifski.includes("1200"))
  const ffmpeg = encodeCommand({ bin: "ffmpeg", out: "hero.gif", fps: 12, width: 1200, quality: 80, frames: ["a.png", "b.png"] })
  assert.equal(ffmpeg[0], "ffmpeg")
  assert.ok(ffmpeg.includes("hero.gif"))
})

test("the seeded demo board is deterministic and matches the README cards", async () => {
  const dirA = mkdtempSync(join(tmpdir(), "ob-readme-seed-a-"))
  const dirB = mkdtempSync(join(tmpdir(), "ob-readme-seed-b-"))
  const a = await seedDemo(dirA)
  const b = await seedDemo(dirB)
  assert.equal(a.hash, b.hash)
  const board = Board.openReadOnly(join(dirA, ".board/log/events.ndjson"), loadConfig(join(dirA, ".board")))
  const byId = new Map([...board.records()].map((record) => [record.id, record]))
  assert.equal(byId.get("T-16")?.title, "Compact numbers: 3 significant digits")
  assert.equal(byId.get("T-17")?.title, "Saved views in .board/views.yaml")
  assert.equal(byId.get("T-17")?.run.phase, "done")
  assert.equal(byId.get("T-19")?.title, "Compare SQLite FTS and a JSON index")
  assert.equal(byId.get("T-19")?.run.pending?.reason?.options?.length, 3)
  assert.equal(byId.get("T-21")?.title, "Retry handoffs when the board opens")
  assert.equal(byId.get("T-24")?.title, "Rate-limit POST /api/action")
  assert.equal(byId.get("T-24")?.run.phase, "awaiting_approval")
  assert.equal(byId.get("T-25")?.title, "Export the board as Markdown")
  assert.equal(byId.get("T-26")?.title, "Keyboard: j and k move between cards")
  const spent = recordUsage(board.events)
  assert.equal(Math.round((spent.get("T-24")?.cost_usd ?? 0) * 100), 38)
  assert.equal(Math.round((spent.get("T-19")?.cost_usd ?? 0) * 100), 64)
  const today = todayUsage(board.events, new Date(a.at))
  assert.equal(Math.round((today.cost as number) * 100), 213)
  board.close()
  const families = loadConfig(join(dirA, ".board")).families
  const seen = new Set<string>()
  for (const model of Object.values(DEMO_MODELS)) {
    const family = familyOf(model, families)
    assert.equal(family.startsWith("unknown:"), false, model)
    seen.add(family)
  }
  assert.equal(seen.size, 3)
})

test("the hero task is absent at rest and appears in Draft when it is filed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-readme-rest-"))
  const seeded = await seedDemo(dir, { stage: "rest" })
  const before = Board.openReadOnly(join(dir, ".board/log/events.ndjson"), loadConfig(join(dir, ".board")))
  assert.equal([...before.records()].some((record) => record.title.includes("Rate-limit")), false)
  before.close()
  const clock = { ms: Date.parse(seeded.at), now() { return new Date(this.ms) }, step() { this.ms += 1000 } }
  const board = reopen(dir, () => clock.now())
  const id = fileHero(board, dir, clock)
  assert.equal(stageOf(board.get(id), board.config, clock.now()), "draft")
  const add = FRAMES.find((row) => row.caption === "You add a task")
  const fileBeat = HERO_BEATS.find((beat) => beat.name === "file")
  assert.ok(fileBeat)
  assert.ok(fileBeat.t >= add.t0 && fileBeat.t < add.t1)
  assert.equal(HERO_BEATS[0].name, "file")
  board.close()
})

test("the seeded board keeps cancelled filler off the board", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-readme-clean-"))
  const seeded = await seedDemo(dir)
  const board = Board.openReadOnly(join(dir, ".board/log/events.ndjson"), loadConfig(join(dir, ".board")))
  const tab = boardTab(board, { now: new Date(seeded.at) })
  assert.equal(tab.offscreen.cancelled, 0)
  assert.equal(tab.offscreen.failed, 0)
  const titles = tab.columns.flatMap((column) => column.cards.map((card) => card.title))
  assert.equal(titles.some((title) => title.startsWith("Earlier chore")), false)
  board.close()
})

test("the caption band is the 80px below a 730px board", () => {
  assert.equal(BAND_PX, 80)
  assert.equal(boardHeight(HERO), 730)
  assert.equal(boardHeight(HERO) + BAND_PX, HERO.height)
  const css = bandCss(HERO)
  assert.match(css, /top:730px/)
  assert.match(css, /height:730px/)
  assert.doesNotMatch(css, /bottom:\s*0/)
})

test("each still and the hero are shot from their own fresh seed", () => {
  const jobs = captureJobs()
  const stills = jobs.filter((job) => job.kind === "still")
  assert.equal(stills.length, SECTIONS.length * 2)
  for (const job of stills) assert.equal(job.seed, "full")
  assert.equal(jobs.filter((job) => job.kind === "social").length, 1)
  for (const job of jobs.filter((job) => job.kind !== "hero")) assert.equal(job.seed, "full")
  assert.deepEqual(jobs.at(-1), { kind: "hero", seed: "rest" })
  assert.equal(new Set(jobs.map((job) => job.kind + job.seed + (job.id ?? "") + (job.theme ?? ""))).size, jobs.length)
  const readme = readFileSync(join(ROOT, "scripts/readme-shots/README.md"), "utf8")
  assert.match(readme, /runner pill stays Paused/)
  assert.match(readme, /server_started/)
  assert.equal(needsShotText("Approve\nReject\nSQLite"), true)
  assert.equal(needsShotText("Approve queued\nCancel"), false)
})

test("hero captions name behavior this release already has", () => {
  const expected = [
    "OpenBoard: a local board where agents do the work",
    "You add a task",
    "A builder agent picks it up in its own worktree",
    "A reviewer from another model family checks it",
    "You approve with one click",
    "Approved. Every step is in the repo’s journal.",
  ]
  assert.deepEqual(FRAMES.map((row) => row.caption), expected)
})

test("readme regeneration seeds the board at the frozen seed time", () => {
  const src = readFileSync(join(ROOT, "scripts/readme-shots/run.mjs"), "utf8")
  assert.match(src, /SEED_AT/)
  assert.equal(src.includes("new Date().toISOString()"), false)
  assert.equal(SEED_AT, "2026-12-17T12:00:00.000Z")
})

test("the hero recording clock starts on the seed and steps one frame", () => {
  const clock = heroClock()
  assert.equal(clock.now().toISOString(), SEED_AT)
  clock.step()
  assert.equal(clock.date().getTime() - Date.parse(SEED_AT), Math.trunc(1000 / 12))
})

test("the size guard fails when a file is over its budget", () => {
  assert.throws(() => assertBytes(HERO.maxBytes + 1, HERO.maxBytes, "hero.gif"), /hero\.gif/)
  assert.throws(() => assertBytes(STILL.maxBytes + 1, STILL.maxBytes, "drawer-dark.png"), /drawer-dark/)
  assert.doesNotThrow(() => assertBytes(STILL.maxBytes, STILL.maxBytes, "ok.png"))
})

test("README images stay on the allow-list", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8")
  const used = [...readme.matchAll(/docs\/img\/[A-Za-z0-9._-]+/g)].map((match) => match[0])
  assert.ok(used.length >= OUTPUTS.length)
  for (const path of used) assert.ok(OUTPUTS.includes(path), path)
  for (const path of OUTPUTS) assert.ok(used.includes(path), path)
  assert.match(readme, /<picture>/)
  assert.match(readme, /alt="/)
})

test("readme-shots encode writes a gif from png frames", { skip: !binOnPath("gifski") && !binOnPath("ffmpeg") && "neither gifski nor ffmpeg is on PATH" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-readme-frames-"))
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
  writeFileSync(join(dir, "000.png"), png)
  writeFileSync(join(dir, "001.png"), png)
  const out = join(dir, "hero.gif")
  const child = spawn(process.execPath, [join(ROOT, "scripts/readme-shots.mjs"), "encode", dir, out], { cwd: ROOT })
  const code = await new Promise((resolve) => child.on("exit", resolve))
  assert.equal(code, 0)
  const { readFileSync } = await import("node:fs")
  const gif = readFileSync(out)
  assert.match(gif.subarray(0, 6).toString("ascii"), /^GIF8/)
  assert.ok(gif.length < 5_000_000)
})

test("readme-shots encode names gifski and ffmpeg when both are missing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ob-readme-frames-"))
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
  writeFileSync(join(dir, "000.png"), png)
  const out = join(dir, "hero.gif")
  const child = spawn(process.execPath, [join(ROOT, "scripts/readme-shots.mjs"), "encode", dir, out], {
    cwd: ROOT,
    env: { ...process.env, PATH: "" },
  })
  let err = ""
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => { err += chunk })
  const code = await new Promise((resolve) => child.on("exit", resolve))
  assert.notEqual(code, 0)
  assert.match(err, /gifski/)
  assert.match(err, /ffmpeg/)
})
