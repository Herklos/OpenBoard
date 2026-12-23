import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { EventLog } from "../../src/events.ts"
import { acquireLock } from "../../src/lock.ts"
import { SB_ARGS, SB_PROFILE } from "../../src/sandbox.ts"
import { Board } from "../../src/store.ts"
import { findChrome, readyTask, tmpProject } from "../helpers.ts"
import { openChrome } from "../ui/chrome-page.ts"

const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")
const now = new Date("2026-12-09T14:48:00.000Z")

function skip(chrome: string | undefined, env: NodeJS.ProcessEnv): string | false {
  if (env[SB_PROFILE] || env[SB_ARGS]) return "sandbox not usable"
  if (!chrome) return "no Chrome"
  return false
}

test("stall strip, agents pill, needs stuck rows and loop-parked cards", { skip: skip(findChrome(), process.env), timeout: 180_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")), () => now)
  const ready = readyTask({ dir: project.dir, logPath: project.log, board, reopen: () => board }, "still ready")
  const parked = readyTask({ dir: project.dir, logPath: project.log, board, reopen: () => board }, "loop parked")
  board.parkCardFailure(parked, { kind: "permission_denied", count: 3, message: "git push denied\nsecond line" })
  board.note("runner_stopped", {
    role: "builder", session: "ses-park", outcome: "failed", reason: "permission_denied", record: parked,
    cause: { kind: "permission_denied", code: "permission_denied", message: "git push denied" },
  })
  board.note("runner_suspended", {
    role: "builder", failures: 3, until: "2026-12-09T18:00:00.000Z", level: 2,
    reason: "3 consecutive failures",
    cause: { kind: "permission_denied", message: "git push denied" },
  })
  board.note("runner_stopped", {
    role: "builder", session: "ses-ready", outcome: "failed", reason: "permission_denied", record: ready,
    cause: { kind: "permission_denied", code: "permission_denied", message: "git push denied" },
  })
  board.close()
  const lock = acquireLock(join(project.dir, ".board", "log"))
  const rejected = join(project.dir, ".board", "inbox", "rejected")
  mkdirSync(rejected, { recursive: true })
  writeFileSync(join(rejected, "20260601T120000000Z-aaaaaaaaaaaaaaaa.json"), JSON.stringify({
    version: 1, id: "aaaaaaaaaaaaaaaa", created_at: "2026-06-01T12:00:00.000Z", by: { user: "u" }, via: "web",
    action: "approve", args: { id: ready }, error: { code: "duplicate_link", message: "The card changed.", next: "Open it again." },
  }) + "\n")
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser, "stall-visibility")
  try {
    const localHm = await page.read(`(() => { const d = new Date("2026-12-09T18:00:00.000Z"); return String(d.getHours()).padStart(2,"0") + ":" + String(d.getMinutes()).padStart(2,"0") })()`)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("#stall")`), true)
    await page.read(axeSource)
    for (const width of [1280, 390]) {
      for (const theme of ["dark", "light"]) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 800 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        const strip = await page.read(`(() => {
          const stall = document.querySelector("#stall")
          const stopped = document.querySelector("[data-stopped], .banner-danger")
          const shell = document.querySelector(".shell")
          const beforeMain = shell && stall ? shell.compareDocumentPosition(stall) & Node.DOCUMENT_POSITION_FOLLOWING : 0
          const buttons = [...(stall?.querySelectorAll(".stall-acts .btn, .stall-acts button, .stall-acts a.btn") ?? [])].map((node) => node.textContent.trim())
          return {
            label: stall?.getAttribute("aria-label") || "",
            reason: stall?.getAttribute("data-stall") || "",
            text: stall?.innerText || "",
            buttons,
            afterShell: Boolean(beforeMain),
            stoppedVisible: Boolean(stopped && stopped.getClientRects().length),
          }
        })()`) as { label: string; reason: string; text: string; buttons: string[]; afterShell: boolean; stoppedVisible: boolean }
        assert.equal(strip.label, "Board stalled")
        assert.equal(strip.reason, "suspended")
        assert.equal(strip.stoppedVisible, false)
        assert.equal(strip.afterShell, true)
        assert.match(strip.text, /Ready cards? can't start/)
        assert.match(strip.text, new RegExp(String(localHm)))
        assert.match(strip.text, new RegExp(ready))
        assert.equal(strip.buttons[0], `Inspect ${ready}`)
        assert.equal(strip.buttons[1], "Resume builder")
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
    await page.read(`location.hash = "#/board"; true`)
    assert.equal(await page.until(`document.querySelector(".stall-mark")`), true)
    await page.read(`document.querySelector(".stall-mark").click(); true`)
    assert.equal(await page.until(`document.activeElement && document.activeElement.id === "stall"`), true)

    const pill = await page.read(`document.querySelector("[data-status]")?.getAttribute("aria-label") || ""`) as string
    assert.doesNotMatch(pill, /rejected/)
    assert.match(pill, /suspended|Paused|limit|running|Idle|Usage/i)
    await page.read(`document.querySelector("[data-status]").click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-agents-pop]")`), true)
    const pop = await page.read(`(() => {
      const pop = document.querySelector("[data-agents-pop]")
      const link = pop?.querySelector("a")
      const style = link ? getComputedStyle(link).textDecorationLine : ""
      return {
        tag: pop?.tagName || "",
        role: pop?.getAttribute("role") || "",
        title: pop?.querySelector(".ap-title h2")?.textContent?.trim() || "",
        meter: pop?.querySelector("[role=meter]")?.getAttribute("role") || "",
        foot: pop?.querySelector(".ap-strip")?.innerText || "",
        underline: style,
        hash: location.hash,
      }
    })()`) as { tag: string; role: string; title: string; meter: string; foot: string; underline: string; hash: string }
    assert.equal(pop.tag, "DIV")
    assert.equal(pop.role, "dialog")
    assert.ok(pop.title.length > 0)
    assert.equal(pop.meter, "meter")
    assert.match(pop.foot, /1 rejected inbox file/)
    assert.match(pop.foot, /Needs me/)
    assert.doesNotMatch(pop.underline, /underline/)
    assert.equal(pop.hash.includes("/needs"), false)
    const popAxe = await page.read(`axe.run(document.querySelector("[data-agents-pop]"), { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id))`) as string[]
    assert.equal(popAxe.includes("listitem"), false)
    assert.equal(popAxe.includes("link-in-text-block"), false)

    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    assert.equal(await page.until(`!document.querySelector("[data-agents-pop]")`), true)
    assert.equal(await page.until(`document.activeElement === document.querySelector("[data-status]")`), true)
    await page.read(`document.querySelector("[data-status]").click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-agents-pop]")`), true)

    await page.read(`location.hash = "#/needs"; true`)
    assert.equal(await page.until(`document.querySelector("[data-needs-page] h2")`), true)
    const needs = await page.read(`(() => {
      const heads = [...document.querySelectorAll("[data-needs-page] [data-list] h2, [data-needs-page] h2")].map((node) => node.textContent.trim())
      const list = document.querySelector("[data-list]")
      const rejected = document.querySelector("[data-rejected-files]")
      const joined = document.querySelector("[data-caused-by]")
      const ids = [...document.querySelectorAll("[data-needs-page] [data-row]")].map((node) => node.getAttribute("data-id"))
      return {
        first: heads[0] || "",
        joined: Boolean(joined),
        ids,
        rejectedAfter: Boolean(list && rejected && (list.compareDocumentPosition(rejected) & Node.DOCUMENT_POSITION_FOLLOWING)),
      }
    })()`) as { first: string; joined: boolean; ids: string[]; rejectedAfter: boolean }
    assert.match(needs.first, /Stuck now/)
    assert.equal(needs.joined, true)
    assert.equal(needs.ids.includes(ready), true)
    assert.equal(needs.ids.includes(parked), true)
    assert.equal(needs.rejectedAfter, true)

    await page.read(`location.hash = "#/board"; true`)
    assert.equal(await page.until(`document.querySelector("[data-id='${parked}'] .attn-label, .bcard .attn-label")`), true)
    const label = await page.read(`(() => {
      const card = [...document.querySelectorAll(".bcard")].find((node) => (node.textContent || "").includes(${JSON.stringify(parked)}))
      return card?.querySelector(".attn-label")?.textContent?.trim() || ""
    })()`) as string
    assert.equal(label, "Paused after 3 failures")
    await page.read(`(() => { const card = [...document.querySelectorAll(".bcard")].find((node) => (node.textContent || "").includes(${JSON.stringify(parked)})); card?.querySelector("a")?.click(); return true })()`)
    assert.equal(await page.until(`document.querySelector(".park")`), true)
    const drawer = await page.read(`(() => {
      const park = document.querySelector(".park")
      const buttons = [...park.querySelectorAll("button")].map((node) => node.textContent.trim())
      return { text: park.innerText, buttons }
    })()`) as { text: string; buttons: string[] }
    assert.match(drawer.text, /Paused after 3 identical failures/)
    assert.match(drawer.text, /git push denied/)
    assert.ok(drawer.buttons.some((label) => label === "Copy" || label.startsWith("Copy")))
    assert.ok(drawer.buttons.includes("Re-queue"))
    assert.ok(drawer.buttons.includes("Archive"))
    assert.ok(drawer.buttons.includes("Copy CLI"))
    const attempts = await page.read(`document.querySelector(".park-tries summary")?.textContent?.trim() || ""`) as string
    assert.match(attempts, /Attempts · 3/)
    const blockedCallouts = await page.read(`[...document.querySelectorAll("[role=dialog] .callout-danger")].map((node) => node.innerText.trim())`) as string[]
    assert.deepEqual(blockedCallouts.filter((text) => /repeated_failure/.test(text)), [])

    await page.read(`(() => { if (document.querySelector("[data-agents-pop]")) document.querySelector("[data-status]")?.click(); return true })()`)
    assert.equal(await page.until(`!document.querySelector("[data-agents-pop]")`), true)
    await page.read(`window.dispatchEvent(new Event("openboard-agents")); true`)
    assert.equal(await page.until(`document.querySelector("[data-agents-pop] .pop-block")`), true)
    const block = await page.read(`document.querySelector("[data-agents-pop] .pop-block")?.innerText || ""`) as string
    assert.match(block, /suspended|Resume/)

    await page.read(`location.hash = "#/needs"; true`)
    assert.equal(await page.until(`document.querySelector("[data-needs-count]")`), true)
    const badge = await page.read(`(() => {
      const count = Number(document.querySelector("[data-needs-count]")?.textContent || "0")
      const shown = Number(document.querySelector(".needs-badge")?.textContent || "0")
      return { count, shown }
    })()`) as { count: number; shown: number }
    assert.equal(badge.shown, badge.count + 1)

    await page.read(`location.hash = "#/board"; true`)
    assert.equal(await page.until(`document.querySelector(".bcard .attn-acts")`), true)
    const cardActs = await page.read(`(() => {
      const card = [...document.querySelectorAll(".bcard")].find((node) => (node.textContent || "").includes(${JSON.stringify(parked)}))
      return [...(card?.querySelectorAll(".attn-acts button") ?? [])].map((node) => node.textContent.trim())
    })()`) as string[]
    assert.ok(cardActs.includes("Re-queue"))
    assert.ok(cardActs.includes("Archive"))
  } finally {
    await page.close()
    await web.close()
    lock.release()
  }
})

test("paused stall strip is info and daily_limit stays axe-clean", { skip: skip(findChrome(), process.env), timeout: 180_000 }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const cfgPath = join(project.dir, ".board", "config.yaml")
  writeFileSync(cfgPath, readFileSync(cfgPath, "utf8").replace("max_sessions_per_day: 20", "max_sessions_per_day: 1"))
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")), () => now)
  readyTask({ dir: project.dir, logPath: project.log, board, reopen: () => board }, "waiting")
  board.close()
  writeFileSync(join(project.dir, ".board", "runner.stop"), "")
  const lock = acquireLock(join(project.dir, ".board", "log"))
  const { startWeb } = await import("../../src/web/server.ts")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser, "stall-tones")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}` })
    assert.equal(await page.until(`document.querySelector("#stall")`), true)
    await page.read(axeSource)
    const paused = await page.read(`(() => {
      const stall = document.querySelector("#stall")
      return { className: stall?.className || "", reason: stall?.getAttribute("data-stall") || "", icon: stall?.querySelector(".stall-icon")?.textContent || "" }
    })()`) as { className: string; reason: string; icon: string }
    assert.equal(paused.reason, "paused")
    assert.match(paused.className, /banner-info/)
    assert.equal(paused.className.includes("banner-warn"), false)
    assert.equal(paused.icon, "‖")
    const pausedAxe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id))`) as string[]
    assert.deepEqual(pausedAxe, [])
    await page.read(`document.querySelector("[data-status]").click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-agents-pop]")?.innerText`), true)
    const pausedPop = await page.read(`(() => {
      const pop = document.querySelector("[data-agents-pop]")
      return { foot: pop?.querySelector(".ap-foot button")?.textContent?.trim() || "", blocks: [...(pop?.querySelectorAll(".pop-block") ?? [])].map((node) => node.innerText).join(" | ") }
    })()`) as { foot: string; blocks: string }
    assert.equal(pausedPop.foot, "Resume all")
    assert.doesNotMatch(pausedPop.blocks, /Runner paused/)
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    assert.equal(await page.until(`!document.querySelector("[data-agents-pop]")`), true)
    lock.release()
    const log = EventLog.open(project.log)
    const ts = new Date().toISOString()
    log.append("runner_started", { role: "builder", session: "ses-day" }, ts)
    log.append("runner_stopped", { role: "builder", session: "ses-day", outcome: "idle", reason: "idle" }, ts)
    log.close()
    const again = acquireLock(join(project.dir, ".board", "log"))
    try {
      await page.read(`location.hash = "#/board"; true`)
      assert.equal(await page.until(`document.querySelector("#stall")?.getAttribute("data-stall") === "daily_limit"`), true)
      const dailyAxe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.id))`) as string[]
      assert.deepEqual(dailyAxe, [])
    } finally {
      again.release()
    }
  } finally {
    await page.close()
    await web.close()
    try { lock.release() } catch { /* already released */ }
  }
})
