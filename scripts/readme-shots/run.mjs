import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { SEED_AT } from "./cards.mjs"
import { encodeHero } from "./encode.mjs"
import { captureJobs } from "./plan.mjs"
import { recordHero } from "./record.mjs"
import { seedDemo } from "./seed.mjs"
import { captureJob } from "./stills.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const img = join(root, "docs/img")
const main = join(root, "src/main.ts")

function startWeb(cwd) {
  const child = spawn(process.execPath, [main, "web", "--port", "0"], { cwd })
  let out = ""
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (chunk) => { out += chunk })
  child.stderr.on("data", (chunk) => { out += chunk })
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(out || "web did not print a URL")), 8000)
    const look = () => {
      const match = out.match(/http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]+/)
      if (!match) return
      clearTimeout(timer)
      resolve(match[0])
    }
    child.stdout.on("data", look)
    child.stderr.on("data", look)
  })
  return { child, url }
}

mkdirSync(img, { recursive: true })
const at = SEED_AT
for (const job of captureJobs()) {
  const dir = mkdtempSync(join(tmpdir(), `ob-readme-${job.kind}-`))
  await seedDemo(dir, { at, stage: job.seed })
  const web = startWeb(dir)
  const page = await web.url
  const frames = job.kind === "hero" ? mkdtempSync(join(tmpdir(), "ob-readme-frames-")) : ""
  try {
    if (job.kind === "hero") {
      await recordHero({ url: page, project: dir, framesDir: frames })
      await encodeHero(frames, join(img, "hero.gif"))
    } else {
      await captureJob({ url: page, project: dir, outDir: img, job })
    }
  } finally {
    web.child.kill("SIGTERM")
    if (frames) rmSync(frames, { recursive: true, force: true })
  }
}
console.log("wrote docs/img")
