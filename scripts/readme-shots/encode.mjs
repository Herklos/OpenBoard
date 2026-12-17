import { spawn } from "node:child_process"
import { readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { FALLBACKS, HERO, STILL, assertBytes, concatList, encodeCommand, selectedFrameIndexes } from "./plan.mjs"

function run(cmd, quiet = false) {
  return new Promise((resolve) => {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: quiet ? "ignore" : "inherit" })
    child.on("exit", (code) => resolve(code ?? 1))
    child.on("error", () => resolve(1))
  })
}

export async function hasBin(name) {
  return (await run([name, "--version"], true)) === 0 || (await run([name, "-version"], true)) === 0
}

export async function encodeHero(framesDir, out) {
  const frames = readdirSync(framesDir).filter((name) => /^\d+\.png$/.test(name)).sort().map((name) => join(framesDir, name))
  if (frames.length !== HERO.fps * HERO.seconds) throw new Error(`expected ${HERO.fps * HERO.seconds} frames, found ${frames.length}`)
  const gifski = await hasBin("gifski")
  const attempts = [{ gifWidth: HERO.gifWidth, fps: HERO.fps }, ...FALLBACKS]
  let last = 0
  for (const attempt of attempts) {
    const used = selectedFrameIndexes(frames.length, HERO.fps, attempt.fps).map((index) => frames[index])
    const bin = gifski ? "gifski" : "ffmpeg"
    if (!gifski && !(await hasBin("ffmpeg"))) throw new Error("neither gifski nor ffmpeg is installed")
    const listFile = `${out}.concat.txt`
    if (!gifski) writeFileSync(listFile, concatList(used, attempt.fps))
    const code = await run(encodeCommand({ bin, out, fps: attempt.fps, width: attempt.gifWidth, quality: HERO.quality, frames: used, listFile }))
    if (!gifski) unlinkSync(listFile)
    if (code !== 0) throw new Error(`${bin} exited ${code}`)
    last = statSync(out).size
    if (last <= HERO.maxBytes) {
      console.log(`hero.gif ${last} bytes via ${bin} ${attempt.gifWidth}px ${attempt.fps}fps`)
      return { bytes: last, bin, ...attempt }
    }
    console.error(`hero.gif ${last} bytes is over ${HERO.maxBytes}; trying a smaller encode`)
  }
  assertBytes(last, HERO.maxBytes, "hero.gif")
}

export async function compressPng(path, max = STILL.maxBytes) {
  if (await hasBin("oxipng")) {
    const code = await run(["oxipng", "-o", "4", "--strip", "safe", path])
    if (code !== 0) throw new Error(`oxipng exited ${code}`)
  }
  const bytes = statSync(path).size
  if (max) assertBytes(bytes, max, path)
  console.log(`${path} ${bytes} bytes`)
  return bytes
}
