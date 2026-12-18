import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"

type Ev = { target: Node; currentTarget: Node; key?: string; preventDefault: () => void; stopPropagation: () => void }
type Node = {
  nodeType: number
  nodeName: string
  data?: string
  parentNode: Node | null
  childNodes: Node[]
  attributes: Map<string, string>
  listeners: Map<string, ((event: Ev) => void)[]>
  ownerDocument: DocumentNode
  textContent: string
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  hasAttribute: (name: string) => boolean
  appendChild: (child: Node) => Node
  insertBefore: (child: Node, ref: Node | null) => Node
  removeChild: (child: Node) => Node
  addEventListener: (name: string, fn: (event: Ev) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  focus: () => void
  click: () => void
  contains: (node: Node) => boolean
  dispatch: (type: string) => void
}
type DocumentNode = Node & {
  activeElement: Node | null
  body: Node
  documentElement: Node
  createElement: (name: string) => Node
  createElementNS: (ns: string, name: string) => Node
  createTextNode: (data: string) => Node
}

function installDom(): void {
  function link(parent: Node): void {
    let prev: Node | null = null
    for (const child of parent.childNodes) {
      child.parentNode = parent
      ;(child as Node & { previousSibling: Node | null; nextSibling: Node | null }).previousSibling = prev
      ;(child as Node & { nextSibling: Node | null }).nextSibling = null
      if (prev) (prev as Node & { nextSibling: Node | null }).nextSibling = child
      prev = child
    }
    ;(parent as Node & { firstChild: Node | null; lastChild: Node | null }).firstChild = parent.childNodes[0] ?? null
    ;(parent as Node & { lastChild: Node | null }).lastChild = prev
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
      childNodes: [] as Node[],
      attributes: new Map<string, string>(),
      listeners: new Map<string, ((event: Ev) => void)[]>(),
      onclick: null,
      onchange: null,
      oninput: null,
      onkeydown: null,
      onmousedown: null,
      ownerDocument: doc,
      get textContent() { return textOf(node) },
      set textContent(value: string) {
        node.childNodes = []
        if (value) node.appendChild(doc.createTextNode(value))
      },
      setAttribute(attr: string, value: string) { node.attributes.set(attr, String(value)) },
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
      addEventListener(event: string, fn: (event: Ev) => void) {
        const list = node.listeners.get(event) ?? []
        list.push(fn)
        node.listeners.set(event, list)
      },
      removeEventListener(event: string, fn: unknown) {
        node.listeners.set(event, (node.listeners.get(event) ?? []).filter((item) => item !== fn))
      },
      focus() { doc.activeElement = node },
      click() { node.dispatch("click") },
      dispatch(type: string) {
        const event = { type, target: node, currentTarget: node, preventDefault() {}, stopPropagation() {} }
        for (const fn of node.listeners.get(type) ?? []) fn.call(node, event)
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
  const g = globalThis as unknown as { document: DocumentNode; HTMLElement: typeof Object; Element: typeof Object; Node: typeof Object; window: DocumentNode & { matchMedia: (q: string) => { matches: boolean; addEventListener: () => void; removeEventListener: () => void } } }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Element = class Element {}
  g.Node = class Node {}
  g.window = Object.assign(doc, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) })
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node)
  for (const child of node.childNodes) walk(child, visit)
}

function byAttr(root: Node, name: string, value?: string): Node[] {
  const found: Node[] = []
  walk(root, (node) => {
    if (node.nodeType !== 1) return
    const prop = (node as Node & { value?: string })[name as "value"]
    const attr = node.hasAttribute(name) ? node.getAttribute(name) : prop == null ? null : String(prop)
    if (attr == null && prop == null && !node.hasAttribute(name)) return
    if (value === undefined || attr === value || String(prop) === value) found.push(node)
  })
  return found
}

function insideControl(node: Node): boolean {
  let current = node.parentNode
  while (current) {
    if (current.nodeName === "BUTTON" || current.nodeName === "A" || current.getAttribute("role") === "link") return true
    current = current.parentNode
  }
  return false
}

installDom()

const outfile = join(mkdtempSync(join(tmpdir(), "ob-fallback-a11y-")), "ui.mjs")
await build({
  stdin: {
    contents: `export { render, h } from "preact"
export { SwitchPopover } from "./src/web/app/fallback/switch-popover.tsx"
export { AgentsScreen } from "./src/web/app/agents.tsx"
export { liveAgents } from "./src/web/app/data.ts"`,
    resolveDir: new URL("../..", import.meta.url).pathname,
    sourcefile: "fallback-a11y.tsx",
    loader: "tsx",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile,
  jsx: "automatic",
  jsxImportSource: "preact",
  define: { "process.env.NODE_ENV": "\"test\"" },
})

const ui = await import(outfile)
const calls: { method: string; path: string }[] = []

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const path = String(input)
  const method = init?.method ?? "GET"
  calls.push({ method, path })
  if (path === "/api/action") return new Response(JSON.stringify({ error: "refused", message: "refused" }), { status: 409, headers: { "content-type": "application/json" } })
  if (path === "/api/settings" && method === "GET") {
    return new Response(JSON.stringify({
      version: "1",
      path: ".board/config.yaml",
      versions: {},
      values: { providers: ["openai/gpt-5-codex", "google/gemini-2.5-pro"] },
      models: { builder: { model: "anthropic/claude-sonnet-4-5" }, reviewer: { model: "google/gemini-2.5-pro" } },
    }), { status: 200, headers: { "content-type": "application/json" } })
  }
  if (path === "/api/models") return new Response(JSON.stringify({ models: ["openai/gpt-5-codex", "google/gemini-2.5-pro"], roles: {} }), { status: 200, headers: { "content-type": "application/json" } })
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
}) as typeof fetch

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 40))
}

test("Make default does not write settings when resume returns not ok", async () => {
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  calls.length = 0
  ui.render(ui.h(ui.SwitchPopover, { request: { role: "builder", until: "2026-12-09T18:00:00.000Z", cause: "quota", model: "anthropic/claude-sonnet-4-5" }, onClose: () => {}, onDone: () => {} }), root)
  await flush()
  const save = byAttr(root, "value", "save")[0]
  assert.ok(save)
  save.dispatch("input")
  save.dispatch("change")
  const submit = byAttr(root, "data-switch-submit")[0]
  assert.ok(submit)
  const before = calls.filter((call) => call.method === "PUT").length
  submit.click()
  await flush()
  await flush()
  assert.equal(calls.some((call) => call.path === "/api/action" && call.method === "POST"), true)
  assert.equal(calls.filter((call) => call.method === "PUT").length, before)
  assert.match(root.textContent, /Couldn't resume builder/)
  ui.render(null, root)
})

test("agents fallback link is a sibling of the row control", async () => {
  ui.liveAgents.value = [
    { role: "builder", state: "running", why: "Building", model: "anthropic/claude-sonnet-4-5", provider: "anthropic", card: { id: "T-1", title: "Ledger" } },
    { role: "reviewer", state: "stopped", why: "Idle", model: "google/gemini-2.5-pro", provider: "google" },
  ]
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  ui.render(ui.h(ui.AgentsScreen), root)
  await flush()
  await flush()
  const links = byAttr(root, "data-fallback-link")
  assert.equal(links.length >= 2, true)
  for (const link of links) {
    assert.equal(insideControl(link), false)
    assert.match(link.getAttribute("href") ?? "", /#\/settings\?focus=fallbacks&role=/)
  }
  assert.match(links.map((link) => link.getAttribute("href")).join(" "), /role=builder/)
  assert.match(links.map((link) => link.getAttribute("href")).join(" "), /role=reviewer/)
  ui.render(null, root)
})
