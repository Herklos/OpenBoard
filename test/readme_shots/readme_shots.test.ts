import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { ROOT } from "../helpers.ts"
import { boardTab } from "../../src/board-stage.ts"
import { familyOf, loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { recordUsage, todayUsage } from "../../src/stats.ts"
import { DEMO_MODELS, seedDemo } from "../../scripts/readme-shots/seed.mjs"


function binOnPath(name) {
  const path = process.env.PATH ?? ""
  return path.split(":").some((dir) => dir && existsSync(join(dir, name)))
}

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

