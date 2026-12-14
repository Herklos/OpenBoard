import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../src/config.ts"
import { SB_ARGS, SB_PROFILE } from "../src/sandbox.ts"
import { Board } from "../src/store.ts"
import { runTool, TOOLS } from "../src/tools.ts"
import { A, B, tmpProject } from "./helpers.ts"

const { startWeb } = await import("../src/web/server.ts")

const STATE_CEILING_MS = 30_000
const WIDTHS = [1440, 820, 390] as const

function chromeBrowserSkip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

function findChrome(): string | undefined {
  const candidates = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter((path): path is string => Boolean(path))
  return candidates.find((path) => existsSync(path))
}

async function openChrome(browser: string) {
  const profile = mkdtempSync(join(tmpdir(), "ob-space-chrome-"))
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  let debug = ""
  chrome.stderr.setEncoding("utf8")
  chrome.stderr.on("data", (chunk) => { debug += chunk })
  const close = async () => {
    chrome.kill("SIGTERM")
    await new Promise((resolve) => setTimeout(resolve, 200))
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }) } catch { /* chrome may still be flushing the profile */ }
  }
  const started = Date.now()
  while (!/ws:\/\/127\.0\.0\.1:\d+/.test(debug) && Date.now() - started < STATE_CEILING_MS) await new Promise((resolve) => setTimeout(resolve, 30))
  const port = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(debug)?.[1]
  if (!port) { await close(); assert.fail(debug) }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl?: string }[]
  const target = list.find((item) => item.type === "page" && item.webSocketDebuggerUrl)
  if (!target?.webSocketDebuggerUrl) { await close(); assert.fail("no page target") }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject) })
  let seq = 0
  const pending = new Map<number, (message: { result?: { result?: { value?: unknown } } }) => void>()
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id: number; result?: { result?: { value?: unknown } } }
    const done = pending.get(message.id)
    if (done) { pending.delete(message.id); done(message) }
  })
  const send = (method: string, params?: object) => new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  await send("Runtime.enable")
  await send("Page.enable")
  const read = async (expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.result?.value
  const until = async (expression: string) => {
    const end = Date.now() + STATE_CEILING_MS
    while (Date.now() < end) {
      if (await read(expression)) return true
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return false
  }
  return { send, read, until, close: async () => { ws.close(); await close() } }
}

function seedNeeds(board: Board) {
  const { id } = board.file({ kind: "spec_row", title: "Needs a decision" }, "planner")
  board.claim("planner", { ...A, session: "s-plan", agent: "planner" }, id)
  board.submit("s-plan", id, { summary: "Please approve the plan.\n\nMore detail." })
  board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" }, id)
  board.verify("s-rev", id, { verdict: "accept" })
  return id
}

async function setWidth(send: (method: string, params?: object) => Promise<unknown>, width: number, height = 900) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 720 })
  await new Promise((resolve) => setTimeout(resolve, 140))
}

const clickScreen = (screen: string) => `(() => {
  const buttons = [...document.querySelectorAll('button[data-screen="${screen}"]')]
  const button = buttons.find(node => node.getClientRects().length) ?? buttons.find(node => node.closest("details.more"))
  const more = button.closest("details.more")
  if (more) more.open = true
  button.click()
})()`

const measureScript = `(() => {
  const gutter = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--gutter")) || 16
  const leading = document.querySelector(innerWidth < 480 ? ".identity" : ".brand-home")?.getBoundingClientRect()
  const screen = document.querySelector(".screen")?.getBoundingClientRect()
  const top = document.querySelector(".top")?.getBoundingClientRect()
  const stageEl = document.querySelector(".stage")
  const stagePad = stageEl ? parseFloat(getComputedStyle(stageEl).paddingLeft) : 0
  const contextEl = document.querySelector("#context:not([hidden])")
  const contextPad = contextEl ? parseFloat(getComputedStyle(contextEl).paddingLeft) : 0
  const contentLeft = screen?.left ?? (stageEl ? stageEl.getBoundingClientRect().left + stagePad : null)
  const contextLeft = contextEl ? contextEl.getBoundingClientRect().left + contextPad : null
  const pill = document.querySelector("#status .status-pill")
  const pr = pill?.getBoundingClientRect()
  const label = pill?.querySelector(".banner-text")
  const text = label && getComputedStyle(label).position !== "absolute" ? label.getBoundingClientRect()
    : (pill?.querySelector(".live-dot") ?? pill?.querySelector("summary"))?.getBoundingClientRect()
  const cs = pill ? getComputedStyle(pill) : null
  const trailing = document.querySelector(".top > :last-child")?.getBoundingClientRect()
  const status = document.querySelector("#status")?.getBoundingClientRect()
  const navBtns = [...document.querySelectorAll("#nav-host nav > button, #nav-host nav > .more")].filter(node => node.getClientRects().length).map(node => node.getBoundingClientRect())
  const filters = [...document.querySelectorAll("#context .filters > button")].map((n) => n.getBoundingClientRect())
  const controls = [...document.querySelectorAll(".top > :not(#nav-host, #utility)")]
    .map(node => node.getBoundingClientRect()).filter(box => box.width > 0)
  const topGap = parseFloat(getComputedStyle(document.querySelector(".top")).columnGap)
  const controlsFitOneRow = controls.reduce((width, box) => width + box.width, 0) +
    Math.max(0, controls.length - 1) * topGap <= innerWidth - 2 * gutter + 1
  const filterHeights = filters.map((b) => b.height)
  let filterGapOk = true
  for (let i = 0; i < filters.length - 1; i++) {
    const a = filters[i], b = filters[i + 1]
    if (!a || !b) continue
    if (Math.abs(a.top - b.top) < 4 && b.left - a.right < 4) filterGapOk = false
  }
  const filterOneLine = filterHeights.every((h) => h > 0 && h < 40)
  const overflow = document.documentElement.scrollWidth - window.innerWidth
  return {
    gutter,
    overflow,
    leadingLeft: leading?.left ?? null,
    stageLeft: contentLeft,
    contextLeft,
    controlsFitOneRow,
    topH: top?.height ?? 0,
    topMid: top ? top.top + top.height / 2 : null,
    pill: pr ? {
      display: cs?.display,
      radius: cs?.borderRadius,
      width: pr.width,
      midY: pr.top + pr.height / 2,
      textMidY: text ? text.top + text.height / 2 : null,
      contentWidth: (() => {
        if (!pill) return null
        const s = pill.querySelector("summary")
        if (!s) return null
        const pad = parseFloat(cs?.paddingLeft || "0") + parseFloat(cs?.paddingRight || "0")
        return s.scrollWidth + pad + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)
      })(),
    } : null,
    trailingRight: trailing?.right ?? null,
    statusRight: status?.right ?? null,
    navSameRow: navBtns.length > 1 && Math.max(...navBtns.map((b) => b.top)) - Math.min(...navBtns.map((b) => b.top)) < 2,
    filterGapOk,
    filterOneLine,
    filterCount: filters.length,
    viewport: window.innerWidth,
  }
})()`

test("chromeBrowserSkip for spacing suite", () => {
  assert.equal(chromeBrowserSkip("/usr/bin/google-chrome", {}), false)
  assert.equal(chromeBrowserSkip(undefined, {}), "no Chrome")
})

test("spacing polish: gutters, status pill, nav, filters, list/timeline, needs, activity", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)

  const runBoard = async (kind: "single" | "multi") => {
    const p = tmpProject()
    assert.equal(p.cli(["init"]).code, 0)
    if (kind === "multi") {
      assert.equal(p.cli(["domain", "install", "projects"]).code, 0)
      assert.equal(p.cli(["domain", "install", "product"]).code, 0)
    }
    const boardDir = join(p.dir, ".board")
    const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
    const spec = seedNeeds(board)
    board.file({ kind: "task", title: "Public beta launch checklist" }, "builder")
    board.file({ kind: "task", title: "Another row for alignment" }, "builder")
    if (kind === "multi") {
      board.file({ kind: "epic", title: "Ship v1", fields: { acceptance: "ok" } }, "roadmapper")
      board.file({ kind: "milestone", title: "M1", fields: { date: "2026-06-01" } }, "roadmapper")
      board.file({ kind: "idea", title: "Public beta" }, "strategist")
      board.file({ kind: "idea", title: "Mobile polish" }, "strategist")
    }
    for (let i = 0; i < 3; i++) board.file({ kind: "task", title: `Activity seed ${i}` }, "builder")

    const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
    const page = await openChrome(browser)
    const { send, read, until } = page
    try {
      await send("Page.navigate", { url: `${web.url}&screen=needs` })
      assert.ok(await until(`!!document.querySelector("#nav-host nav")`), `${kind}: nav`)
      assert.ok(await until(`!!document.querySelector("#status .status-pill")`), `${kind}: status pill`)

      await setWidth(send, 1440)
      await read(clickScreen("board"))
      assert.ok(await until('document.body.dataset.screen === "board"'))
      await read(`location.hash += "&record=${spec}"`)
      assert.ok(await until('!!document.querySelector("#detail:not([hidden]) [data-back]")'))
      await read('document.querySelector("[data-compose-open]").click()')
      assert.ok(await until('!!document.querySelector("#composer[open] [data-compose-parent]:not([hidden])")'))
      assert.equal(await read('document.activeElement.name'), "title")
      assert.match(String(await read('document.querySelector("[data-compose-parent]").textContent')), /Under S-/)
      await read(`(() => {
        const form = document.querySelector("#composer form")
        form.elements.title.value = "Keep title"
        form.elements.body.value = "Keep body"
        form.elements.kind.value = "spec_row"
        form.elements.kind.dispatchEvent(new Event("change"))
      })()`)
      assert.deepEqual(await read('Array.from(document.querySelectorAll("#composer input, #composer textarea"), el => el.value)'), ["Keep title", "Keep body"])
      assert.equal(await read('document.querySelector("[data-compose-parent]").hidden'), true)
      assert.equal(await read('document.querySelector("[data-parent-note]").hidden'), false)
      await read('document.querySelector("[data-compose-close]").click()')
      await read('document.querySelector("[data-compose-open]").click()')
      await read('document.querySelector("[data-parent-remove]").click()')
      assert.equal(await read('document.querySelector("[data-compose-parent]").hidden'), true)
      await read('document.querySelector("[data-compose-close]").click()')
      await read('document.querySelector("#detail [data-back]").click()')
      const positions = []
      const screens = ["needs", "activity", "stats", "board", "tasks", "reviews"]
      if (kind === "single") {
        await read(`(() => {
          const real = window.fetch
          window.restoreFetch = () => { window.fetch = real }
          window.fetch = async (url, opts) => {
            const response = await real(url, opts)
            if (!url.startsWith("/api/snapshot") || window.badgeCount == null) return response
            const snapshot = await response.json()
            snapshot.views.needs.ids = Array.from({ length: window.badgeCount }, (_, index) => "S-" + (index + 1))
            if (!window.badgeCount) snapshot.views.needs.items = []
            return Response.json(snapshot)
          }
        })()`)
        for (const [count, badge] of [[0, ""], [2, "2"], [12, "12"], [100, "99+"]] as const) {
          await read(`window.badgeCount = ${count}`)
          for (const screen of screens) {
            await read(clickScreen(screen))
            assert.ok(await until(`document.body.dataset.screen === "${screen}" &&
              document.querySelector(".needs-badge").textContent === "${badge}"`), `${screen}: badge ${badge}`)
            assert.equal(await read('!!document.querySelector("#nav-host [data-screen=needs]")'), false)
            assert.equal(await read('document.querySelector("[data-compose-open]").textContent.trim()'), "+ New")
            positions.push(await read(`[...document.querySelectorAll(".top > :nth-child(n+4)")].map(el => {
              const { left, right } = el.getBoundingClientRect()
              return [innerWidth - left, innerWidth - right]
            })`))
            if (screen === "needs" && !count) assert.match(String(await read('document.querySelector(".screen").textContent')), /Nothing needs you/)
          }
        }
        await read('window.restoreFetch()')
        for (const position of positions) assert.deepEqual(position, positions[0])
      }
      for (const theme of ["light", "dark"]) {
        const ratio = await read(`(() => {
          document.documentElement.dataset.theme = "${theme}"
          const { color, backgroundColor } = getComputedStyle(document.querySelector(".needs-badge"))
          const luminance = value => value.match(/\\d+/g).slice(0, 3).map(Number)
            .map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4)
            .reduce((sum, n, i) => sum + n * [.2126, .7152, .0722][i], 0)
          const levels = [luminance(color), luminance(backgroundColor)].sort((a, b) => b - a)
          return (levels[0] + .05) / (levels[1] + .05)
        })()`) as number
        assert.ok(ratio >= 4.5, `${theme}: badge contrast ${ratio}`)
      }
      await read(clickScreen("needs"))
      assert.ok(await until('document.body.dataset.screen === "needs"'))
      assert.equal(await read('document.querySelector("#needs-slot button").getAttribute("aria-current")'), "page")

      for (const width of WIDTHS) {
        await setWidth(send, width)
        const m = await read(measureScript) as {
          gutter: number
          overflow: number
          leadingLeft: number | null
          stageLeft: number | null
          contextLeft: number | null
          controlsFitOneRow: boolean
          topH: number
          topMid: number | null
          pill: { display: string; radius: string; width: number; midY: number; textMidY: number | null; contentWidth: number | null } | null
          trailingRight: number | null
          statusRight: number | null
          navSameRow: boolean
          filterGapOk: boolean
          filterOneLine: boolean
          filterCount: number
          viewport: number
        }
        const tag = `${kind}@${width}`
        assert.ok(m.overflow <= 1, `${tag} overflow ${m.overflow}`)
        assert.ok(m.leadingLeft != null && m.stageLeft != null, `${tag} missing header/stage`)
        assert.ok(Math.abs(m.leadingLeft! - m.stageLeft!) <= 1, `${tag} header/stage ${m.leadingLeft} vs ${m.stageLeft}`)
        if (m.contextLeft != null) {
          assert.ok(Math.abs(m.leadingLeft! - m.contextLeft) <= 1, `${tag} header/context ${m.leadingLeft} vs ${m.contextLeft}`)
        }
        assert.ok(m.pill, `${tag} no pill`)
        assert.match(m.pill!.display, /^(inline-)?flex$/, `${tag} pill display ${m.pill!.display}`)
        assert.ok(parseFloat(m.pill!.radius) >= 16 || m.pill!.radius.includes("%") || m.pill!.radius === "999px", `${tag} pill radius ${m.pill!.radius}`)
        if (m.pill!.textMidY != null) {
          assert.ok(Math.abs(m.pill!.textMidY - m.pill!.midY) <= 1, `${tag} text vs pill centre ${m.pill!.textMidY} ${m.pill!.midY}`)
        }
        if (width === 1440 && m.topMid != null) {
          assert.ok(Math.abs(m.pill!.midY - m.topMid) <= 1, `${tag} pill vs top centre ${m.pill!.midY} ${m.topMid}`)
        }
        if (width === 820) {
          const rowMid = await read(`(() => {
            const id = document.querySelector(".identity")?.getBoundingClientRect()
            return id ? id.top + id.height / 2 : null
          })()`) as number | null
          assert.ok(rowMid != null && Math.abs(m.pill!.midY - rowMid) <= 1, `${tag} pill vs row centre ${m.pill!.midY} ${rowMid}`)
        }
        if (width === 390) {
          assert.ok(m.pill!.contentWidth != null && m.pill!.width <= m.pill!.contentWidth! + 4, `${tag} pill width ${m.pill!.width} content ${m.pill!.contentWidth}`)
          assert.ok(m.topH <= (m.controlsFitOneRow ? 2 * 44 + 16 : 3 * 44 + 8), `${tag} top height ${m.topH}`)
          assert.ok(m.statusRight != null && m.statusRight <= m.viewport - m.gutter, `${tag} status right ${m.statusRight} gutter ${m.gutter}`)
        }
        if (width === 820) {
          assert.equal(m.navSameRow, true, `${tag} nav one row`)
          assert.ok(m.trailingRight != null && Math.abs(m.trailingRight - (m.viewport - m.gutter)) <= 1, `${tag} header right ${m.trailingRight} expected ${m.viewport - m.gutter}`)
          const navGaps = await read(`(() => {
            const items = [...document.querySelectorAll("#nav-host nav > button, #nav-host nav > .more")]
              .map((n) => n.getBoundingClientRect())
              .filter((b) => b.width > 0)
            if (items.length < 2) return { ok: items.length === 1, gaps: [], tops: [] }
            const tops = items.map((b) => b.top)
            const sameRow = Math.max(...tops) - Math.min(...tops) < 2
            const gaps = []
            for (let i = 0; i < items.length - 1; i++) gaps.push(items[i + 1].left - items[i].right)
            const gapOk = gaps.every((g) => g >= 4)
            const overflow = document.documentElement.scrollWidth - window.innerWidth
            return { ok: sameRow && gapOk && overflow <= 1, sameRow, gapOk, gaps, tops, overflow }
          })()`) as { ok: boolean; sameRow: boolean; gapOk: boolean; gaps: number[]; overflow: number }
          assert.equal(navGaps.ok, true, `${tag} nav gaps ${JSON.stringify(navGaps)}`)
        }
        assert.ok(m.filterCount >= 2, `${tag} filters missing`)
        assert.equal(m.filterGapOk, true, `${tag} filter gap`)
        assert.equal(m.filterOneLine, true, `${tag} filter one line`)
      }

      // Needs me card block gaps
      await setWidth(send, 1440)
      await read(clickScreen("needs"))
      assert.ok(await until(`!!document.querySelector("article[data-need] .record-preview")`), `${kind}: needs card`)
      const needsGaps = await read(`(() => {
        const card = document.querySelector("article[data-need]")
        if (!card) return null
        const blocks = [...card.children].filter((child) =>
          child.matches(".record-head, .record-status, .record-meta, .domain-chip, .record-preview, .record-card-end") &&
          child.getBoundingClientRect().height > 0)
        const gaps = []
        for (let i = 0; i < blocks.length - 1; i++) {
          const a = blocks[i].getBoundingClientRect()
          const b = blocks[i + 1].getBoundingClientRect()
          gaps.push(Math.round(b.top - a.bottom))
        }
        return { gaps, n: blocks.length }
      })()`) as { gaps: number[]; n: number } | null
      assert.ok(needsGaps && needsGaps.gaps.length > 0, `${kind}: needs gaps`)
      for (const g of needsGaps!.gaps) assert.ok(g >= 3, `${kind}: needs gap zero/touching ${JSON.stringify(needsGaps)}`)
      const bodyGaps = needsGaps!.gaps.slice(1)
      if (bodyGaps.length >= 2) {
        const lo = Math.min(...bodyGaps)
        const hi = Math.max(...bodyGaps)
        assert.ok(hi - lo <= 1, `${kind}: needs body gaps unequal ${JSON.stringify(needsGaps)}`)
      }

      // Activity: icon and time share one row
      await read(clickScreen("activity"))
      assert.ok(await until(`!!document.querySelector(".act-group[data-event]")`), `${kind}: activity event`)
      const activityRow = await read(`(() => {
        const card = document.querySelector(".act-group[data-event]")
        if (!card) return null
        const icon = card.querySelector(".icon, svg")?.getBoundingClientRect()
        const time = card.querySelector("time")?.getBoundingClientRect()
        return { iconTop: icon?.top ?? null, timeTop: time?.top ?? null }
      })()`) as { iconTop: number | null; timeTop: number | null } | null
      assert.ok(activityRow?.iconTop != null && activityRow.timeTop != null, `${kind}: activity geom`)
      assert.ok(Math.abs(activityRow!.iconTop! - activityRow!.timeTop!) <= 4, `${kind}: activity icon/time ${JSON.stringify(activityRow)}`)

      if (kind === "multi") {
        for (const width of [1440] as const) {
          await setWidth(send, width)
          const projectGaps = await read(`(() => {
            const identity = document.querySelector(".identity")
            const domain = identity.querySelector("#domain-host").getBoundingClientRect()
            const project = identity.querySelector("#project")
            if (!project.textContent.trim()) return null
            const divider = getComputedStyle(project, "::before")
            return {
              left: project.getBoundingClientRect().left - domain.right,
              right: parseFloat(divider.marginRight),
              gap: parseFloat(getComputedStyle(identity).columnGap),
              slash: divider.content === '"/"',
            }
          })()`) as { left: number; right: number; gap: number; slash: boolean } | null
          assert.ok(projectGaps?.slash, `multi@${width} project divider`)
          assert.ok(Math.abs(projectGaps.left - projectGaps.gap) <= 1, `multi@${width} divider left gap ${JSON.stringify(projectGaps)}`)
          assert.ok(Math.abs(projectGaps.right - projectGaps.gap) <= 1, `multi@${width} divider right gap ${JSON.stringify(projectGaps)}`)
        }

        await read(clickScreen("needs"))
        assert.ok(await until(`!!document.querySelector(".card.is-needs_you .domain-chip")`), "multi: needs domain chip")
        for (const width of [1440, 390] as const) {
          await setWidth(send, width)
          const chip = await read(`(() => {
            const card = document.querySelector(".card.is-needs_you")
            const chip = card.querySelector(".domain-chip")
            const style = getComputedStyle(chip)
            const box = chip.getBoundingClientRect()
            const body = card.querySelector(".record-preview").getBoundingClientRect()
            return {
              fits: chip.scrollWidth <= chip.clientWidth && box.right <= body.right,
              aligned: Math.abs(box.left - body.left) <= 1,
              compact: box.height < card.querySelector(".record-head").getBoundingClientRect().height,
              evenPadding: style.paddingTop === style.paddingBottom && parseFloat(style.paddingTop) > 0,
            }
          })()`)
          assert.deepEqual(chip, { fits: true, aligned: true, compact: true, evenPadding: true }, `multi@${width} needs chip`)
        }

        // Domain compact labels must stay whole at 390 (project truncates first)
        await setWidth(send, 390)
        for (const [domain, label] of [["engineering", "Engineering"], ["projects", "Projects"], ["product", "Product"]] as const) {
          await read(`document.querySelector('[data-domain="${domain}"]')?.click()`)
          assert.ok(await until(`document.querySelector("[data-domain-switch] .domain-switch-label")?.textContent === "${label}"`), `${domain} label text`)
          const labelFit = await read(`(() => {
            const el = document.querySelector("[data-domain-switch] .domain-switch-label")
            if (!el) return null
            return { text: el.textContent, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }
          })()`) as { text: string; scrollWidth: number; clientWidth: number } | null
          assert.ok(labelFit, `${domain}@390 domain label missing`)
          assert.ok(labelFit!.scrollWidth <= labelFit!.clientWidth, `${domain}@390 domain label truncated ${JSON.stringify(labelFit)}`)
        }

        // Tightest nav row: Projects domain screens at 820 with gap + padding, one row
        await read(`document.querySelector('[data-domain="projects"]')?.click()`)
        assert.ok(await until(`document.querySelector("[data-domain-switch] .domain-switch-label")?.textContent === "Projects"`), "Projects for nav gaps")
        await setWidth(send, 820)
        const pmNav = await read(`(() => {
          const nav = document.querySelector("#nav-host nav")
          const more = nav.querySelector(".more")
          const items = [...nav.querySelectorAll(":scope > button, :scope > .more")]
            .map((n) => n.getBoundingClientRect())
            .filter((b) => b.width > 0)
          const tops = items.map((b) => b.top)
          const sameRow = items.length > 1 && Math.max(...tops) - Math.min(...tops) < 2
          const gaps = []
          for (let i = 0; i < items.length - 1; i++) gaps.push(items[i + 1].left - items[i].right)
          return {
            screens: [...nav.querySelectorAll("button[data-screen]")].map(node => node.dataset.screen).sort(),
            needsPinned: !!document.querySelector('.top [data-screen="needs"]')?.getClientRects().length,
            homeVisible: !!document.querySelector(".brand-home").getClientRects().length,
            moreMatchesOverflow: !more.hidden === !!more.querySelector("button"),
            sameRow,
            gapOk: gaps.every((g) => g >= 4),
            gaps,
            overflow: document.documentElement.scrollWidth - window.innerWidth,
          }
        })()`) as { screens: string[]; needsPinned: boolean; homeVisible: boolean; moreMatchesOverflow: boolean; sameRow: boolean; gapOk: boolean; gaps: number[]; overflow: number }
        assert.deepEqual(pmNav.screens, ["epics", "milestones", "releases", "risks", "roadmap"])
        assert.ok(pmNav.needsPinned && pmNav.homeVisible && pmNav.moreMatchesOverflow, `pm@820 nav ${JSON.stringify(pmNav)}`)
        assert.equal(pmNav.sameRow, true, `pm@820 nav one row ${JSON.stringify(pmNav)}`)
        assert.equal(pmNav.gapOk, true, `pm@820 nav gaps ${JSON.stringify(pmNav)}`)
        assert.ok(pmNav.overflow <= 1, `pm@820 overflow ${pmNav.overflow}`)

        // List: Ideas (product)
        await read(`document.querySelector('[data-domain="product"]')?.click()`)
        assert.ok(await until(`document.querySelector("[data-domain-switch] .domain-switch-label")?.textContent === "Product"`), "product domain")
        await read(clickScreen("ideas"))
        assert.ok(await until(`!!document.querySelector(".record-list .record-row")`), "ideas list")
        await setWidth(send, 390)
        const listAlign = await read(`(() => {
          const ids = [...document.querySelectorAll(".record-list .record-head > .id")].map((n) => n.getBoundingClientRect())
          const titles = [...document.querySelectorAll(".record-list .record-row .title")].map((n) => n.getBoundingClientRect())
          const widths = ids.map((b) => Math.round(b.width * 10) / 10)
          const titleLefts = titles.map((b) => Math.round(b.left * 10) / 10)
          return {
            idWidthsEqual: widths.length >= 2 && Math.max(...widths) - Math.min(...widths) <= 1,
            titleLeftEqual: titleLefts.length >= 2 && Math.max(...titleLefts) - Math.min(...titleLefts) <= 1,
            widths, titleLefts,
          }
        })()`) as { idWidthsEqual: boolean; titleLeftEqual: boolean; widths: number[]; titleLefts: number[] }
        assert.equal(listAlign.idWidthsEqual, true, `list id widths ${JSON.stringify(listAlign)}`)
        assert.equal(listAlign.titleLeftEqual, true, `list title left ${JSON.stringify(listAlign)}`)

        // Timeline: Roadmap (pm)
        await read(`document.querySelector('[data-domain="projects"]')?.click()`)
        assert.ok(await until(`document.querySelector("[data-domain-switch] .domain-switch-label")?.textContent === "Projects"`), "Projects domain")
        await read(clickScreen("roadmap"))
        assert.ok(await until(`!!document.querySelector(".timeline-item")`), "roadmap timeline")
        await setWidth(send, 390)
        const tlAlign = await read(`(() => {
          const ids = [...document.querySelectorAll(".timeline-body > .chip, .timeline-body > .id")].map((n) => n.getBoundingClientRect())
          const titles = [...document.querySelectorAll(".timeline-body .title")].map((n) => n.getBoundingClientRect())
          const widths = ids.map((b) => Math.round(b.width * 10) / 10)
          const titleLefts = titles.map((b) => Math.round(b.left * 10) / 10)
          return {
            idWidthsEqual: widths.length >= 2 && Math.max(...widths) - Math.min(...widths) <= 1,
            titleLeftEqual: titleLefts.length >= 2 && Math.max(...titleLefts) - Math.min(...titleLefts) <= 1,
            widths, titleLefts,
          }
        })()`) as { idWidthsEqual: boolean; titleLeftEqual: boolean; widths: number[]; titleLefts: number[] }
        assert.equal(tlAlign.idWidthsEqual, true, `timeline id widths ${JSON.stringify(tlAlign)}`)
        assert.equal(tlAlign.titleLeftEqual, true, `timeline title left ${JSON.stringify(tlAlign)}`)
      }
    } finally {
      await page.close()
      await web.close()
      board.close()
    }
  }

  await runBoard("single")
  await runBoard("multi")
})

test("long Needs me cards keep their summaries and actions visible", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  const planner = { ...A, agent: "planner" }
  const run = (name: string, who: typeof A, input: object = {}) => {
    const result = runTool(TOOLS.find(tool => tool.name === name)!, board, who, input)
    assert.ok(result.ok, result.text)
    return JSON.parse(result.text)
  }
  for (const subject of ["deployment", "migration"]) {
    const { id } = run("board_file", planner, { kind: "spec_row", title: `Review the ${subject}` })
    run("board_claim", planner)
    run("board_submit", planner, { id })
    run("board_claim", B)
    run("board_verify", B, { id, verdict: "accept", needs: {
      summary: `Before approving the ${subject}, review the outstanding dependency, confirm that the recovery plan covers all affected records, and check the remaining risks with the release owner.`,
      blockers: [{ kind: "dependency", cause: "Confirm the remaining dependency with the release owner." }],
      options: ["Approve with the current plan", "Reject and request more detail", "Requeue for another review"].map((label, index) => ({
        id: ["approve", "reject", "requeue"][index], label, recommended: index === 0,
      })),
    } })
  }

  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(findChrome()!)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`document.querySelectorAll("article[data-need] .actions button").length === 6`))
    for (const width of [390, 820]) {
      await setWidth(send, width, 844)
      const failures = await read(`[...document.querySelectorAll("article[data-need]")].flatMap(card => {
        const bounds = card.getBoundingClientRect()
        const summary = card.querySelector(".record-summary")
        const box = summary.getBoundingClientRect()
        const failures = []
        if (!box.height || box.top < bounds.top || box.bottom > bounds.bottom ||
            box.left < bounds.left || box.right > bounds.right ||
            summary.scrollHeight > summary.clientHeight || summary.scrollWidth > summary.clientWidth) {
          failures.push("summary is clipped")
        }
        const parts = [...card.querySelectorAll("*")].map(node => ({
          node, rect: node.getBoundingClientRect(),
        })).filter(({ rect }) => rect.width && rect.height)
        for (const [index, { node, rect }] of parts.entries()) {
          for (const { node: other, rect: next } of parts.slice(index + 1)) {
            if (node.contains(other) || other.contains(node)) continue
            if (Math.min(rect.right, next.right) > Math.max(rect.left, next.left) &&
                Math.min(rect.bottom, next.bottom) > Math.max(rect.top, next.top)) {
              failures.push(node.className + " overlaps " + other.className)
            }
          }
        }
        if (innerWidth === 390 && [...card.querySelectorAll(".actions button")].some(button =>
          button.offsetWidth !== button.parentElement.clientWidth)) {
          failures.push("actions do not fill the row")
        }
        return failures.map(failure => card.dataset.need + ": " + failure)
      })`)
      assert.deepEqual(failures, [], `Needs me at ${width} × 844`)
    }
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

test("spacing polish: structured cards and drawer fit at desktop, tablet and phone widths", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const browser = findChrome()
  assert.ok(browser)

  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  const boardDir = join(p.dir, ".board")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  const { id } = board.file({
    kind: "spec_row", title: "Needs a decision", body: Array(41).fill("Long note").join("\n"),
    fields: { goal: "Keep one view", acceptance: [{ id: "a", text: "One disclosure" }], risks: [{ text: "Overflow" }] },
  }, "planner")
  board.claim("planner", { ...A, session: "s-plan", agent: "planner" }, id)
  board.submit("s-plan", id, { evidence: { tests: { passed: 12, total: 12 }, files: [{ path: "index.ts" }] } })
  board.claim("reviewer", { ...B, session: "s-rev", agent: "reviewer" }, id)
  board.verify("s-rev", id, { verdict: "accept", needs: {
    summary: "Approve after reviewing the conflicts and dependencies.",
    blockers: ["dependency", "conflict", "decision"].map((kind) => ({ kind, cause: "Check the change before continuing." })),
  } })
  board.file({ kind: "task", title: "Drawer target" }, "builder")

  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(browser)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&screen=needs` })
    assert.ok(await until(`!!document.querySelector("#nav-host nav")`), "nav")

    await setWidth(send, 1440)
    await read(clickScreen("needs"))
    assert.ok(await until(`!!document.querySelector("article[data-need] .actions")`), "needs actions")
    const decideGaps = await read(`(() => {
      const actions = document.querySelector("article[data-need] .actions")
      const btns = [...actions.querySelectorAll("button")].map((n) => n.getBoundingClientRect())
      return {
        gap: parseFloat(getComputedStyle(actions).columnGap),
        actual: btns[1].left - btns[0].right,
        space2: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-2")),
      }
    })()`) as { gap: number; actual: number; space2: number }
    assert.ok(Math.abs(decideGaps.gap - decideGaps.space2) <= 0.5, `actions gap css ${decideGaps.gap}`)
    assert.ok(Math.abs(decideGaps.actual - decideGaps.space2) <= 1, `actions visual gap ${decideGaps.actual}`)

    for (const width of [1440, 820, 390]) {
      await setWidth(send, width)
      for (const theme of ["light", "dark"]) {
        await read(`document.documentElement.dataset.theme = "${theme}"`)
        const layout = await read(`({
          width: innerWidth, scroll: document.documentElement.scrollWidth,
          cards: [...document.querySelectorAll("article[data-need]")].map(card => ({
            width: card.clientWidth, scroll: card.scrollWidth, height: card.offsetHeight, parts: [...card.querySelectorAll("*")].filter(node => node.getBoundingClientRect().right > card.getBoundingClientRect().right + 1).map(node => [node.className, node.getBoundingClientRect().right]),
          })),
        })`) as { width: number; scroll: number; cards: { width: number; scroll: number; height: number }[] }
        assert.ok(layout.scroll <= width && layout.cards.every(card =>
          card.scroll <= card.width && (width !== 1440 || card.height <= 220)), `cards ${width} ${theme} ${JSON.stringify(layout)}`)
        const contrast = await read(`(() => {
          const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
          const color = (css) => {
            ctx.clearRect(0, 0, 1, 1)
            ctx.fillStyle = css
            ctx.fillRect(0, 0, 1, 1)
            return ctx.getImageData(0, 0, 1, 1).data
          }
          const luminosity = (rgb) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
            const value = rgb[i] / 255
            return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
          }, 0)
          const nodes = [...document.querySelectorAll("article[data-need] :is(.title a, .pill, .bit, .chip, time, .record-summary, .record-reason, summary, .actions button)")]
          return nodes.filter(node => node.getClientRects().length).map(node => {
            let background = node
            while (background && !color(getComputedStyle(background).backgroundColor)[3]) background = background.parentElement
            const text = luminosity(color(getComputedStyle(node).color))
            const fill = luminosity(color(getComputedStyle(background).backgroundColor))
            return (Math.max(text, fill) + 0.05) / (Math.min(text, fill) + 0.05)
          }).reduce((lowest, ratio) => Math.min(lowest, ratio), Infinity)
        })()`) as number
        assert.ok(contrast >= 4.5, `contrast ${width} ${theme} ${contrast}`)
      }
    }
    await read(`document.querySelector(".record-details").open = true`)
    assert.equal(await read(`(() => {
      const notes = document.querySelector(".record-details .record-notes")
      return notes.clientHeight === 6 * parseFloat(getComputedStyle(notes).lineHeight)
        && notes.scrollHeight > notes.clientHeight
    })()`), true, "notes preview shows six lines")
    await read(`document.querySelector(".record-details").open = false`)
    assert.equal(await read(`document.querySelector("textarea[data-note]").getClientRects().length`), 0)
    await read(`document.querySelector('[data-act="reject"]').click()`)
    assert.equal(await read(`document.activeElement.matches("textarea[data-note]")`), true)

    await read(`document.querySelector("article[data-need] .card-open")?.click()`)
    assert.ok(await until(`!!document.querySelector("#detail:not([hidden]) .panel.card")`), "detail open")
    assert.equal(await read(`getComputedStyle(document.querySelector(".record-actions")).position`), "sticky")
    assert.equal(await read(`getComputedStyle(document.querySelector(".long-notes")).maxHeight`), "320px")
    assert.equal(await read(`(() => {
      const notes = document.querySelector(".long-notes")
      return notes.scrollHeight > notes.clientHeight
    })()`), true, "long notes keep their line breaks and scroll")
    for (const width of [1440, 820, 390]) {
      await setWidth(send, width)
      assert.equal(await read(`(() => {
        const drawer = document.querySelector("#detail")
        return !drawer.querySelector("[role=tab]") && drawer.scrollWidth <= drawer.clientWidth
          && getComputedStyle(drawer).overflowY === "auto"
      })()`), true, `drawer ${width}`)
    }

    // G2: detail + composer padding --space-5 desktop, --space-4 phone
    const padAt = async (width: number) => {
      await setWidth(send, width)
      await new Promise((resolve) => setTimeout(resolve, 140))
      if (!(await read(`!!document.querySelector("#detail:not([hidden])")`))) {
        await read(`document.querySelector(".card-open[data-id], button.card-open, a.card-open")?.click()`)
        assert.ok(await until(`!!document.querySelector("#detail:not([hidden])")`), `detail@${width}`)
      }
      await read(`document.querySelector("[data-compose-open]")?.click()`)
      assert.ok(await until(`!!document.querySelector(".composer[open] .composer-card, dialog.composer[open] .composer-card")`), `composer@${width}`)
      const pads = await read(`(() => {
        const space4 = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-4")) || 16
        const space5 = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-5")) || 20
        const detail = document.querySelector("#detail:not([hidden])")
        const card = document.querySelector(".composer-card")
        const d = detail ? getComputedStyle(detail) : null
        const c = card ? getComputedStyle(card) : null
        return {
          detailPad: d ? parseFloat(d.paddingLeft) : null,
          composerPad: c ? parseFloat(c.paddingLeft) : null,
          space4, space5,
        }
      })()`) as { detailPad: number | null; composerPad: number | null; space4: number; space5: number }
      await read(`document.querySelector(".composer [data-back], .composer-head .ghost, .composer[open] button[data-compose-close]")?.click(); document.querySelector(".composer[open]")?.close?.()`)
      return pads
    }

    const desk = await padAt(1440)
    assert.ok(desk.detailPad != null && Math.abs(desk.detailPad - desk.space5) <= 0.5, `detail pad desktop ${JSON.stringify(desk)}`)
    assert.ok(desk.composerPad != null && Math.abs(desk.composerPad - desk.space5) <= 0.5, `composer pad desktop ${JSON.stringify(desk)}`)

    const phone = await padAt(390)
    assert.ok(phone.detailPad != null && Math.abs(phone.detailPad - phone.space4) <= 0.5, `detail pad phone ${JSON.stringify(phone)}`)
    assert.ok(phone.composerPad != null && Math.abs(phone.composerPad - phone.space4) <= 0.5, `composer pad phone ${JSON.stringify(phone)}`)
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})

const headerControlsScript = `(() => {
  const selectors = [
    ".identity", "#status .status-pill", "[data-compose-open]", "[data-agents-open]", innerWidth < 480 ? "#phone-options > summary" : "[data-theme-toggle]",
    ".top [data-screen=needs]", "#search-open", "#nav-host nav > button", "nav > .more > summary", "#utility button[data-screen]",
  ]
  const controls = selectors.flatMap(selector => [...document.querySelectorAll(selector)]
    .filter(node => node.getClientRects().length)
    .map(node => ({ selector, node, rect: node.getBoundingClientRect() })))
  const failures = []
  for (const selector of selectors.slice(0, 5)) {
    if (!controls.some(control => control.selector === selector)) failures.push("missing " + selector)
  }
  for (const screen of ["activity", "stats", "needs"]) {
    if (!controls.some(({ node }) => node.dataset.screen === screen)) failures.push("missing " + screen)
  }
  const utility = document.querySelector("#utility")
  const utilityBox = utility.getBoundingClientRect()
  if (innerWidth < 480 ? Math.abs(utilityBox.bottom - innerHeight) > 1 : !utility.closest(".top")) {
    failures.push("utility placement")
  }
  for (const [index, { selector, node, rect }] of controls.entries()) {
    if (getComputedStyle(node).visibility !== "visible" || rect.width <= 0 || rect.height <= 0 ||
        rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight ||
        node.scrollWidth > node.clientWidth) failures.push("clipped " + selector)
    for (const other of controls.slice(index + 1)) {
      if (rect.left < other.rect.right && other.rect.left < rect.right &&
          rect.top < other.rect.bottom && other.rect.top < rect.bottom) {
        failures.push("overlap " + selector + " / " + other.selector)
      }
    }
  }
  const nav = controls.filter(({ selector }) => selector.includes("nav") || selector.startsWith("#utility") || selector === ".top [data-screen=needs]")
  const currentBackground = getComputedStyle(document.querySelector(".domain-switch > summary")).backgroundColor
  const selected = nav.filter(({ node }) => node.matches('[aria-current="page"]') ||
    getComputedStyle(node).backgroundColor === currentBackground)
  const screen = document.body.dataset.screen
  const direct = nav.find(({ node }) => node.dataset.screen === screen)
  const expected = direct?.node ?? document.querySelector("nav .more > summary")
  if (selected.length !== 1 || selected[0].node !== expected) {
    failures.push("current nav: " + selected.map(({ node }) => node.textContent.trim()).join(", "))
  }
  return failures
})()`

test("full domain labels fit and runner controls stay in the Agents drawer", { skip: chromeBrowserSkip(findChrome(), process.env) }, async () => {
  const p = tmpProject()
  assert.equal(p.cli(["init"]).code, 0)
  for (const name of ["projects", "product", "ops"]) {
    const result = p.cli(["domain", "install", name])
    assert.equal(result.code, 0, result.out)
  }
  const board = Board.open(p.log, loadConfig(join(p.dir, ".board")))
  for (const [kind, domain, role] of [
    ["spec_row", "engineering", "planner"], ["epic", "projects", "roadmapper"],
    ["idea", "product", "strategist"], ["deployment", "ops", "deployer"],
  ] as const) {
    const { id } = board.file({ kind, domain, title: `Review ${domain}` }, role)
    const session = `s-${domain}`
    board.claim(role, { agent: role, model: "openai/gpt-6.2-sol", session }, id)
    board.requestApproval(session, id, "Ready")
  }
  const web = await startWeb({ root: p.dir, host: "127.0.0.1", port: 0, write: true })
  const page = await openChrome(findChrome()!)
  const { send, read, until } = page
  try {
    await send("Page.navigate", { url: `${web.url}&domain=code` })
    assert.ok(await until(`document.querySelector(".domain-switch-label")?.textContent === "Engineering"`))
    const headerFailures: string[] = []
    for (const width of WIDTHS) {
      await setWidth(send, width)
      await send("Emulation.setTouchEmulationEnabled", { enabled: width === 390 })
      const target = width === 390 ? 44 : 40
      assert.equal(await read(`[...document.querySelectorAll(".top button, .top .status-pill > summary")].filter(el => el.getClientRects().length)
        .every(el => el.offsetHeight >= ${target} && el.offsetWidth >= ${target})`), true, `control targets at ${width}px`)
      await read(clickScreen("needs"))
      assert.ok(await until(`document.body.dataset.screen === "needs"`))
      const layout = await read(`(() => {
        const stage = document.querySelector(".stage")
        const gutter = parseFloat(getComputedStyle(stage).paddingLeft)
        return {
          hidden: !document.querySelector("#agents-drawer[open]"),
          fillsStage: Math.abs(document.querySelector("#content").getBoundingClientRect().width - (stage.clientWidth - 2 * gutter)) <= 1,
        }
      })()`)
      assert.deepEqual(layout, { hidden: true, fillsStage: true }, `Needs me at ${width}px`)
      for (const theme of ["dark", "light"]) {
        await read(`document.documentElement.dataset.theme = "${theme}"`)
        for (const [name, title] of [["engineering", "Engineering"], ["projects", "Projects"], ["product", "Product"], ["ops", "Ops"]]) {
          await read(`document.querySelector('[data-domain="${name}"]')?.click()`)
          assert.ok(await until(`document.querySelector(".domain-switch-label")?.textContent === "${title}"`), title)
          await read(clickScreen("needs"))
          assert.ok(await until(`document.querySelector('[data-domain-chip="${name}"]')?.textContent === "${title}"`))
          const sizes = await read(`(() => {
            const header = document.querySelector("header")
            const labels = [...document.querySelectorAll(".domain-switch-label, .domain-chip")]
            const controlHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--control-h"))
            return {
              header: header.scrollWidth === header.clientWidth,
              labels: labels.every(node => {
                const rect = node.getBoundingClientRect()
                return node.scrollWidth <= node.clientWidth && rect.height <= controlHeight && rect.right <= innerWidth
              }),
            }
          })()`)
          assert.deepEqual(sizes, { header: true, labels: true }, `${name} at ${width}px in ${theme}`)
          const failures = await read(headerControlsScript) as string[]
          headerFailures.push(...failures.map(failure => `${name}@${width} ${theme} needs: ${failure}`))
          if (name === "projects") {
            await read(clickScreen("roadmap"))
            assert.ok(await until(`document.body.dataset.screen === "roadmap"`))
            const failures = await read(headerControlsScript) as string[]
            headerFailures.push(...failures.map(failure => `${name}@${width} ${theme} roadmap: ${failure}`))
          }
        }
      }
      assert.equal(await read(`!!document.querySelector("[data-act^=runner_]")`), false)
      await read(`document.querySelector("[data-agents-open]").click()`)
      assert.ok(await until(`document.querySelector("#agents-drawer[open] [data-act^=runner_]")?.getBoundingClientRect().height > 0`))
      assert.ok(await read(`document.querySelector("#agents-drawer").contains(document.activeElement)`))
      await read(`document.querySelector("#agents-drawer button").click()`)
      assert.ok(await until(`document.activeElement.matches("[data-agents-open]")`))
    }
    assert.deepEqual(headerFailures, [])
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})
