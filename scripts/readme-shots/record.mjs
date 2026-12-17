import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { SEED_AT } from "./cards.mjs"
import { bandCss, FRAMES, HERO, HERO_BEATS } from "./plan.mjs"
import { launchChrome, metrics, png, withHash } from "./chrome.mjs"
import { approveHero, claimHero, fileHero, needsHero, reopen, reviewHero, tickHero } from "./seed.mjs"

const BAND = `${bandCss()}
  #readme-cursor { position:fixed; z-index:90; width:16px; height:16px; margin:-2px 0 0 -2px; border-radius:8px; background:#f4f7ff; box-shadow:0 0 0 2px #101418; pointer-events:none; }
  #readme-fade { position:fixed; inset:0; z-index:70; background:#101418 center/cover no-repeat; pointer-events:none; }
`

function caption(t) {
  return FRAMES.find((row) => t >= row.t0 && t < row.t1)?.caption ?? FRAMES.at(-1).caption
}

export function heroClock(at = SEED_AT) {
  let ms = new Date(at).getTime()
  return { now: () => new Date(ms), step() { ms += 1000 / 12 }, date() { return new Date(ms) } }
}

export async function recordHero({ url, project, framesDir }) {
  mkdirSync(framesDir, { recursive: true })
  const clock = heroClock()
  const board = reopen(project, clock.now)
  const session = await launchChrome()
  let hero
  let rest
  const fired = new Set()
  const beats = HERO_BEATS.map((beat) => [beat.t, () => {
    if (beat.name === "file") { hero = fileHero(board, project, clock); return }
    if (beat.name === "claim") return claimHero(board, project, clock, hero)
    if (beat.name === "tick") return tickHero(board, project, clock, hero)
    if (beat.name === "review") return reviewHero(board, project, clock, hero)
    if (beat.name === "needs") { needsHero(board, project, clock, hero); return "card" }
    return approveHero(board, project, clock, hero)
  }])
  try {
    await session.send("Page.addScriptToEvaluateOnNewDocument", { source: `try{localStorage.setItem("openboard-scheme","dark")}catch(e){}` })
    await metrics(session.send, HERO.width, HERO.height, 1)
    await session.send("Page.navigate", { url: withHash(url, "#/board") })
    const until = Date.now() + 8000
    let heading = ""
    while (Date.now() < until) {
      heading = String(await session.evalJs("document.querySelector('h1')?.textContent || ''") ?? "")
      if (heading.includes("Board")) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!heading.includes("Board")) throw new Error(`hero page did not open the board (${heading})`)
    const frames = HERO.fps * HERO.seconds
    for (let i = 0; i < frames; i++) {
      const t = i / HERO.fps
      for (const [when, run] of beats) {
        if (t + 1e-9 < when || fired.has(when)) continue
        fired.add(when)
        const flag = run()
        if (flag === "card") await session.evalJs(`location.hash = "#/board&card=${hero}"`)
        const seen = Date.now() + 2500
        while (Date.now() < seen) {
          const text = String(await session.evalJs("document.body.innerText") ?? "")
          if (when < 3 ? text.includes("Rate-limit") : when < 7 ? text.includes("Rate-limit") : text.includes("Rate-limit") || text.includes("Needs")) break
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
      }
      const cursor = t >= 8.5 && t < 10.4
      const fade = t >= 11 ? Math.min(1, (t - 11) / 0.95) : 0
      const fadeCss = rest && fade ? `url("data:image/png;base64,${rest}")` : "none"
      await session.evalJs(`(() => {
        if (!document.getElementById("readme-band")) {
          const sheet = new CSSStyleSheet()
          sheet.replaceSync(${JSON.stringify(BAND)})
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
          const band = document.createElement("div")
          band.id = "readme-band"
          band.innerHTML = '<p id="readme-cap"></p><i id="readme-bar"></i>'
          document.body.appendChild(band)
          const cursorEl = document.createElement("div")
          cursorEl.id = "readme-cursor"
          cursorEl.hidden = true
          document.body.appendChild(cursorEl)
          const fadeEl = document.createElement("div")
          fadeEl.id = "readme-fade"
          document.body.appendChild(fadeEl)
        }
        document.getElementById("readme-cap").textContent = ${JSON.stringify(caption(t))}
        document.getElementById("readme-bar").style.width = ${(t / HERO.seconds) * 100} + "%"
        const cursorEl = document.getElementById("readme-cursor")
        const button = [...document.querySelectorAll("button")].find((node) => (node.textContent || "").trim() === "Approve")
        if (${cursor} && button) {
          const rect = button.getBoundingClientRect()
          cursorEl.hidden = false
          cursorEl.style.left = (rect.left + rect.width / 2) + "px"
          cursorEl.style.top = (rect.top + rect.height / 2) + "px"
        } else cursorEl.hidden = true
        const fadeEl = document.getElementById("readme-fade")
        fadeEl.style.opacity = "${fade}"
        fadeEl.style.backgroundImage = ${JSON.stringify(fadeCss)}
      })()`)
      const painted = await session.evalJs("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(document.getElementById('readme-band')?.getBoundingClientRect().height || 0))))")
      if (i === 0 && painted !== 80) throw new Error(`caption band missing (${painted})`)
      const image = await png(session.send)
      const name = String(i).padStart(3, "0") + ".png"
      writeFileSync(join(framesDir, name), image)
      if (i === 0) rest = image.toString("base64")
    }
  } finally {
    board.close()
    await session.stop()
  }
}
