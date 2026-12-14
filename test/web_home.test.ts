import assert from "node:assert/strict"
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
  assert.match(painted, /cards done/)
  assert.doesNotMatch(painted, /just now Runner/)
  assert.doesNotMatch(painted, /No activity yet/)
  assert.doesNotMatch(painted, /tokens/)
  page.stop()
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
