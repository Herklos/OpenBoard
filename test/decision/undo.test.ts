import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { build } from "esbuild"

type DomNode = {
  nodeType: number
  nodeName: string
  data?: string
  parentNode: DomNode | null
  childNodes: DomNode[]
  firstChild: DomNode | null
  lastChild: DomNode | null
  nextSibling: DomNode | null
  previousSibling: DomNode | null
  attributes: Map<string, string>
  listeners: Map<string, ((event: { type: string }) => void)[]>
  style: Record<string, string>
  ownerDocument: DomDoc
  isConnected: boolean
  textContent: string
  tagName: string
  namespaceURI: string | null
  appendChild: (child: DomNode) => DomNode
  insertBefore: (child: DomNode, ref: DomNode | null) => DomNode
  removeChild: (child: DomNode) => DomNode
  replaceChild: (next: DomNode, prev: DomNode) => DomNode
  setAttribute: (name: string, value: string) => void
  setAttributeNS: (ns: string | null, name: string, value: string) => void
  getAttribute: (name: string) => string | null
  getAttributeNS: (ns: string | null, name: string) => string | null
  hasAttribute: (name: string) => boolean
  removeAttribute: (name: string) => void
  removeAttributeNS: (ns: string | null, name: string) => void
  addEventListener: (name: string, fn: (event: { type: string }) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  dispatchEvent: (event: { type: string }) => boolean
  contains: (node: DomNode) => boolean
  cloneNode: (deep?: boolean) => DomNode
  focus: () => void
  blur: () => void
  click: () => void
  getBoundingClientRect: () => { x: number; y: number; top: number; left: number; bottom: number; right: number; width: number; height: number; toJSON: () => object }
}

type DomDoc = DomNode & {
  body: DomNode
  head: DomNode
  documentElement: DomNode
  activeElement: DomNode | null
  contentType: string
  defaultView: typeof globalThis
  implementation: { hasFeature: () => boolean; createHTMLDocument: () => DomDoc }
  createElement: (name: string) => DomNode
  createElementNS: (ns: string, name: string) => DomNode
  createTextNode: (data: string) => DomNode
  createComment: (data: string) => DomNode
  createDocumentFragment: () => DomNode
  getElementById: (id: string) => DomNode | null
  querySelector: () => null
  querySelectorAll: () => DomNode[]
  getElementsByTagName: () => DomNode[]
  createEvent: () => { initEvent: () => void }
}

function installDom(): void {
  function link(parent: DomNode): void {
    let prev: DomNode | null = null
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
  function textOf(node: DomNode): string {
    if (node.nodeType === 3) return node.data ?? ""
    return node.childNodes.map(textOf).join("")
  }
  function make(doc: DomDoc, name: string, type = 1): DomNode {
    const node = {
      nodeType: type,
      nodeName: type === 3 ? "#text" : name.toUpperCase(),
      parentNode: null,
      childNodes: [],
      firstChild: null,
      lastChild: null,
      nextSibling: null,
      previousSibling: null,
      attributes: new Map(),
      listeners: new Map(),
      style: {},
      ownerDocument: doc,
      isConnected: true,
      get textContent() { return textOf(node) },
      set textContent(value: string) {
        if (node.nodeType === 3) {
          node.data = value
          return
        }
        node.childNodes = []
        if (value) node.appendChild(doc.createTextNode(value))
      },
      get nodeValue() { return node.nodeType === 3 || node.nodeType === 8 ? (node.data ?? null) : null },
      set nodeValue(value: string | null) { if (node.nodeType === 3 || node.nodeType === 8) node.data = value ?? "" },
      get tagName() { return node.nodeName },
      get namespaceURI() { return null as string | null },
      setAttribute(attr: string, value: string) { node.attributes.set(attr, value) },
      setAttributeNS(_ns: string | null, attr: string, value: string) { node.setAttribute(attr, value) },
      getAttribute(attr: string) { return node.attributes.has(attr) ? node.attributes.get(attr)! : null },
      getAttributeNS(_ns: string | null, attr: string) { return node.getAttribute(attr) },
      hasAttribute(attr: string) { return node.attributes.has(attr) },
      removeAttribute(attr: string) { node.attributes.delete(attr) },
      removeAttributeNS(_ns: string | null, attr: string) { node.removeAttribute(attr) },
      appendChild(child: DomNode) {
        if (child.parentNode) child.parentNode.removeChild(child)
        node.childNodes.push(child)
        link(node)
        return child
      },
      insertBefore(child: DomNode, ref: DomNode | null) {
        if (child.parentNode) child.parentNode.removeChild(child)
        const index = ref ? node.childNodes.indexOf(ref) : -1
        if (index < 0) node.childNodes.push(child)
        else node.childNodes.splice(index, 0, child)
        link(node)
        return child
      },
      removeChild(child: DomNode) {
        node.childNodes = node.childNodes.filter((item) => item !== child)
        child.parentNode = null
        link(node)
        return child
      },
      replaceChild(next: DomNode, prev: DomNode) {
        node.insertBefore(next, prev)
        node.removeChild(prev)
        return prev
      },
      addEventListener(event: string, fn: (event: { type: string }) => void) {
        const list = node.listeners.get(event) ?? []
        list.push(fn)
        node.listeners.set(event, list)
      },
      removeEventListener(event: string, fn: unknown) {
        node.listeners.set(event, (node.listeners.get(event) ?? []).filter((item) => item !== fn))
      },
      dispatchEvent(event: { type: string }) {
        for (const fn of node.listeners.get(event.type) ?? []) fn.call(node, event)
        return true
      },
      contains(other: DomNode) {
        let current: DomNode | null = other
        while (current) {
          if (current === node) return true
          current = current.parentNode
        }
        return false
      },
      cloneNode(deep = false) {
        const copy = make(doc, name, type)
        if (deep) for (const child of [...node.childNodes]) copy.appendChild(child.cloneNode(true))
        return copy
      },
      focus() {},
      blur() {},
      click() {},
      getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0, toJSON() { return {} } } },
    } as DomNode
    return node
  }
  const doc = {} as DomDoc
  Object.assign(doc, make(doc, "#document", 9))
  doc.nodeType = 9
  doc.contentType = "text/html"
  doc.createElement = (name: string) => make(doc, name)
  doc.createElementNS = (_ns: string, name: string) => make(doc, name)
  doc.createTextNode = (data: string) => {
    const node = make(doc, "#text", 3)
    node.data = data
    return node
  }
  doc.createComment = (data: string) => {
    const node = make(doc, "#comment", 8)
    node.data = data
    return node
  }
  doc.createDocumentFragment = () => make(doc, "#document-fragment", 11)
  doc.activeElement = null
  doc.getElementById = () => null
  doc.querySelector = () => null
  doc.querySelectorAll = () => []
  doc.getElementsByTagName = () => []
  doc.createEvent = () => ({ initEvent() {} })
  doc.body = doc.createElement("body")
  doc.head = doc.createElement("head")
  doc.documentElement = doc.createElement("html")
  doc.documentElement.appendChild(doc.head)
  doc.documentElement.appendChild(doc.body)
  doc.defaultView = globalThis
  doc.implementation = { hasFeature: () => false, createHTMLDocument: () => doc }
  const g = globalThis as typeof globalThis & Record<string, unknown>
  g.document = doc
  g.window = g
  g.self = g
  g.top = g
  g.parent = g
  for (const name of ["HTMLElement", "Element", "SVGElement", "HTMLIFrameElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLButtonElement", "HTMLAnchorElement", "HTMLDivElement", "HTMLSpanElement", "DocumentFragment", "Text", "Comment", "CharacterData"]) {
    g[name] = class {}
  }
  g.Node = class Node {
    static ELEMENT_NODE = 1
    static TEXT_NODE = 3
    static COMMENT_NODE = 8
    static DOCUMENT_NODE = 9
    static DOCUMENT_FRAGMENT_NODE = 11
  }
  g.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return [] } }
  g.getComputedStyle = () => new Proxy({}, { get: () => "" })
  g.requestAnimationFrame = (fn: (t: number) => void) => setTimeout(() => fn(Date.now()), 0)
  g.cancelAnimationFrame = (id: number) => clearTimeout(id)
  g.MessageChannel = class MessageChannel {
    port1: { onmessage: ((event: { data: unknown }) => void) | null }
    port2: { postMessage: (data: unknown) => void }
    constructor() {
      this.port1 = { onmessage: null }
      this.port2 = {
        postMessage: (data: unknown) => {
          setTimeout(() => this.port1.onmessage?.({ data }), 0)
        },
      }
    }
  }
  try { Object.defineProperty(g, "navigator", { value: { userAgent: "node" }, configurable: true }) } catch { /* kept */ }
  try { Object.defineProperty(g, "location", { value: { href: "http://localhost/", pathname: "/", search: "", hash: "" }, configurable: true }) } catch { /* kept */ }
  g.IS_REACT_ACT_ENVIRONMENT = true
}

installDom()

type DecisionApi = {
  live: string
  pill: { text: string } | null
  callout: { title: string; undo?: boolean } | null
  mark: (action: "approve" | "reject") => void
  noteQueued: (requestId: string) => void
  undo: () => void
}

type InboxMock = {
  cancelCalls: string[]
  getInbox: () => Promise<{ items: unknown[]; writer: { alive: boolean } }>
  cancelQueued: (id: string) => Promise<{ cancelled: boolean }>
}

type Bundle = {
  mount: (id: string) => Promise<{
    root: { unmount: () => void }
    api: () => DecisionApi
    text: () => string
    act: (fn: () => Promise<void> | void) => Promise<void>
  }>
  inboxMock: () => InboxMock
}

const outfile = join(mkdtempSync(join(tmpdir(), "ob-undo-")), "undo.mjs")
let bundled: Bundle

before(async () => {
  await build({
    stdin: {
      contents: `import React, { useEffect } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { useDecision } from "./apps/openboard/src/board/decision/use-decision.ts"
function Probe({ id, badge }) {
  const view = useDecision(id, badge ?? "Needs review")
  useEffect(() => { globalThis.__decision = view }, [view])
  return React.createElement("div", null,
    (view.pill?.text ?? "") + "|" + (view.callout?.title ?? "") + "|" + (view.callout?.undo ? "undo" : "") + "|" + view.live)
}
export async function mount(id) {
  const host = document.body.appendChild(document.createElement("div"))
  const root = createRoot(host)
  flushSync(() => { root.render(React.createElement(Probe, { id })) })
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 20))
    flushSync(() => {})
    if (globalThis.__decision) break
  }
  return {
    root,
    api: () => globalThis.__decision,
    text: () => host.textContent ?? "",
    act: async (fn) => {
      flushSync(() => { fn() })
      await Promise.resolve()
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 40))
      flushSync(() => {})
    },
  }
}
export function inboxMock() { return globalThis.__inboxMock }
`,
      resolveDir: new URL("../..", import.meta.url).pathname,
      sourcefile: "undo-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile,
    jsx: "automatic",
    plugins: [{
      name: "decision-mocks",
      setup(api) {
        api.onResolve({ filter: /^react-native$/ }, () => ({ path: "react-native", namespace: "decision-mock" }))
        api.onResolve({ filter: /instances\/(context|recovery)$/ }, (args) => ({
          path: args.path.includes("recovery") ? "recovery" : "context",
          namespace: "decision-mock",
        }))
        api.onLoad({ filter: /.*/, namespace: "decision-mock" }, (args) => {
          if (args.path === "react-native") {
            return { contents: "export const Platform = { OS: \"web\" }", loader: "js" }
          }
          if (args.path === "recovery") {
            return { contents: "export function subscribeBoardLive(){return ()=>{}}", loader: "js" }
          }
          return {
            contents: `const g = globalThis
g.__inboxMock = {
  cancelCalls: [],
  getInbox: async () => ({ items: [], writer: { alive: false } }),
  cancelQueued: async (id) => { g.__inboxMock.cancelCalls.push(id); return { cancelled: true } },
}
export function useInstances() {
  return {
    token: "tok",
    client: {
      getInbox: (...a) => g.__inboxMock.getInbox(...a),
      cancelQueued: (...a) => g.__inboxMock.cancelQueued(...a),
    },
  }
}`,
            loader: "js",
          }
        })
      },
    }],
  })
  bundled = await import(outfile + "?t=" + Date.now()) as Bundle
})

after(() => {
  try { bundled?.inboxMock && (bundled.inboxMock().getInbox = async () => ({ items: [], writer: { alive: false } })) } catch { /* ignore */ }
})

async function flush(ms = 30): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

function resetMock(): InboxMock {
  const mock = bundled.inboxMock()
  mock.cancelCalls = []
  mock.getInbox = async () => ({ items: [], writer: { alive: false } })
  mock.cancelQueued = async (id: string) => {
    mock.cancelCalls.push(id)
    return { cancelled: true }
  }
  return mock
}

test("offline undo cancels with action response requestId", async () => {
  const mock = resetMock()
  const session = await bundled.mount("T-undo-1")
  try {
    await flush()
    await session.act(() => { session.api().mark("approve") })
    await flush()
    assert.match(session.text(), /waiting/i)
    assert.match(session.text(), /undo/i)
    assert.equal(typeof session.api().noteQueued, "function")
    await session.act(() => { session.api().noteQueued("r1") })
    await session.act(() => { session.api().undo() })
    for (let i = 0; i < 15 && session.api().callout?.undo; i++) await session.act(() => {})
    assert.deepEqual(mock.cancelCalls, ["r1"])
    assert.equal(session.api().callout?.undo, undefined)
    assert.doesNotMatch(session.text(), /\|undo\|/)
  } finally {
    await session.act(() => { session.root.unmount() })
  }
})

test("undo without a queued id keeps waiting; cancels when id arrives", async () => {
  const mock = resetMock()
  const session = await bundled.mount("T-undo-2")
  try {
    await flush()
    await session.act(() => { session.api().mark("approve") })
    await flush()
    assert.match(session.text(), /waiting/i)
    assert.match(session.text(), /\|undo\|/)
    await session.act(() => { session.api().undo() })
    await flush()
    assert.deepEqual(mock.cancelCalls, [])
    assert.match(session.text(), /waiting/i)
    assert.match(session.text(), /\|undo\|/)
    assert.equal(typeof session.api().noteQueued, "function")
    await session.act(() => { session.api().noteQueued("r1") })
    for (let i = 0; i < 15 && session.api().callout?.undo; i++) await session.act(() => {})
    assert.deepEqual(mock.cancelCalls, ["r1"])
    assert.equal(session.api().callout?.undo, undefined)
    assert.doesNotMatch(session.text(), /\|undo\|/)
  } finally {
    await session.act(() => { session.root.unmount() })
  }
})
