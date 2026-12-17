import { spawn } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { acquireLock } from "../../src/lock.ts"
import { needsShotText, SOCIAL, STILL } from "./plan.mjs"
import { launchChrome, metrics, png, withHash } from "./chrome.mjs"
import { cliTranscript, terminalPage } from "./cli.mjs"
import { compressPng } from "./encode.mjs"

function scale(src, dest, width) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-y", "-i", src, "-vf", `scale=${width}:-1`, dest], { stdio: "ignore" })
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg scale exited ${code}`)))
    child.on("error", reject)
  })
}

async function waitFor(session, needle) {
  const until = Date.now() + 8000
  let text = ""
  while (Date.now() < until) {
    text = String(await session.evalJs("document.body.innerText") ?? "")
    if (text.includes(needle)) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`did not see ${needle}: ${text.slice(0, 400)}`)
}

async function save(session, dest, width) {
  const raw = await png(session.send)
  const dir = mkdtempSync(join(tmpdir(), "ob-readme-still-"))
  const shot = join(dir, "shot.png")
  writeFileSync(shot, raw)
  await scale(shot, dest, width)
  await compressPng(dest)
}

const SHOTS = {
  drawer: ["#/board&card=T-24", "Rate-limit POST /api/action"],
  needs: ["#/needs", "SQLite"],
  activity: ["#/activity", "items"],
  cli: ["", "openboard approve"],
}

export async function captureJob({ url, project, outDir, job }) {
  const lock = acquireLock(join(project, ".board/log"))
  const session = await launchChrome()
  try {
    if (job.kind === "social") {
      await session.send("Page.addScriptToEvaluateOnNewDocument", { source: `try{localStorage.setItem("openboard-scheme","light")}catch(e){}` })
      await metrics(session.send, SOCIAL.width, SOCIAL.height, 1)
      await session.send("Page.navigate", { url: withHash(url, "#/board") })
      await waitFor(session, "Rate-limit")
      const social = join(outDir, "social.png")
      writeFileSync(social, await png(session.send))
      await compressPng(social, 0)
      return
    }
    const theme = job.theme
    await session.send("Page.addScriptToEvaluateOnNewDocument", { source: `try{localStorage.setItem("openboard-scheme","${theme}")}catch(e){}` })
    await metrics(session.send, STILL.width, 720, STILL.dpr)
    if (job.id === "cli") {
      const html = terminalPage(await cliTranscript(project), theme)
      await session.send("Page.navigate", { url: `data:text/html;charset=utf-8,${encodeURIComponent(html)}` })
      await waitFor(session, SHOTS.cli[1])
    } else {
      const [hash, needle] = SHOTS[job.id]
      await session.send("Page.navigate", { url: withHash(url, hash) })
      await waitFor(session, needle)
      if (job.id === "needs") {
        const text = String(await session.evalJs("document.body.innerText") ?? "")
        if (!needsShotText(text)) throw new Error(`needs still is not an untouched board: ${text.slice(0, 400)}`)
      }
    }
    await save(session, join(outDir, `${job.id}-${theme}.png`), STILL.width)
  } finally {
    lock.release()
    await session.stop()
  }
}
