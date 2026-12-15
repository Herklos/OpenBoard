import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"

type Node = {
  nodeType: number
  nodeName: string
  data?: string
  parentNode: Node | null
  childNodes: Node[]
  firstChild: Node | null
  lastChild: Node | null
  nextSibling: Node | null
  previousSibling: Node | null
  attributes: Map<string, string>
  listeners: Map<string, ((event: { target: Node; currentTarget: Node; key?: string; preventDefault: () => void; stopPropagation: () => void }) => void)[]>
  ownerDocument: DocumentNode
  style: Record<string, string>
  disabled?: boolean
  value?: string
  tabIndex?: number
  textContent: string
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  removeAttribute: (name: string) => void
  hasAttribute: (name: string) => boolean
  appendChild: (child: Node) => Node
  insertBefore: (child: Node, ref: Node | null) => Node
  removeChild: (child: Node) => Node
  addEventListener: (name: string, fn: (event: { target: Node; currentTarget: Node; key?: string; preventDefault: () => void; stopPropagation: () => void }) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  querySelectorAll: (selector: string) => Node[]
  focus: () => void
  click: () => void
  contains: (node: Node) => boolean
}

type DocumentNode = Node & { activeElement: Node | null; body: Node; documentElement: Node; createElement: (name: string) => Node; createElementNS: (ns: string, name: string) => Node; createTextNode: (data: string) => Node }

function installDom(): DocumentNode {
  function link(parent: Node): void {
    let prev: Node | null = null
    for (const child of parent.childNodes) {
      child.parentNode = parent
      child.previousSibling = prev
      child.nextSibling = null
      if (prev) prev.nextSibling = child
      prev = child
    }
    parent.firstChild = parent.childNodes[0] ?? null
    parent.lastChild = prev
  }
  function textOf(node: Node): string {
    if (node.nodeType === 3) return node.data ?? ""
    return node.childNodes.map(textOf).join("")
  }
  function make(doc: DocumentNode, name: string, type = 1): Node {
    const node = {
      nodeType: type,
      nodeName: type === 3 ? "#text" : name.toUpperCase(),
      parentNode: null,
      childNodes: [],
      firstChild: null,
      lastChild: null,
      nextSibling: null,
      previousSibling: null,
      attributes: new Map<string, string>(),
      listeners: new Map(),
      onclick: null,
      onmousedown: null,
      oninput: null,
      ownerDocument: doc,
      style: {},
      get textContent() { return textOf(node) },
      set textContent(value: string) {
        node.childNodes = []
        if (value) node.appendChild(doc.createTextNode(value))
      },
      setAttribute(attr: string, value: string) { node.attributes.set(attr, value) },
      getAttribute(attr: string) { return node.attributes.get(attr) ?? null },
      removeAttribute(attr: string) { node.attributes.delete(attr) },
      hasAttribute(attr: string) { return node.attributes.has(attr) },
      appendChild(child: Node) {
        if (child.parentNode) child.parentNode.removeChild(child)
        node.childNodes.push(child)
        link(node)
        return child
      },
      insertBefore(child: Node, ref: Node | null) {
        if (child.parentNode) child.parentNode.removeChild(child)
        const index = ref ? node.childNodes.indexOf(ref) : -1
        if (index < 0) node.childNodes.push(child)
        else node.childNodes.splice(index, 0, child)
        link(node)
        return child
      },
      removeChild(child: Node) {
        node.childNodes = node.childNodes.filter((item) => item !== child)
        child.parentNode = null
        link(node)
        return child
      },
      addEventListener(event: string, fn: (event: { target: Node; currentTarget: Node; key?: string; preventDefault: () => void; stopPropagation: () => void }) => void) {
        const list = node.listeners.get(event) ?? []
        list.push(fn)
        node.listeners.set(event, list)
      },
      removeEventListener(event: string, fn: unknown) {
        node.listeners.set(event, (node.listeners.get(event) ?? []).filter((item) => item !== fn))
      },
      querySelectorAll() { return [] },
      focus() { doc.activeElement = node },
      click() {
        const event = { type: "click", target: node, currentTarget: node, preventDefault() {}, stopPropagation() {} }
        for (const fn of node.listeners.get("click") ?? []) fn.call(node, event)
      },
      contains(other: Node) {
        let current: Node | null = other
        while (current) {
          if (current === node) return true
          current = current.parentNode
        }
        return false
      },
    } as Node
    return node
  }
  const doc = {} as DocumentNode
  Object.assign(doc, make(doc, "document", 9))
  doc.activeElement = null
  doc.createElement = (name: string) => make(doc, name)
  doc.createElementNS = (_ns: string, name: string) => make(doc, name)
  doc.createTextNode = (data: string) => {
    const node = make(doc, "#text", 3)
    node.data = data
    return node
  }
  doc.body = doc.createElement("body")
  doc.documentElement = doc.createElement("html")
  doc.documentElement.appendChild(doc.body)
  const g = globalThis as unknown as { document: DocumentNode; HTMLElement: typeof Object; Node: typeof Object; window: DocumentNode & { confirm: (message: string) => boolean }; navigator: { clipboard: { writeText: (value: string) => Promise<void> } } }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Node = class Node {}
  g.window = Object.assign(doc, { confirm: (_message: string) => true })
  Object.defineProperty(g, "navigator", { configurable: true, value: { clipboard: { writeText: async () => {} } } })
  return doc
}

function buttons(node: { childNodes: { nodeType: number; nodeName: string; childNodes: never[]; textContent: string; click: () => void }[] }): { text: string; click: () => void }[] {
  const found: { text: string; click: () => void }[] = []
  const walk = (current: { nodeType: number; nodeName: string; childNodes: typeof node.childNodes; textContent: string; click: () => void }) => {
    if (current.nodeType === 1 && current.nodeName === "BUTTON") found.push({ text: current.textContent, click: () => current.click() })
    for (const child of current.childNodes ?? []) walk(child)
  }
  walk(node as unknown as { nodeType: number; nodeName: string; childNodes: typeof node.childNodes; textContent: string; click: () => void })
  return found
}

installDom()

const outfile = join(mkdtempSync(join(tmpdir(), "ob-drawer-")), "drawer.mjs")
await build({
  stdin: {
    contents: `export { render, h } from "preact"
export { CardDrawer } from "./src/web/app/card-drawer.tsx"
export { UsageStop } from "./src/web/app/states.tsx"
export { liveEvents, needs, writeMode } from "./src/web/app/data.ts"`,
    resolveDir: new URL("..", import.meta.url).pathname,
    sourcefile: "drawer-entry.tsx",
    loader: "tsx",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile,
  jsx: "automatic",
  jsxImportSource: "preact",
})

const drawer = await import(outfile)

const posts: Record<string, unknown>[] = []
let record: Record<string, unknown> = {}
let eventsBody: Promise<{ events: { seq: number; t: string; verb: string; session?: string }[] }> = Promise.resolve({ events: [] })

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const path = String(input)
  if (path === "/api/action" && init?.body) posts.push(JSON.parse(String(init.body)) as Record<string, unknown>)
  const body = path.startsWith("/api/record/") ? record
    : path.includes("/events") ? await eventsBody
    : {}
  return new Response(JSON.stringify(body), { status: path === "/api/action" ? 202 : 200, headers: { "content-type": "application/json" } })
}) as typeof fetch

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 80))
}

test("drawer actions use the needs group hash and confirm the group", async () => {
  record = {
    id: "T-1",
    title: "Grouped",
    gate: true,
    seen: { phase: "held", step: "approval", pendingHash: "own-hash" },
    options: [{ id: "local", label: "Use local storage", recommended: true }],
  }
  eventsBody = Promise.resolve({ events: [] })
  drawer.needs.value = { items: [{ id: "T-1", sameAs: ["T-2"], sameAsHash: "group-hash" }] }
  drawer.writeMode.value = true
  const messages: string[] = []
  ;(globalThis as { window: { confirm: (message: string) => boolean } }).window.confirm = (message) => { messages.push(message); return true }
  const root = (globalThis as { document: { createElement: (name: string) => { childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  const action = buttons(root).find((button) => button.text.includes("Use local storage"))
  assert.ok(action, "group action")
  action.click()
  await flush()
  assert.equal(messages[0], "Applies to T-1 and T-2")
  assert.equal(posts.at(-1)?.hash, "group-hash")
  drawer.render(null, root)
})

test("two live events before a re-render are both kept once", async () => {
  record = {
    id: "T-9",
    title: "Live",
    history: [{ ts: "2020-01-01T00:00:00.000Z", milestone: "Started" }],
  }
  let releaseEvents: (page: { events: { seq: number; t: string; verb: string; session?: string }[] }) => void = () => {}
  eventsBody = new Promise((resolve) => { releaseEvents = resolve })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = false
  drawer.liveEvents.value = []
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-9", onClose: () => {} }), root)
  await flush()
  const event = (seq: number, verb: string) => ({ card: "T-9", seq, t: "2020-01-03T00:00:00.000Z", verb, session: "s" })
  const first = event(2, "alpha-mark")
  drawer.liveEvents.value = [...drawer.liveEvents.value, first]
  drawer.liveEvents.value = [...drawer.liveEvents.value, event(3, "beta-mark")]
  releaseEvents({ events: [{ seq: 1, t: "2020-01-02T00:00:00.000Z", verb: "claimed", session: "s" }] })
  await flush()
  await flush()
  const text = root.textContent
  assert.equal(text.split("alpha-mark").length - 1, 1)
  assert.equal(text.split("beta-mark").length - 1, 1)
  assert.equal(text.split("claimed").length - 1, 1)
  drawer.render(null, root)
})

test("the usage-stop banner Resume posts runner resume for usage", async () => {
  const root = (globalThis as { document: { createElement: (name: string) => { childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.UsageStop, { stop: { key: "cost", used: 5.02, limit: 5 } }), root)
  const resume = buttons(root).find((button) => button.text.includes("Resume"))
  assert.ok(resume, "Resume")
  const before = posts.length
  resume.click()
  await flush()
  assert.deepEqual(posts[before], { action: "runner_resume", role: "usage" })
  drawer.render(null, root)
})
