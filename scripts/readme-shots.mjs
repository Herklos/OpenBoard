import { spawn } from "node:child_process"
import { readdirSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { concatList, encodeCommand } from "./readme-shots/plan.mjs"

function run(cmd) {
  return new Promise((resolve) => {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: "inherit" })
    child.on("exit", (code) => resolve(code ?? 1))
    child.on("error", () => resolve(1))
  })
}

const [, , mode, framesDir, out] = process.argv
if (mode !== "encode" || !framesDir || !out) {
  console.error("usage: node scripts/readme-shots.mjs encode <frames-dir> <out.gif>")
  process.exit(1)
}
const frames = readdirSync(framesDir).filter((name) => name.endsWith(".png")).sort().map((name) => join(framesDir, name))
if (frames.length === 0) {
  console.error("no png frames")
  process.exit(1)
}
const gifski = await run(["gifski", "--version"]) === 0
const ffmpeg = gifski ? false : await run(["ffmpeg", "-version"]) === 0
if (!gifski && !ffmpeg) {
  console.error("readme-shots encode needs gifski or ffmpeg on PATH; neither gifski nor ffmpeg was found")
  process.exit(1)
}
const bin = gifski ? "gifski" : "ffmpeg"
const fps = 12
const listFile = `${out}.concat.txt`
if (bin === "ffmpeg") writeFileSync(listFile, concatList(frames, fps))
const code = await run(encodeCommand({ bin, out, fps, width: 1200, quality: 80, frames, listFile }))
if (bin === "ffmpeg") unlinkSync(listFile)
process.exit(code)
