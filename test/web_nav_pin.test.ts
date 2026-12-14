import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { selectNavOverflow } from "../src/web/render.ts"
import { HOME } from "../src/web/text.ts"

const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const shellCss = readFileSync(new URL("../src/web/css/shell.css", import.meta.url), "utf8")

const tab = (screen: string, label = screen) => ({ screen, label })

test("Home and Needs me never overflow; other tabs leave last-listed first", () => {
  const general = [
    tab("home", HOME.title),
    tab("board", "Board"),
    tab("tasks", "Tasks"),
    tab("reviews", "Reviews"),
    tab("roadmap", "Roadmap"),
    tab("release", "Release"),
    tab("needs", "Needs me"),
  ]
  const two = selectNavOverflow(general, 2)
  assert.deepEqual(two.overflow.map((item) => item.label), ["Roadmap", "Release"])
  assert.deepEqual(two.stay.map((item) => item.screen), ["home", "board", "tasks", "reviews", "needs"])
  for (const item of two.overflow) assert.notEqual(item.screen, "home")
  for (const item of two.overflow) assert.notEqual(item.screen, "needs")

  const all = selectNavOverflow(general, 20)
  assert.deepEqual(all.stay.map((item) => item.screen), ["home", "needs"])
  assert.equal(all.overflow.some((item) => item.screen === "home" || item.screen === "needs" || item.label === HOME.title), false)

  const titled = selectNavOverflow([
    tab("overview", HOME.title),
    tab("board", "Board"),
    tab("tasks", "Tasks"),
    tab("needs", "Needs me"),
  ], 9)
  assert.deepEqual(titled.stay.map((item) => item.screen), ["overview", "needs"])
  assert.deepEqual(titled.overflow.map((item) => item.label), ["Board", "Tasks"])

  const homeLast = selectNavOverflow([
    tab("board", "Board"),
    tab("tasks", "Tasks"),
    tab("home", HOME.title),
  ], 1)
  assert.deepEqual(homeLast.overflow.map((item) => item.screen), ["tasks"])
  assert.deepEqual(homeLast.stay.map((item) => item.screen), ["board", "home"])

  assert.deepEqual(selectNavOverflow(general, 0).overflow, [])
})

test("fitNav pins Home and Needs me and leaves the phone bottom bar alone", () => {
  const hoist = client.slice(client.indexOf("function hoistNav"), client.indexOf("function hoistChrome"))
  assert.match(hoist, /navOverflowOrder/)
  assert.match(hoist, /utilityLinks\?\.replaceChildren/)
  assert.match(hoist, /more\.hidden = !panel\.childElementCount/)
  assert.doesNotMatch(hoist, /for \(const tab of tabs\.slice\(\)\.reverse\(\)\)/)
  assert.match(shellCss, /@media \(width < 480px\) \{[\s\S]*\.utility \{[^}]*position:\s*fixed/)
  assert.match(shellCss, /@media \(width < 480px\) \{[\s\S]*#nav-host \[data-screen="needs"\] \{ display: none; \}/)
})
