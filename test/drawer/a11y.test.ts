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

test("the card drawer on Expo has a dialog role and no axe violations", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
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
    await page.read(`[...document.querySelectorAll("[role='button']")].find((el) => (el.textContent || "").includes("Drawer a11y card"))?.click(); true`)
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='card-detail']"))`), true)
    await page.read(axeSource)
    await page.read(stylesReadySource)
    const shape = await page.read(`(() => {
      const drawer = document.querySelector("[data-testid='card-detail']") || document.querySelector(".drawer")
      const dialog = drawer?.closest("[role='dialog']") || document.querySelector("[role='dialog']")
      return {
        hasDrawer: Boolean(drawer),
        role: dialog?.getAttribute("role") || drawer?.getAttribute("role") || "",
        close: Boolean(document.querySelector("[aria-label='Close']")),
        title: (drawer?.innerText || "").includes(${JSON.stringify(id)}),
      }
    })()`) as { hasDrawer: boolean; role: string; close: boolean; title: boolean }
    assert.equal(shape.hasDrawer, true)
    assert.equal(shape.role, "dialog")
    assert.equal(shape.close, true)
    assert.equal(shape.title, true)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        assert.equal(await page.until(themeReadySource(theme)), true)
        const target = `document.querySelector("[data-testid='card-detail']") || document.querySelector("[role='dialog']")`
        const axe = await page.read(`axe.run(${target}, { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.impact + " " + item.id))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
      }
    }
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    assert.equal(await page.until(`!document.querySelector("[data-testid='card-detail']")`), true)
  } finally {
    await page.close()
    await web.close()
  }
})
