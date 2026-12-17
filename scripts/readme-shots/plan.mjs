export const HERO = {
  width: 1440,
  height: 810,
  gifWidth: 1200,
  quality: 80,
  fps: 12,
  seconds: 12,
  maxBytes: 5_000_000,
}

export const FALLBACKS = [
  { gifWidth: 1080, fps: 12 },
  { gifWidth: 1080, fps: 10 },
]

export const STILL = { width: 1100, dpr: 2, maxBytes: 350_000 }

export const SOCIAL = { width: 1280, height: 640, theme: "light" }

export const FRAMES = [
  { t0: 0, t1: 1.5, caption: "OpenBoard: a local board where agents do the work" },
  { t0: 1.5, t1: 3, caption: "You add a task" },
  { t0: 3, t1: 7, caption: "A builder agent picks it up in its own worktree" },
  { t0: 7, t1: 8.5, caption: "A reviewer from another model family checks it" },
  { t0: 8.5, t1: 10.2, caption: "You approve with one click" },
  { t0: 10.2, t1: 12, caption: "Approved. Every step is in the repo’s journal." },
]

export const SECTIONS = [
  { id: "drawer", themes: ["dark", "light"] },
  { id: "needs", themes: ["dark", "light"] },
  { id: "activity", themes: ["dark", "light"] },
  { id: "cli", themes: ["dark", "light"] },
]

export const BAND_PX = 80

export function boardHeight(hero = HERO) {
  return hero.height - BAND_PX
}

export function bandCss(hero = HERO) {
  const board = boardHeight(hero)
  return `
  html, body { height:${board}px !important; max-height:${board}px !important; overflow:hidden !important; }
  #app { height:${board}px !important; min-height:0 !important; max-height:${board}px !important; overflow:hidden !important; }
  #readme-band { position:fixed; left:0; right:0; top:${board}px; height:${BAND_PX}px; z-index:80; background:#101418; color:#f7f4ee; display:flex; align-items:center; padding:0 28px; font: 600 22px/1.2 ui-sans-serif, system-ui, sans-serif; }
  #readme-bar { position:absolute; left:0; height:3px; top:${BAND_PX - 3}px; background:#8eb4ff; }
`
}

export const HERO_BEATS = [
  { t: 1.5, name: "file" },
  { t: 3, name: "claim" },
  { t: 5.2, name: "tick" },
  { t: 7, name: "review" },
  { t: 8.5, name: "needs" },
  { t: 9.6, name: "approve" },
]

export function captureJobs() {
  const jobs = []
  for (const section of SECTIONS) {
    for (const theme of section.themes) jobs.push({ kind: "still", id: section.id, theme, seed: "full" })
  }
  jobs.push({ kind: "social", seed: "full" })
  jobs.push({ kind: "hero", seed: "rest" })
  return jobs
}

export function needsShotText(text) {
  return text.includes("Approve") && text.includes("Reject") && !text.includes("queued")
}

export function frameCount(hero = HERO) {
  return hero.fps * hero.seconds
}

export const OUTPUTS = [
  "docs/img/hero.gif",
  "docs/img/drawer-dark.png",
  "docs/img/drawer-light.png",
  "docs/img/needs-dark.png",
  "docs/img/needs-light.png",
  "docs/img/activity-dark.png",
  "docs/img/activity-light.png",
  "docs/img/cli-dark.png",
  "docs/img/cli-light.png",
  "docs/img/social.png",
]

export function assertBytes(bytes, max, label) {
  if (bytes > max) throw new Error(`${label} is ${bytes} bytes, over ${max}`)
}

export function selectedFrameIndexes(count, sourceFps, targetFps) {
  if (targetFps === sourceFps) return Array.from({ length: count }, (_, index) => index)
  const keep = []
  let prev = -1
  for (let index = 0; index < count; index++) {
    const bucket = Math.floor((index * targetFps) / sourceFps)
    if (bucket !== prev) {
      keep.push(index)
      prev = bucket
    }
  }
  return keep
}

export function concatList(frames, fps) {
  const duration = (1 / fps).toFixed(6)
  const lines = []
  for (const frame of frames) {
    const file = String(frame).replaceAll("'", "'\\''")
    lines.push(`file '${file}'`, `duration ${duration}`)
  }
  if (frames.length) lines.push(`file '${String(frames.at(-1)).replaceAll("'", "'\\''")}'`)
  return `${lines.join("\n")}\n`
}

export function encodeCommand({ bin, out, fps, width, quality, frames, listFile }) {
  if (bin === "gifski") {
    return [bin, "-o", out, "--fps", String(fps), "--width", String(width), "--quality", String(quality), ...frames]
  }
  const list = listFile ?? `${out}.concat.txt`
  return [
    "ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", list,
    "-frames:v", String(frames.length),
    "-vf", `scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
    out,
  ]
}
