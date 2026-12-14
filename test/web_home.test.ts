import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

class NodeEl {
  tag: string
  children: (NodeEl | { data: string })[] = []
  attrs: Record<string, string> = {}
  dataset: Record<string, string> = {}
  parent: NodeEl | null = null
  value = ""
  disabled = false
  hidden = false
  scrollHeight = 0
  scrollTop = 0
  clientHeight = 0
  html = ""
  constructor(tag: string) { this.tag = tag }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())
      this.dataset[key] = value
    }
  }
  append(...nodes: (NodeEl | { data: string })[]) {
    for (const node of nodes) {
      if (node instanceof NodeEl) node.parent = this
      this.children.push(node)
      this.html = ""
    }
  }
  replaceChildren(...nodes: (NodeEl | { data: string })[]) {
    this.children = []
    this.html = ""
    this.append(...nodes)
  }
  addEventListener() {}
  focus() {}
  remove() {}
  set innerHTML(value: string) {
    this.children = []
    this.html = value
  }
  get innerHTML() { return this.html }
  querySelector(selector: string): NodeEl | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
  querySelectorAll(selector: string): NodeEl[] {
    const found: NodeEl[] = []
    const className = selector.startsWith(".") ? selector.slice(1) : ""
    const walk = (node: NodeEl) => {
      const classes = (node.attrs.class ?? "").split(/\s+/)
      if (className && classes.includes(className)) found.push(node)
      if (selector.startsWith("[") && node.attrs[selector.slice(1, -1)] !== undefined) found.push(node)
      if (selector === node.tag) found.push(node)
      for (const child of node.children) if (child instanceof NodeEl) walk(child)
    }
    walk(this)
    return found
  }
  text() {
    const own = this.children.map((child) => child instanceof NodeEl ? child.text() : child.data).join("")
    return own + this.html
  }
}

const document = {
  createElement: (tag: string) => new NodeEl(tag),
  createTextNode: (data: string) => ({ data }),
}
Object.assign(globalThis, { document, sessionStorage: { getItem: () => null, setItem() {} } })

const { home } = await import("../src/web/ui/home.ts")
const { renderToday, renderWorking, workingNow } = await import("../src/web/live.ts")

test("home update paints working now and a today strip with no activity", () => {
  const page = home({
    navigate() {},
    record() {},
    send: async () => false,
    confirm: async () => false,
    edit() {},
    toast() {},
  })
  const idleWork = renderWorking(workingNow([], { now: Date.now(), showText: false, titles: {}, waiting: [] }))
  page.update({
    write: false,
    needs: [],
    work: idleWork,
    today: renderToday({ sessions: 0, limit: 0, done: 0, failures: 0, tokens: null, cost: null, cells: 0 }),
  })
  const idle = page.root.text()
  assert.match(idle, /Nothing running\./)
  assert.match(idle, /0\/0/)
  assert.doesNotMatch(idle, /No activity yet/)
  assert.doesNotMatch(idle, /tokens/)
  page.update({
    write: false,
    needs: [],
    work: renderWorking(workingNow([], {
      now: Date.now(), showText: false, titles: {},
      waiting: [{ role: "builder", reason: "waiting: no eligible records" }],
    })),
    today: renderToday({ sessions: 0, limit: 20, done: 0, failures: 0, tokens: null, cost: null, cells: 0 }),
  })
  const painted = page.root.text()
  assert.match(painted, /Nothing running\./)
  assert.match(painted, /no eligible records/)
  assert.match(painted, /0\/20/)
  assert.match(painted, /Done/)
  assert.doesNotMatch(painted, /just now Runner/)
  assert.doesNotMatch(painted, /No activity yet/)
  assert.doesNotMatch(painted, /tokens/)
  page.stop()
})

test("home puts Today first and a Needs you row has no button", (t) => {
  const css = readFileSync(new URL("../src/web/css/home.css", import.meta.url), "utf8")
  assert.match(css, /\.today-strip\s*\{[^}]*repeat\(4,\s*minmax\(0,\s*1fr\)\)/)
  assert.match(css, /\.today-k b\s*\{[^}]*nowrap/)
  assert.match(css, /\.today-bar\s*\{[^}]*height:\s*4px/)
  assert.match(css, /width\s*<\s*600px\)[\s\S]*\.today-sessions\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
  assert.match(css, /\.today-fail\.is-zero\s*\{[^}]*var\(--ink-3\)/)
  assert.match(css, /\.today-fail\.is-hot\s*\{[^}]*var\(--danger\)/)
  assert.match(css, /line-clamp:\s*2/)
  const page = home({
    navigate() {}, record() {}, send: async () => false, confirm: async () => false, edit() {}, toast() {},
  })
  t.after(() => page.stop())
  page.update({
    write: false,
    needs: [{ id: "T-9", kind: "task", domain: "engineering", title: "Hold the merge", ageSeconds: 90, summary: "A reason that stays on the row." }],
    work: renderWorking(workingNow([], { now: Date.now(), showText: false, titles: {}, waiting: [] })),
    today: renderToday({ sessions: 5, limit: 20, done: 3, failures: 0, tokens: 2_400_000, cost: 1.95, cells: 0 }),
  })
  const text = page.root.text()
  assert.ok(text.indexOf("Today") < text.indexOf("Working now"))
  const strip = text.match(/<a class="today-strip"[^>]*>(.*?)<\/a>/)?.[1]
  assert.deepEqual([...strip!.matchAll(/<span class="today-k[^"]*"><b(?: class="today-fail is-zero")?>([^<]+)<\/b><span class="quiet">([^<]+)<\/span>/g)].map(([, value, label]) => [value, label]), [
    ["5/20", "Sessions"], ["3", "Done"], ["0", "Failed"], ["2.4M · $1.95", "Spend"],
  ])
  assert.match(strip!, /Sessions<\/span><progress class="today-bar" value="25" max="100"[^>]*><\/progress><\/span>/)
  const needs = page.root.querySelector(".home-needs")!
  const row = needs.querySelector(".home-need")!
  assert.equal(row.tag, "a")
  assert.match(row.text(), /T-9/)
  assert.match(row.text(), /Hold the merge/)
  assert.match(row.text(), /A reason that stays on the row\./)
  assert.equal(row.querySelectorAll("button").length, 0)
  assert.equal(needs.querySelectorAll("button").length, 0)
})

test("Home shows a usage warning as one Needs you item", (t) => {
  const page = home({
    navigate() {}, record() {}, send: async () => false, confirm: async () => false, edit() {}, toast() {},
  })
  t.after(() => page.stop())
  const warning = "Usage today: $5.20 (warn at $5)"
  page.update({ write: false, needs: [], usageWarnings: [warning] })
  const needs = page.root.querySelector(".home-needs")!
  assert.deepEqual(needs.querySelectorAll(".home-line").map((row) => row.text()), [warning])
})

test("Today aligns all four cells from the top and Needs you uses the Chromium line clamp", () => {
  const css = readFileSync(new URL("../src/web/css/home.css", import.meta.url), "utf8")
  assert.match(css, /\.today-strip\s*\{[^}]*repeat\(4,/)
  assert.match(css, /\.today-k\s*\{[^}]*align-content:\s*start/)
  assert.match(css, /\.home-need-summary\s*\{[^}]*-webkit-line-clamp:\s*2/)
})
