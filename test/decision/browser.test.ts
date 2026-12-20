import assert from "node:assert/strict"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { drainInbox } from "../../src/inbox.ts"
import { Board } from "../../src/store.ts"
import { A, B, findChrome, stylesReadySource, themeReadySource, tmpProject, waitForMounted } from "../helpers.ts"
import { openChrome } from "../ui/chrome-page.ts"

const { startWeb } = await import("../../src/web/server.ts")
const axeSource = readFileSync(new URL("../../node_modules/axe-core/axe.min.js", import.meta.url), "utf8")

test("linked rows and decision states in the card drawer", { skip: findChrome() ? false : "no Chrome" }, async (t) => {
  const browser = findChrome()!
  const project = tmpProject()
  assert.equal(project.cli(["init"]).code, 0)
  const boardDir = join(project.dir, ".board")
  const board = Board.open(join(boardDir, "log/events.ndjson"), loadConfig(boardDir))
  let n = 0
  const gate = (title: string) => {
    n += 1
    const { id } = board.file({ kind: "spec_row", title }, "planner")
    const plan = `plan-${n}`
    const rev = `rev-${n}`
    const planned = board.claim("planner", { ...A, session: plan, agent: "planner" }, id)
    if ("none" in planned || planned.record.id !== id) throw new Error(`planner did not claim ${id}`)
    board.submit(plan, id, { summary: "draft" })
    const reviewed = board.claim("reviewer", { ...B, session: rev, agent: "reviewer" }, id)
    if ("none" in reviewed || reviewed.record.id !== id) throw new Error(`reviewer did not claim ${id}`)
    board.verify(rev, id, { verdict: "accept" })
    return id
  }
  const main = gate("Needs a decision")
  const other = board.file({ kind: "spec_row", title: "Other spec" }, "owner")
  board.link(other.id, { type: "depends_on", target: main }, "owner")
  board.link(other.id, { type: "related_to", target: main }, "owner")
  const empty = board.file({ kind: "spec_row", title: "Empty card" }, "owner")
  const hub = board.file({ kind: "spec_row", title: "Hub" }, "owner")
  for (let i = 1; i <= 6; i++) {
    const row = board.file({ kind: "spec_row", title: `Rel ${i}` }, "owner")
    board.link(hub.id, { type: "related_to", target: row.id }, "owner")
  }
  const applyId = gate("Apply me")
  const saved = gate("Saved decision")
  const web = await startWeb({ root: project.dir, host: "127.0.0.1", port: 0, write: true }); t.after(() => web.close())
  const page = await openChrome(browser, "uxf-decision")
  const inboxDir = join(boardDir, "inbox")
  const inboxNames = () => { try { return readdirSync(inboxDir).filter((name) => name.endsWith(".json") && !name.startsWith(".")) } catch { return [] } }
  let nav = 0
  const openCard = async (id: string, path: "expo" | "legacy" = "expo") => {
    const search = `?v=${++nav}`
    if (path === "legacy") {
      await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/legacy${search}#t=${web.token}&card=${encodeURIComponent(id)}` })
      assert.equal(await waitForMounted(page, `!document.querySelector("[data-view-error], [data-offline]") && document.querySelector(".drawer-idrow")?.innerText?.includes(${JSON.stringify(id)}) && Boolean(document.querySelector("#card-title"))`, { search, timeout: 20_000, interval: 60 }), true, id)
      return
    }
    await page.send("Page.navigate", { url: `http://127.0.0.1:${web.port}/board?card=${encodeURIComponent(id)}&v=${nav}#t=${web.token}` })
    assert.equal(await page.until(`Boolean(document.querySelector("[data-testid='card-detail']") && document.querySelector(".drawer-idrow")?.innerText?.includes(${JSON.stringify(id)}) && document.querySelector("#card-title"))`), true, id)
  }
  const scan = async (label: string) => {
    await page.read(axeSource)
    for (const width of [1280, 390] as const) {
      for (const theme of ["dark", "light"] as const) {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
        await page.read(`localStorage.setItem("openboard-scheme", ${JSON.stringify(theme)}); document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`)
        await page.read(stylesReadySource)
        assert.equal(await page.until(themeReadySource(theme)), true, `${label} ${theme}`)
        const axe = await page.read(`axe.run(document.querySelector(".drawer"), { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.impact + " " + item.id))`) as string[]
        assert.deepEqual(axe, [], `${label} ${theme} ${width} ${axe?.join("; ")}`)
      }
    }
  }
  try {
    await openCard(main)
    assert.equal(await page.until(`document.querySelector(".drawer")?.innerText?.includes("1 card waits on this")`), true)
    const linked = await page.read(`(() => {
      const rows = [...document.querySelectorAll(".lrow")].filter((node) => node.textContent?.includes(${JSON.stringify(other.id)}))
      return { once: rows.length, related: /Related/.test(document.querySelector(".drawer")?.innerText || ""), pill: rows[0]?.querySelector(".pill")?.textContent || "" }
    })()`) as { once: number; related: boolean; pill: string }
    assert.equal(linked.once, 1)
    assert.equal(linked.related, false)
    assert.ok(linked.pill === "Draft" || linked.pill === "Ready" || linked.pill === "Blocked", linked.pill)
    await openCard(other.id)
    assert.equal(await page.until(`document.querySelector(".drawer")?.innerText?.includes("Blocked by")`), true)
    assert.equal(String(await page.read(`[...document.querySelectorAll(".lrow")].find((node) => node.textContent.includes(${JSON.stringify(main)}))?.querySelector(".pill")?.textContent`)), "Needs you")
    await openCard(hub.id)
    assert.equal(await page.until(`document.querySelector(".more")?.textContent === "Show all 6"`), true)
    assert.equal(String(await page.read(`getComputedStyle(document.querySelector(".lg li:nth-child(4)")).display`)), "none")
    await page.read(`document.querySelector(".more")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".more")?.textContent === "Show fewer"`), true)
    assert.notEqual(String(await page.read(`getComputedStyle(document.querySelector(".lg li:nth-child(4)")).display`)), "none")
    await openCard(empty.id)
    assert.equal(await page.until(`[...document.querySelectorAll(".drawer .hint")].some((node) => node.textContent === "No links to or from this card.")`), true)
    for (const width of [1440, 820, 390]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 480 })
      assert.equal(await page.read(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, String(width))
    }
    await openCard(main)
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true })
    assert.equal(await page.until(`Boolean(document.querySelector(".lrow"))`), true)
    await page.read(stylesReadySource)
    const touch = Number(await page.read(`document.querySelector(".lrow")?.getBoundingClientRect().height || 0`))
    assert.ok(touch >= 44, String(touch))
    await scan("links")
    const doc = await page.read(`axe.run(document, { resultTypes: ["violations"] }).then((result) => result.violations.map((item) => item.impact + " " + item.id))`) as string[]
    assert.deepEqual(doc, [], doc?.join("; "))
    const structure = await page.read(`({
      bad: document.querySelectorAll(".drawer aside, .drawer header, .drawer footer").length,
      role: document.querySelector(".drawer")?.getAttribute("role"),
      tag: document.querySelector(".drawer")?.tagName,
      banners: document.querySelectorAll("header.shell, [data-testid='app-shell']").length,
      inert: document.querySelector("[data-testid='app-shell']")?.hasAttribute("inert") === true
        || ["header.shell", "main.screen", "nav.bottom"].every((sel) => document.querySelector(sel)?.hasAttribute("inert")),
    })`) as { bad: number; role: string; tag: string; banners: number; inert: boolean }
    assert.equal(structure.bad, 0)
    assert.equal(structure.role, "dialog")
    assert.equal(structure.tag, "DIV")
    assert.ok(structure.banners >= 1, String(structure.banners))
    assert.equal(structure.inert, true)
    await openCard(applyId, "legacy")
    assert.equal(await page.until(`document.querySelector(".drawer [aria-label='Approve']")`), true)
    await page.read(`document.querySelector(".drawer [aria-label='Approve']")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".drawer .pill")?.textContent === "Approving\u2026"`), true)
    assert.match(String(await page.read(`document.querySelector(".callout-accent")?.innerText || ""`)), /Approval sent/)
    const held = await page.read(`(() => {
      const buttons = [...document.querySelectorAll(".drawer-foot .actions button")]
      buttons[0]?.focus()
      return { n: buttons.length, disabled: buttons.every((node) => node.getAttribute("aria-disabled") === "true" && node.disabled === false) }
    })()`) as { n: number; disabled: boolean }
    assert.equal(held.n, 2)
    assert.equal(held.disabled, true)
    const before = inboxNames()
    assert.equal(before.length, 1)
    await page.read(`document.querySelector(".drawer-foot .actions button")?.click(); true`)
    assert.equal(inboxNames().length, 1)
    await scan("approving")
    await drainInbox(board, boardDir)
    assert.equal(await page.until(`document.querySelector(".callout-ok strong")?.textContent === "Approved"`), true)
    assert.match(String(await page.read(`document.querySelector(".drawer [role=status]")?.textContent || ""`)), /Approved\. Moved to /)
    assert.match(String(await page.read(`document.querySelector(".callout-ok")?.innerText || ""`)), /Moved to /)
    assert.equal(await page.until(`document.activeElement?.id === "card-title"`), true)
    await page.read(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`)
    assert.equal(await page.read(`document.activeElement?.id === "card-title"`), true)
    await scan("applied")
    await openCard(main, "legacy")
    assert.equal(await page.until(`document.querySelector(".drawer [aria-label='Approve']")`), true)
    await page.read(`document.querySelector(".drawer [aria-label='Approve']")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".drawer .pill")?.textContent === "Approving\u2026"`), true)
    const file = inboxNames()[0]!
    const queued = JSON.parse(readFileSync(join(inboxDir, file), "utf8")) as { seen?: { pendingHash?: string } }
    queued.seen = { ...(queued.seen ?? {}), pendingHash: "f".repeat(64) }
    writeFileSync(join(inboxDir, file), JSON.stringify(queued))
    await drainInbox(board, boardDir)
    assert.equal(await page.until(`document.querySelector(".callout-danger")?.innerText?.includes("didn\u2019t apply")`), true)
    assert.match(String(await page.read(`document.querySelector(".drawer [role=status]")?.textContent || ""`)), /didn\u2019t apply/)
    assert.equal(await page.read(`(() => { const node = document.querySelector(".drawer [aria-label='Retry approval']"); return Boolean(node) && node.getAttribute("aria-disabled") !== "true" && node.disabled === false })()`), true)
    await scan("refused")
    await page.read(`document.querySelector(".drawer [aria-label='Retry approval']")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".drawer .pill")?.textContent === "Approving\u2026"`), true)
    assert.ok(inboxNames().length >= 1)
    await drainInbox(board, boardDir)
    assert.equal(await page.until(`document.querySelector(".callout-ok strong")?.textContent === "Approved"`), true)
    assert.match(String(await page.read(`document.querySelector(".drawer [role=status]")?.textContent || ""`)), /Approved\. Moved to /)
    assert.equal(await page.read(`document.querySelector(".callout-danger")`), null)
    board.close()
    await openCard(saved, "legacy")
    assert.equal(await page.until(`document.querySelector(".drawer [aria-label='Approve']")`), true)
    await page.read(`document.querySelector(".drawer [aria-label='Approve']")?.click(); true`)
    assert.equal(await page.until(`document.querySelector(".drawer .pill")?.textContent === "Approval saved"`), true, String(await page.read(`(document.querySelector(".drawer .pill")?.textContent || "") + " || " + (document.querySelector(".drawer-foot")?.innerText || "") + " || " + (document.querySelector(".callout")?.innerText || "")`)))
    assert.match(String(await page.read(`document.querySelector(".drawer")?.innerText || ""`)), /openboard up/)
    assert.equal(await page.read(`Boolean([...document.querySelectorAll("button")].find((node) => node.textContent === "Copy command"))`), true)
    await scan("offline")
  } finally {
    await page.close()
    await web.close()
    board.close()
  }
})
