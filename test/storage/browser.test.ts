import assert from "node:assert/strict"
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { applyItem, deposit } from "../../src/inbox.ts"
import { loadConfig } from "../../src/config.ts"
import { putBytes } from "../../src/attachments/store.ts"
import { Board } from "../../src/store.ts"
import { findChrome, stylesReadySource, themeReadySource, tmpProject } from "../helpers.ts"
import { openChrome } from "../ui/chrome-page.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

function heifBytes(mark: number) {
  const buf = Buffer.alloc(16)
  buf.write("ftyp", 4, "ascii")
  buf.write("heic", 8, "ascii")
  buf[15] = mark
  return buf
}

function fileHeic(boardDir: string, name: string, mark: number) {
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  try {
    const stored = putBytes(boardDir, heifBytes(mark))
    const filed = deposit(boardDir, "file", { kind: "spec_row", title: name, attachments: [{ sha256: stored.sha256, name }] })
    return (applyItem(board, filed.item) as { id: string }).id
  } finally { board.close() }
}

test("settings attachments dialog and a HEIC preview", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()!
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const withTool = fileHeic(boardDir, "IMG_4821.heic", 1)
  const bin = join(project.dir, "bin")
  mkdirSync(bin)
  const sips = join(bin, "sips")
  writeFileSync(sips, "#!/bin/sh\nprev=\nfor arg in \"$@\"; do if [ \"$prev\" = \"--out\" ]; then printf '\\377\\330\\377\\000' > \"$arg\"; fi; prev=$arg; done\n")
  chmodSync(sips, 0o755)
  const saved = process.env.PATH
  process.env.PATH = `${bin}:${saved ?? ""}`
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, open: true, write: true }); t.after(() => web.close())
  const page = await openChrome(browser, "attf-storage")
  const axe = async (root: string, label: string, mode: "legacy" | "expo" = "legacy") => {
    await page.read(`${axeSource}\n;void 0`)
    for (const width of [1440, 820, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 480 })
        if (mode === "expo") {
          await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        } else {
          await page.read(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        }
        await page.read(stylesReadySource)
        assert.equal(await page.until(themeReadySource(theme)), true, `${label} ${theme}`)
        const violations = await page.read(`axe.run(document.querySelector(${JSON.stringify(root)}), { resultTypes: ["violations"] }).then((result) => result.violations.filter((item) => item.impact === "serious" || item.impact === "critical").map((item) => item.id))`) as string[]
        assert.deepEqual(violations, [], `${label} ${theme} ${width} ${violations?.join(" ")}`)
      }
    }
  }
  try {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#/settings&t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.body && document.body.innerText.includes("Local only"))`), true)
    await axe("[data-settings]", "settings", "expo")
    await page.read(`document.getElementById("storage-mode").focus(); document.getElementById("storage-mode").click(); true`)
    assert.equal(await page.until(`Boolean(document.getElementById("store-title")) && document.activeElement?.textContent === "Cancel"`), true)
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    assert.equal(await page.until(`!document.getElementById("store-title") && document.activeElement?.id === "storage-mode"`), true)
    await page.read(`document.querySelector('[aria-label="Theme"] [role="radio"]').focus(); document.getElementById("storage-mode").click(); true`)
    assert.equal(await page.until(`Boolean(document.getElementById("store-title")) && document.activeElement?.textContent === "Cancel"`), true)
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    assert.equal(await page.until(`!document.getElementById("store-title") && document.activeElement?.id === "storage-mode"`), true)
    await page.read(`document.getElementById("storage-mode").click(); true`)
    assert.equal(await page.until(`Boolean(document.getElementById("store-title"))`), true)
    await page.read(`[...document.querySelectorAll("dialog button")].find((node) => node.textContent === "Commit attachments").click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("Committed with the repo") && document.body.innerText.includes("Use Git LFS")`), true)
    await page.read(`document.getElementById("lfs-hide").click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("Show how") && document.activeElement?.id === "lfs-show"`), true)
    await page.send("Page.reload", { ignoreCache: true })
    assert.equal(await page.until(`document.body.innerText.includes("Show how")`), true)
    await page.read(`document.getElementById("lfs-show").click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("Use Git LFS")`), true)
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/#t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.querySelector("h1") || document.querySelector("[data-testid='app-shell']"))`), true)
    await page.read(`location.hash = ${JSON.stringify(`#/board&card=${withTool}`)}; true`)
    assert.equal(await page.until(`document.querySelector(".att-badge")?.textContent === "HEIC"`), true)
    await page.read(`document.querySelector(".att-th").click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("Preview of the original HEIC") && document.body.innerText.includes(" · ") && [...document.querySelectorAll("button")].some((node) => node.textContent === "Download original")`), true)
    await axe(".drawer", "preview", "expo")
    await page.read(`document.querySelector("[data-lb-close]").click(); true`)
    const none = fileHeic(boardDir, "IMG_4822.heic", 2)
    const empty = join(project.dir, "empty-path")
    mkdirSync(empty)
    process.env.PATH = empty
    await page.read(`location.hash = ${JSON.stringify(`#/board&card=${none}`)}; true`)
    assert.equal(await page.until(`(() => { const tile = document.querySelector(".att-nopv .att-miss"); return !!tile?.querySelector("svg") && tile.querySelector("b")?.textContent === "HEIC photo" && !!tile.querySelector(".meta")?.textContent && tile.querySelector("b")?.nextElementSibling === tile.querySelector(".meta") })()`), true)
    await page.read(`document.querySelector(".att-nopv").click(); true`)
    assert.equal(await page.until(`document.body.innerText.includes("No preview for this photo")`), true)
    await axe(".drawer", "fallback", "expo")
  } finally {
    process.env.PATH = saved
    await page.close()
    await web.close()
  }
})
