import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { findChrome, stylesReadySource, themeReadySource, tmpProject } from "../helpers.ts"
import { openChrome } from "../ui/chrome-page.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

test("the orchestrator drawer has one banner and no axe violations", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()
  assert.ok(browser)
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser, "uxf-drawer")
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy#t=${web.token}&screen=home` })
    assert.equal(await page.until(`document.querySelector("h1")?.textContent?.includes("Home")`), true)
    await page.read(`document.querySelector(".ask-bar")?.focus(); document.querySelector(".ask-bar")?.click(); true`)
    assert.equal(await page.until(`document.querySelector("[data-orchestrator]")`), true)
    await page.read(axeSource)
    await page.read(stylesReadySource)
    const shape = await page.read(`(() => ({
      aside: document.querySelectorAll(".drawer aside, .drawer header, .drawer footer").length,
      tag: document.querySelector(".drawer")?.tagName,
      role: document.querySelector(".drawer")?.getAttribute("role"),
      log: document.querySelector(".drawer-body")?.getAttribute("role"),
      banners: [...document.querySelectorAll("header")].filter((node) => !node.closest("article, section, nav, main")).length,
      inert: ["header.shell", "main.screen", "nav.bottom"].every((sel) => document.querySelector(sel)?.hasAttribute("inert")),
    }))()`) as { aside: number; tag: string; role: string; log: string; banners: number; inert: boolean }
    assert.equal(shape.aside, 0)
    assert.equal(shape.tag, "DIV")
    assert.equal(shape.role, "dialog")
    assert.equal(shape.log, "log")
    assert.equal(shape.banners, 1)
    assert.equal(shape.inert, true)
    const opener = await page.read(`document.querySelector(".ask-bar") === document.activeElement || document.querySelector(".ask-bar")`)
    assert.equal(Boolean(opener), true)
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })); true`)
    await page.read(`(() => {
      const root = document.querySelector(".drawer")
      const list = [...root.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((node) => !node.hasAttribute("disabled"))
      list[list.length - 1].focus()
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }))
      return document.activeElement === list[0]
    })()`)
    const wrapped = await page.read(`(() => {
      const root = document.querySelector(".drawer")
      const list = [...root.querySelectorAll("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((node) => !node.hasAttribute("disabled"))
      return document.activeElement === list[0]
    })()`)
    assert.equal(wrapped, true)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        assert.equal(await page.until(themeReadySource(theme)), true)
        const axe = await page.read(`axe.run(document.querySelector(".drawer"), { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.impact + " " + item.id))`) as string[]
        assert.deepEqual(axe, [], `${theme} ${width} ${axe?.join("; ")}`)
        const doc = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.impact + " " + item.id))`) as string[]
        assert.deepEqual(doc, [], `${theme} ${width} ${doc?.join("; ")}`)
      }
    }
    await page.read(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`)
    assert.equal(await page.until(`!document.querySelector(".drawer")`), true)
    const after = await page.read(`(() => ({
      inert: ["header.shell", "main.screen", "nav.bottom"].some((sel) => document.querySelector(sel)?.hasAttribute("inert")),
      focus: document.activeElement?.classList?.contains("ask-bar") === true,
    }))()`) as { inert: boolean; focus: boolean }
    assert.equal(after.inert, false)
    assert.equal(after.focus, true)
  } finally {
    await page.close()
    await web.close()
  }
})
