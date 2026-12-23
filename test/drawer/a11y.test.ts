import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { Board } from "../../src/store.ts"
import { findChrome, readyTask, stylesReadySource, themeReadySource, tmpProject } from "../helpers.ts"
import { openChrome } from "../ui/chrome-page.ts"
import { join } from "node:path"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

test("the card drawer on Expo has focus wrap, restore, inert background, and no axe violations", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const board = Board.open(project.log, loadConfig(join(project.dir, ".board")))
  const id = readyTask({ board } as never, "Drawer a11y card")
  board.close()
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser, "uxf-drawer")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}&domain=engineering&dscreen=board` })
    assert.equal(await page.until(`(document.body?.textContent || "").includes("Drawer a11y card")`), true)
    await page.read(`[...document.querySelectorAll("[role='button']")].find((el) => (el.textContent || "").includes("Drawer a11y card"))?.focus(); [...document.querySelectorAll("[role='button']")].find((el) => (el.textContent || "").includes("Drawer a11y card"))?.click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='card-detail']"))`), true)
    await page.read(axeSource)
    await page.read(stylesReadySource)
    const shape = await page.read(`(() => {
      const drawer = document.querySelector("[data-testid='card-detail']") || document.querySelector(".drawer")
      const dialog = drawer?.closest("[role='dialog']") || drawer || document.querySelector("[role='dialog']")
      return {
        hasDrawer: Boolean(drawer),
        role: dialog?.getAttribute("role") || "",
        modal: dialog?.getAttribute("aria-modal") || "",
        close: Boolean(document.querySelector("[aria-label='Close']")),
        title: (drawer?.innerText || "").includes(${JSON.stringify(id)}),
        inert: Boolean(document.querySelector("[data-testid='app-shell']")?.hasAttribute("inert")),
      }
    })()`) as { hasDrawer: boolean; role: string; modal: string; close: boolean; title: boolean; inert: boolean }
    assert.equal(shape.hasDrawer, true)
    assert.equal(shape.role, "dialog")
    assert.equal(shape.modal, "true")
    assert.equal(shape.close, true)
    assert.equal(shape.title, true)
    assert.equal(shape.inert, true)
    assert.equal(await page.until(`document.activeElement?.id === "card-title"`), true)
    await page.read(`(() => {
      const root = document.querySelector("[data-testid='card-detail']") || document.querySelector("[role='dialog']")
      const list = [...root.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((node) => !node.hasAttribute("disabled"))
      list[list.length - 1].focus()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
      return true
    })()`)
    const wrapped = await page.read(`(() => {
      const root = document.querySelector("[data-testid='card-detail']") || document.querySelector("[role='dialog']")
      const list = [...root.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((node) => !node.hasAttribute("disabled"))
      return document.activeElement === list[0]
    })()`)
    assert.equal(wrapped, true)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        assert.equal(await page.until(themeReadySource(theme)), true)
        const target = `document.querySelector("[data-testid='card-detail']") || document.querySelector("[role='dialog']")`
        const axe = await page.read(`axe.run(${target}, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.impact + " " + item.id))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    assert.equal(await page.until(`!document.querySelector("[data-testid='card-detail']")`), true)
    const after = await page.read(`(() => ({
      inert: Boolean(document.querySelector("[data-testid='app-shell']")?.hasAttribute("inert")),
      focus: Boolean(document.activeElement && ((document.activeElement.textContent || "").includes("Drawer a11y card") || document.activeElement.getAttribute("aria-label")?.includes("Drawer a11y card"))),
    }))()`) as { inert: boolean; focus: boolean }
    assert.equal(after.inert, false)
    assert.equal(after.focus, true)
  } finally {
    await page.close()
    await web.close()
  }
})

test("orchestrator opener works and whole-document axe is clean at 1280 and 390", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser, "uxf-orch")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='app-shell']"))`), true)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-slot='orchestrator'] button, .ask-bar, [aria-label='Ask the orchestrator']"))`), true)
    await page.read(`document.querySelector("[data-slot='orchestrator'] button, .ask-bar, [aria-label='Ask the orchestrator']")?.click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='orchestrator'], [data-orchestrator]"))`), true)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='app-shell']")?.hasAttribute("inert"))`), true)
    await page.read(axeSource)
    await page.read(stylesReadySource)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        assert.equal(await page.until(themeReadySource(theme)), true)
        const axe = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.impact + " " + item.id))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
  } finally {
    await page.close()
    await web.close()
  }
})
