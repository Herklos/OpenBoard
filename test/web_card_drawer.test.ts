import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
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
  querySelectorAll: (selector: string) => Node[]; closest: (selector: string) => Node | null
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
      querySelectorAll() { return [] }, closest() { return null },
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
    if (current.nodeType === 1 && current.nodeName === "BUTTON") {
      const label = current.textContent || (current as { getAttribute?: (name: string) => string | null }).getAttribute?.("aria-label") || ""
      found.push({ text: label, click: () => current.click() })
    }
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
export { liveEvents, needs, openId, writeMode } from "./src/web/app/data.ts"`,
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
let recordStatus = 200
let recordGate: Promise<void> = Promise.resolve()
let eventsBody: Promise<{ events: { seq: number; t: string; verb: string; session?: string }[] }> = Promise.resolve({ events: [] })

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const path = String(input)
  if (path === "/api/action" && init?.body) posts.push(JSON.parse(String(init.body)) as Record<string, unknown>)
  if (path.startsWith("/api/record/")) await recordGate
  const body = path.startsWith("/api/record/") ? record
    : path.includes("/events") ? await eventsBody
    : {}
  const status = path === "/api/action" ? 202 : path.startsWith("/api/record/") ? recordStatus : 200
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}) as typeof fetch

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 80))
}

function textNodes(node: { nodeType: number; data?: string; childNodes?: { nodeType: number; data?: string; childNodes?: never[] }[] }): string[] {
  const found: string[] = []
  const walk = (current: { nodeType: number; data?: string; childNodes?: { nodeType: number; data?: string }[] }) => {
    if (current.nodeType === 3) found.push(current.data ?? "")
    for (const child of current.childNodes ?? []) walk(child)
  }
  walk(node)
  return found
}

function attr(node: { nodeType: number; nodeName: string; attributes?: Map<string, string>; childNodes?: never[] }, name: string, value?: string): { textContent: string; click: () => void; focus: () => void }[] {
  const found: { textContent: string; click: () => void; focus: () => void }[] = []
  const walk = (current: { nodeType: number; nodeName: string; attributes?: Map<string, string>; textContent?: string; childNodes?: never[]; click?: () => void; focus?: () => void }) => {
    if (current.nodeType === 1 && current.attributes?.get(name) === (value ?? current.attributes?.get(name)) && current.attributes?.has(name)) {
      if (value === undefined || current.attributes.get(name) === value) found.push(current as { textContent: string; click: () => void; focus: () => void })
    }
    for (const child of current.childNodes ?? []) walk(child as typeof current)
  }
  walk(node as unknown as { nodeType: number; nodeName: string; childNodes: never[] })
  return found
}

test("a sparse record does not print n/a, undefined or NaN", async () => {
  record = { id: "T-1", kind: "task", title: "Only title", state: "ready" }
  eventsBody = Promise.resolve({ events: [] })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  const text = textNodes(root).join(" ").replace(/\s+/g, " ")
  assert.equal(text.includes("n/a"), false)
  assert.equal(text.includes("undefined"), false)
  assert.equal(text.includes("NaN"), false)
  assert.match(text, /Only title/)
  assert.match(text, /Ready/)
  assert.match(text, /Step \d+ of \d+/)
  drawer.render(null, root)
})

test("a guard block is an alert with the cite action", async () => {
  record = {
    id: "T-1",
    kind: "task",
    title: "Add shout",
    status: "open",
    phase: "queued",
    column: "queued",
    step: "1/4",
    waitingReason: { kind: "guard", code: "spec_rows_not_approved", text: "T-1 can't start: needs an approved spec (cite S-1, or file it as a spec)" },
  }
  eventsBody = Promise.resolve({ events: [] })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  const alert = attr(root, "role", "alert")
  assert.equal(alert.length, 1)
  assert.match(alert[0]!.textContent, /Blocked:/)
  assert.match(alert[0]!.textContent, /approved spec/)
  const cite = buttons(root).find((button) => button.text.includes("Cite S-1"))
  assert.ok(cite, "unblock")
  cite.click()
  await flush()
  assert.equal(posts.length, 0)
  drawer.render(null, root)
})

test("reject with an empty note sends nothing and focuses the note", async () => {
  record = {
    id: "S-2",
    kind: "spec_row",
    title: "Add whisper",
    status: "open",
    phase: "awaiting_approval",
    column: "needs_you",
    step: "3/4",
    gate: true,
    seen: { phase: "awaiting_approval", step: "review", pendingHash: "h" },
  }
  eventsBody = Promise.resolve({ events: [] })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "S-2", onClose: () => {} }), root)
  await flush()
  const names = buttons(root).map((button) => button.text)
  assert.ok(names.some((text) => text.includes("Approve")))
  assert.ok(names.some((text) => text.includes("Reject")))
  assert.equal(names.some((text) => text.includes("Comment")), false)
  const before = posts.length
  buttons(root).find((button) => button.text.includes("Reject"))!.click()
  await flush()
  buttons(root).find((button) => button.text.includes("Reject"))!.click()
  await flush()
  assert.equal(posts.length, before)
  const active = (globalThis as { document: { activeElement: { nodeName?: string; getAttribute?: (name: string) => string | null } | null } }).document.activeElement
  assert.equal(active?.nodeName, "TEXTAREA")
  drawer.render(null, root)
})

test("footer follows the state and copy uses the show command", async () => {
  record = { id: "T-4", kind: "task", title: "Parse tags", status: "open", phase: "leased", column: "in_progress", step: "2/4", lease: { role: "builder", model: "xai/grok-4.7", expiresAt: new Date(Date.now() + 180_000).toISOString() } }
  eventsBody = Promise.resolve({ events: [{ seq: 1, t: new Date(Date.now() - 14_000).toISOString(), verb: "Ran" }] })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const copied: string[] = []
  ;(globalThis as { navigator: { clipboard: { writeText: (value: string) => Promise<void> } } }).navigator.clipboard.writeText = async (value: string) => { copied.push(value) }
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-4", onClose: () => {} }), root)
  await flush()
  const text = root.textContent
  assert.match(text, /Working:/)
  assert.match(text, /builder/)
  assert.match(text, /grok-4\.7 \(xai\)/)
  assert.equal(buttons(root).some((button) => button.text.includes("Approve")), false)
  const copy = buttons(root).find((button) => button.text.includes("Copy CLI"))
  assert.ok(copy, "copy")
  copy.click()
  await flush()
  assert.equal(copied.at(-1), "openboard show T-4")
  drawer.render(null, root)
})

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
    lease: { role: "session", session: "s", expiresAt: "2099-01-01T00:00:00.000Z" },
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
  assert.equal(text.split("Claimed").length - 1, 1)
  drawer.render(null, root)
})

function classed(node: { nodeType: number; childNodes?: never[] }, name: string): { className: string; childNodes: { style?: Record<string, string>; attributes?: Map<string, string> }[] }[] {
  const found: { className: string; childNodes: { style?: Record<string, string>; attributes?: Map<string, string> }[] }[] = []
  const walk = (current: { nodeType: number; attributes?: Map<string, string>; childNodes?: { style?: Record<string, string>; attributes?: Map<string, string> }[] }) => {
    const className = current.attributes?.get("class") ?? ""
    if (current.nodeType === 1 && className.split(/\s+/).includes(name)) found.push({ className, childNodes: current.childNodes ?? [] })
    for (const child of current.childNodes ?? []) walk(child as typeof current)
  }
  walk(node as unknown as { nodeType: number; childNodes: never[] })
  return found
}

test("the running lease bar shows time left over the lease and warns under 25%", async () => {
  const now = Date.now()
  record = {
    id: "T-4",
    kind: "task",
    title: "Parse tags",
    status: "running",
    phase: "leased",
    column: "in_progress",
    step: "2/4",
    lease: { role: "builder", startedAt: new Date(now - 540_000).toISOString(), expiresAt: new Date(now + 60_000).toISOString() },
  }
  eventsBody = Promise.resolve({ events: [] })
  recordStatus = 200
  drawer.needs.value = { items: [] }
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-4", onClose: () => {} }), root)
  await flush()
  const bar = classed(root, "lease")[0]
  assert.ok(bar, "lease bar")
  assert.match(bar.className, /\bwarn\b/)
  const width = bar.childNodes[0]?.style?.cssText ?? bar.childNodes[0]?.style?.width ?? ""
  assert.match(String(width), /10%/)
  drawer.render(null, root)
})

test("a blocked reason does not repeat the word blocked", async () => {
  record = {
    id: "T-1",
    kind: "task",
    title: "Remote font",
    column: "held",
    phase: "held",
    waitingReason: { code: "held", text: "blocked: no remote font" },
  }
  eventsBody = Promise.resolve({ events: [] })
  recordStatus = 200
  drawer.needs.value = { items: [] }
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  const alert = attr(root, "role", "alert")[0]?.textContent ?? ""
  assert.match(alert, /Blocked: no remote font/)
  assert.doesNotMatch(alert, /Blocked:\s*blocked:/i)
  drawer.render(null, root)
})

test("loading, error and missing keep a neutral header", async () => {
  record = { id: "T-1", title: "Slow", status: "ready", phase: "queued" }
  eventsBody = Promise.resolve({ events: [] })
  recordStatus = 200
  let openGate: () => void = () => {}
  recordGate = new Promise((resolve) => { openGate = resolve })
  drawer.needs.value = { items: [] }
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  assert.equal(classed(root, "stepper").length, 0)
  assert.equal(classed(root, "pill").length, 0)
  assert.equal(classed(root, "idchip")[0]?.childNodes.length, 1)
  assert.equal(attr(root, "aria-label", "Close (Esc)").length, 1)
  assert.equal(attr(root, "id", "card-title").length, 0)
  openGate()
  recordGate = Promise.resolve()
  await flush()
  assert.equal(attr(root, "id", "card-title").length, 1)
  assert.ok(classed(root, "pill").length > 0)
  drawer.render(null, root)

  recordStatus = 500
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  assert.equal(classed(root, "stepper").length, 0)
  assert.equal(classed(root, "pill").length, 0)
  assert.match(root.textContent, /Could not load T-1/)
  recordStatus = 404
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-9", onClose: () => {} }), root)
  await flush()
  assert.equal(classed(root, "stepper").length, 0)
  assert.equal(classed(root, "pill").length, 0)
  assert.match(root.textContent, /T-9/)
  recordStatus = 200
  drawer.render(null, root)
})

test("the drawer shows a skeleton only after 300 ms, then an error with Retry, or that the record is gone", async () => {
  record = { id: "T-1", title: "Slow" }
  eventsBody = Promise.resolve({ events: [] })
  recordStatus = 200
  let openGate: () => void = () => {}
  recordGate = new Promise((resolve) => { openGate = resolve })
  drawer.needs.value = { items: [] }
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(classed(root, "skeleton").length, 0)
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(classed(root, "skeleton").length, 1)
  openGate()
  recordGate = Promise.resolve()
  await flush()
  assert.equal(classed(root, "skeleton").length, 0)
  drawer.render(null, root)

  recordStatus = 500
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  assert.match(root.textContent, /Could not load T-1/)
  recordStatus = 200
  record = { id: "T-1", title: "Back" }
  buttons(root).find((button) => button.text === "Retry")!.click()
  await flush()
  assert.match(root.textContent, /Back/)
  drawer.render(null, root)

  recordStatus = 404
  let closed = false
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => { closed = true } }), root)
  await flush()
  assert.match(root.textContent, /T-1 no longer exists/)
  buttons(root).find((button) => button.text === "Close")!.click()
  assert.equal(closed, true)
  recordStatus = 200
  drawer.render(null, root)
})

function nodesNamed(node: { nodeType: number; nodeName: string; childNodes?: never[] }, name: string): { nodeName: string; textContent: string; attributes: Map<string, string>; listeners: Map<string, ((event: { key?: string; detail?: number; preventDefault: () => void; target: unknown; currentTarget: unknown }) => void)[]>; focus: () => void; childNodes: never[] }[] {
  const found: { nodeName: string; textContent: string; attributes: Map<string, string>; listeners: Map<string, ((event: { key?: string; detail?: number; preventDefault: () => void; target: unknown; currentTarget: unknown }) => void)[]>; focus: () => void; childNodes: never[] }[] = []
  const walk = (current: { nodeType: number; nodeName: string; textContent?: string; attributes?: Map<string, string>; listeners?: Map<string, ((event: { key?: string; detail?: number; preventDefault: () => void; target: unknown; currentTarget: unknown }) => void)[]>; focus?: () => void; childNodes?: never[] }) => {
    if (current.nodeType === 1 && current.nodeName === name) found.push(current as typeof found[number])
    for (const child of current.childNodes ?? []) walk(child as typeof current)
  }
  walk(node)
  return found
}

function press(node: { listeners: Map<string, ((event: { type?: string; key?: string; detail?: number; preventDefault: () => void; target: unknown; currentTarget: unknown }) => void)[]>; focus: () => void }, key: string) {
  node.focus()
  for (const name of ["keydown", "KeyDown"]) {
    const event = { type: name, key, detail: 0, target: node, currentTarget: node, preventDefault() {} }
    for (const fn of node.listeners.get(name) ?? []) fn.call(node, event)
  }
}

test("a timeline child row shows an icon, an offset and a truncated title", async () => {
  const command = `npm test ${"x".repeat(180)}`
  record = {
    id: "T-4",
    kind: "task",
    title: "Parse tags",
    status: "open",
    phase: "leased",
    column: "in_progress",
    lease: { role: "builder", session: "s3", expiresAt: "2099-01-01T00:00:00.000Z" },
  }
  eventsBody = Promise.resolve({
    events: [
      { seq: 1, t: "2026-01-01T14:00:00.000Z", verb: "Claimed", kind: "status", session: "s3", role: "builder" },
      { seq: 2, t: "2026-01-01T14:00:41.000Z", verb: "Ran", kind: "tool", session: "s3", role: "builder", target: command, durationMs: 14_000 },
    ],
  })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-4", onClose: () => {} }), root)
  await flush()
  const rows = nodesNamed(root, "LI").filter((node) => (node.attributes.get("class") ?? "").includes("timeline-child"))
  const tool = rows.find((node) => node.textContent.includes("Ran npm test"))
  assert.ok(tool, "tool child")
  assert.equal(nodesNamed(tool, "SVG").length, 1)
  assert.match(nodesNamed(tool, "SVG")[0]!.attributes.get("class") ?? "", /lucide-terminal/)
  const time = nodesNamed(tool, "TIME")[0]
  assert.equal(time?.textContent, "+0:41")
  const label = nodesNamed(tool, "SPAN").find((node) => (node.attributes.get("class") ?? "").includes("label"))
  assert.equal(label?.attributes.get("title"), `Ran ${command} · 14 s`)
  assert.match(label?.textContent ?? "", /Ran npm test/)
  const css = readFileSync(new URL("../src/web/app/styles/work.css", import.meta.url), "utf8")
  assert.match(css, /\.timeline-child \.label \{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.timeline-child time \{[^}]*color:\s*var\(--ink-3\)[^}]*font-size:\s*12px[^}]*tabular-nums/)
  drawer.render(null, root)
})

test("timeline has one chevron per group and Enter or Space toggles it", async () => {
  record = {
    id: "T-4",
    kind: "task",
    title: "Parse tags",
    status: "open",
    phase: "leased",
    column: "in_progress",
    step: "2/4",
    lease: { role: "builder", session: "s3", expiresAt: "2099-01-01T00:00:00.000Z" },
  }
  eventsBody = Promise.resolve({
    events: [
      { seq: 1, t: "2026-01-01T13:10:00.000Z", verb: "Stopped", kind: "runner", session: "s2", role: "builder", reason: "step limit" },
      { seq: 2, t: "2026-01-01T14:02:00.000Z", verb: "Ran", kind: "tool", session: "s3", role: "builder", target: "npm test", durationMs: 14_200 },
      { seq: 3, t: "2026-01-01T11:52:00.000Z", verb: "filed", kind: "history", role: "owner" },
    ],
  })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-4", onClose: () => {} }), root)
  await flush()
  assert.equal(nodesNamed(root, "OL").length, 0)
  assert.equal(nodesNamed(root, "DETAILS").length, 0)
  assert.equal(root.textContent.includes("▸"), false)
  assert.equal(root.textContent.includes("History"), false)
  const toggles = nodesNamed(root, "BUTTON").filter((node) => node.attributes.has("aria-expanded"))
  assert.equal(toggles.length, 2)
  assert.ok(toggles.every((node) => {
    const marked = nodesNamed(node, "SPAN").filter((svg) => (svg.attributes.get("class") ?? "").includes("chev"))
    return marked.length === 1 && nodesNamed(marked[0]!, "SVG").length === 1
  }))
  const current = toggles.find((node) => node.textContent.includes("session 2"))!
  assert.equal(current.attributes.get("aria-expanded"), "true")
  const failed = toggles.find((node) => node.textContent.includes("session 1"))!
  assert.equal(failed.attributes.get("aria-expanded"), "true")
  press(current, "Enter")
  await flush()
  const closed = nodesNamed(root, "BUTTON").find((node) => node.attributes.has("aria-expanded") && node.textContent.includes("session 2"))!
  assert.equal(closed.attributes.get("aria-expanded"), "false")
  assert.equal((globalThis as { document: { activeElement: unknown } }).document.activeElement, closed)
  press(closed, " ")
  await flush()
  const opened = nodesNamed(root, "BUTTON").find((node) => node.attributes.has("aria-expanded") && node.textContent.includes("session 2"))!
  assert.equal(opened.attributes.get("aria-expanded"), "true")
  assert.equal((globalThis as { document: { activeElement: unknown } }).document.activeElement, opened)
  drawer.render(null, root)
})

test("empty drawer sections stay hidden and a linked card opens in the same drawer", async () => {
  record = { id: "T-1", kind: "task", title: "Only title", status: "ready", phase: "queued", column: "queued" }
  eventsBody = Promise.resolve({ events: [] })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  drawer.openId.value = "T-1"
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  for (const label of ["Summary", "Acceptance", "Usage", "Timeline"]) assert.equal(root.textContent.includes(label), false, label)
  assert.match(root.textContent, /Linked/)
  assert.match(root.textContent, /No links to or from this card\./)
  record = {
    id: "T-4", kind: "task", title: "Parse tags", goal: "Export **shout** from index.js",
    acceptance: [{ text: "Tags parse", state: "pass" }, { text: "URL keeps the tag", state: "todo" }],
    relations: { spec: [{ id: "S-1", title: "Add shout", status: "done", column: "done" }], parent: [{ id: "E-4", title: "Board filtering", status: "open", column: "queued" }], blocked_by: [{ id: "T-5", title: "Wait", status: "open", column: "queued" }] },
    usage: { tokens: 412_000, cost_usd: 0.09 },
    evidence: { files: [{ path: "src/views.ts", change: "mod" }] },
    history: [{ ts: "2026-01-01T11:52:00.000Z", event: "filed", by: { role: "owner" } }],
  }
  eventsBody = Promise.resolve({ events: [] })
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-4", onClose: () => {} }), root)
  await flush()
  assert.match(root.textContent, /Summary/)
  assert.equal(nodesNamed(root, "STRONG").some((node) => node.textContent === "shout"), true)
  assert.match(root.textContent, /1 of 2 met/)
  assert.match(root.textContent, /412k tokens · \$0\.09 · 1 file/)
  assert.match(root.textContent, /Spec/)
  assert.match(root.textContent, /Add shout/)
  assert.match(root.textContent, /Done/)
  assert.equal(root.textContent.includes("Open spec"), false)
  assert.match(root.textContent, /Part of/)
  assert.match(root.textContent, /Blocked by/)
  assert.match(root.textContent, /Filed by You/)
  const cite = buttons(root).find((button) => button.text.includes("S-1"))
  assert.ok(cite, "cite")
  cite.click()
  assert.equal(drawer.openId.value, "S-1")
  const files = nodesNamed(root, "BUTTON").find((node) => node.textContent.includes("1 file"))
  assert.ok(files, "files")
  assert.match(files.attributes.get("class") ?? "", /usage-files/)
  assert.equal(nodesNamed(files, "SVG").length, 1)
  assert.equal(files.attributes.get("aria-expanded"), "false")
  files.click()
  await flush()
  const openedFiles = nodesNamed(root, "BUTTON").find((node) => node.textContent.includes("1 file"))!
  assert.equal(openedFiles.attributes.get("aria-expanded"), "true")
  assert.match(root.textContent, /src\/views\.ts/)
  drawer.render(null, root)
})

test("a history filing is labeled once and later advances stay step moves", async () => {
  const at = (hour: number) => `2026-01-01T${String(hour).padStart(2, "0")}:00:00.000Z`
  record = {
    id: "S-2",
    kind: "spec_row",
    title: "Whisper",
    status: "open",
    phase: "queued",
    column: "queued",
    history: [
      { seq: 1, ts: at(0), event: "record_filed", by: { role: "planner" } },
      { seq: 2, ts: at(1), event: "advanced", by: { role: "planner" } },
      { seq: 3, ts: at(2), event: "advanced", by: { role: "planner" } },
      { seq: 4, ts: at(3), event: "advanced", by: { role: "planner" } },
    ],
  }
  eventsBody = Promise.resolve({ events: [] })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "S-2", onClose: () => {} }), root)
  await flush()
  assert.equal(root.textContent.match(/Filed by/g)?.length ?? 0, 1)
  assert.match(root.textContent, /Filed by planner/)
  assert.equal(root.textContent.match(/Moved to the next step/g)?.length ?? 0, 3)
  drawer.render(null, root)
})

test("more than 20 timeline groups offer Show older", async () => {
  record = { id: "T-9", kind: "task", title: "Long", status: "ready" }
  eventsBody = Promise.resolve({
    events: Array.from({ length: 21 }, (_, index) => ({
      seq: index + 1,
      t: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      verb: "Ran",
      kind: "tool",
      session: `s${index}`,
      role: "builder",
      target: `step-${index}`,
    })),
    truncated: true,
  })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-9", onClose: () => {} }), root)
  await flush()
  const toggles = () => nodesNamed(root, "BUTTON").filter((node) => node.attributes.has("aria-expanded") && node.textContent.includes("session"))
  assert.equal(toggles().length, 20)
  const older = buttons(root).find((button) => button.text.includes("Show older"))
  assert.ok(older, "show older")
  older.click()
  await flush()
  assert.equal(toggles().length, 21)
  drawer.render(null, root)
})


test("unmeasured acceptance, a done title and a real unblock button", async () => {
  record = {
    id: "T-3",
    kind: "task",
    title: "Evidence table",
    status: "done",
    phase: "done",
    column: "done",
    step: "done",
    acceptance: [
      { text: "Checks listed", state: "todo" },
      { text: "Tests summarised", state: "pending" },
    ],
    evidence: { tests: { passed: 4, total: 4 } },
    last: { commit: "e0f1344abc" },
    branch: { name: "board/T-3", base: "main", merged: true, head: "a1b2c3d" },
  }
  eventsBody = Promise.resolve({ events: [] })
  drawer.needs.value = { items: [] }
  drawer.writeMode.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-3", onClose: () => {} }), root)
  await flush()
  assert.equal(root.textContent.includes("0 of 2 met"), false)
  assert.equal(root.textContent.includes("of 2 met"), false)
  const done = nodesNamed(root, "P").find((node) => (node.attributes.get("class") ?? "").includes("callout-ok"))
  assert.ok(done, "done callout")
  assert.equal(nodesNamed(done, "STRONG")[0]?.textContent, "Merged into main")
  assert.match(done.textContent, /4\/4 tests passed/)
  assert.match(done.textContent, /e0f1344/)
  record = {
    id: "T-1",
    kind: "task",
    title: "Add shout",
    status: "open",
    phase: "queued",
    column: "queued",
    waitingReason: { kind: "guard", text: "T-1 can't start: needs an approved spec (cite S-1, or file it as a spec)" },
    options: [
      { id: "approve", label: "Approve S-3 as drafted", recommended: true },
      { id: "reject", label: "Reject the row", needs_note: true },
      { id: "revise", label: "Send back to planner with a note", needs_note: true },
    ],
  }
  drawer.render(drawer.h(drawer.CardDrawer, { id: "T-1", onClose: () => {} }), root)
  await flush()
  const alert = nodesNamed(root, "P").find((node) => node.attributes.get("role") === "alert")
  assert.match(alert?.textContent ?? "", /Cite S-1, or file it as a spec/)
  const file = nodesNamed(root, "BUTTON").find((node) => node.textContent.includes("File as spec"))
  assert.ok(file, "file as spec")
  assert.match(file.attributes.get("class") ?? "", /btn-accent/)
  const cite = nodesNamed(root, "BUTTON").find((node) => node.textContent.includes("Cite S-1"))
  assert.match(cite?.attributes.get("class") ?? "", /btn-ghost/)
  const foot = nodesNamed(root, "DIV").find((node) => (node.attributes.get("class") ?? "").includes("drawer-foot"))
  assert.ok(foot, "footer")
  const labels = nodesNamed(foot, "BUTTON").map((node) => node.textContent)
  assert.deepEqual(labels.filter(Boolean), ["Approve", "Reject…", "Send back", "Copy CLI"])
  const approve = nodesNamed(foot, "BUTTON").find((node) => node.textContent === "Approve")
  assert.equal(approve?.attributes.get("title"), "Approve S-3 as drafted")
  const copy = nodesNamed(foot, "BUTTON").find((node) => node.attributes.get("aria-label") === "Copy CLI")
  assert.ok(copy, "copy")
  assert.match(copy.textContent, /Copy CLI/)
  assert.equal((copy.attributes.get("class") ?? "").includes("btn-icon"), false)
  assert.match(copy.attributes.get("class") ?? "", /\bquiet\b/)
  drawer.render(null, root)
})

test("state callouts lead with an icon and acceptance count sits on the label", async () => {
  const mount = async (row: Record<string, unknown>) => {
    record = row
    eventsBody = Promise.resolve({ events: [] })
    drawer.needs.value = { items: [] }
    drawer.writeMode.value = true
    const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[] } } }).document.createElement("div")
    ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
    drawer.render(drawer.h(drawer.CardDrawer, { id: String(row.id), onClose: () => {} }), root)
    await flush()
    return root
  }
  const blocked = await mount({
    id: "T-1", kind: "task", title: "Add shout", status: "open", phase: "queued", column: "queued",
    waitingReason: { kind: "guard", text: "needs an approved spec" },
  })
  const alert = nodesNamed(blocked, "P").find((node) => node.attributes.get("role") === "alert")!
  assert.match(alert.attributes.get("class") ?? "", /callout-danger/)
  assert.equal(nodesNamed(alert, "SVG").length, 1)
  const running = await mount({
    id: "T-4", kind: "task", title: "Parse", status: "open", phase: "leased", column: "in_progress", step: "2/4",
    lease: { role: "builder", expiresAt: "2099-01-01T00:00:00.000Z" },
  })
  const work = nodesNamed(running, "P").find((node) => (node.attributes.get("class") ?? "").includes("callout-accent"))!
  assert.equal(nodesNamed(work, "SVG").length >= 1, true)
  const review = await mount({
    id: "S-2", kind: "spec_row", title: "Whisper", status: "open", phase: "awaiting_approval", column: "needs_you", step: "3/4",
  })
  const warn = nodesNamed(review, "P").find((node) => (node.attributes.get("class") ?? "").includes("callout-warn"))!
  assert.equal(nodesNamed(warn, "SVG").length, 1)
  const doneRoot = await mount({
    id: "T-3", kind: "task", title: "Evidence", status: "done", phase: "done", column: "done", step: "done",
    acceptance: [{ text: "Checks listed", state: "pass" }, { text: "Tests summarised", state: "todo" }, { text: "Empty", state: "fail" }],
  })
  const done = nodesNamed(doneRoot, "P").find((node) => (node.attributes.get("class") ?? "").includes("callout-ok"))!
  assert.equal(nodesNamed(done, "SVG").length, 1)
  const head = nodesNamed(doneRoot, "DIV").find((node) => (node.attributes.get("class") ?? "").includes("section-head") && node.textContent.includes("Acceptance"))
  assert.ok(head, "acceptance head")
  assert.match(head.textContent, /Acceptance/)
  assert.match(head.textContent, /1 of 3 met/)
  const css = (await import("node:fs")).readFileSync(new URL("../src/web/app/styles/work.css", import.meta.url), "utf8")
  assert.match(css, /\.callout-danger \{[^}]*border:[^;]*1px[^;]*var\(--danger\)/)
  assert.match(css, /\.callout-accent \{[^}]*border:[^;]*1px[^;]*var\(--accent\)/)
  assert.match(css, /\.callout-warn \{[^}]*border:[^;]*1px[^;]*var\(--warn\)/)
  assert.match(css, /\.callout-ok \{[^}]*border:[^;]*1px[^;]*var\(--ok\)/)
  assert.match(css, /\.usage-files \{[^}]*background:\s*transparent/)
  assert.match(css, /\.usage-files \{[^}]*color:\s*var\(--accent\)/)
  drawer.render(null, doneRoot)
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
