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
  listeners: Map<string, ((event: { target: Node; currentTarget: Node; preventDefault: () => void }) => void)[]>
  ownerDocument: DocumentNode
  textContent: string
  onclick: ((event: { target: Node; currentTarget: Node; preventDefault: () => void }) => void) | null
  appendChild: (child: Node) => Node
  insertBefore: (child: Node, ref: Node | null) => Node
  removeChild: (child: Node) => Node
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  removeAttribute: (name: string) => void
  addEventListener: (name: string, fn: (event: { target: Node; currentTarget: Node; preventDefault: () => void }) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  click: () => void
  contains: (node: Node) => boolean
  focus: () => void
}

type DocumentNode = Node & {
  body: Node
  documentElement: Node
  createElement: (name: string) => Node
  createElementNS: (ns: string, name: string) => Node
  createTextNode: (data: string) => Node
  getElementById: (id: string) => Node | null
}

function installDom(): void {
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
      ownerDocument: doc,
      get textContent() { return textOf(node) },
      set textContent(value: string) {
        node.childNodes = []
        if (value) node.appendChild(doc.createTextNode(value))
      },
      setAttribute(attr: string, value: string) { node.attributes.set(attr, value) },
      getAttribute(attr: string) { return node.attributes.get(attr) ?? null },
      removeAttribute(attr: string) { node.attributes.delete(attr) },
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
      addEventListener(event: string, fn: (event: { target: Node; currentTarget: Node; preventDefault: () => void }) => void) {
        const list = node.listeners.get(event) ?? []
        list.push(fn)
        node.listeners.set(event, list)
      },
      removeEventListener(event: string, fn: unknown) {
        node.listeners.set(event, (node.listeners.get(event) ?? []).filter((item) => item !== fn))
      },
      click() {
        const event = { type: "click", target: node, currentTarget: node, preventDefault() {} }
        node.onclick?.call(node, event)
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
      focus() {},
    } as Node
    return node
  }
  const doc = {} as DocumentNode
  Object.assign(doc, make(doc, "document", 9))
  doc.createElement = (name: string) => make(doc, name)
  doc.createElementNS = (_ns: string, name: string) => make(doc, name)
  doc.createTextNode = (data: string) => {
    const node = make(doc, "#text", 3)
    node.data = data
    return node
  }
  doc.getElementById = () => null
  doc.body = doc.createElement("body")
  doc.documentElement = doc.createElement("html")
  doc.documentElement.appendChild(doc.body)
  const g = globalThis as unknown as { document: DocumentNode; HTMLElement: typeof Object; Node: typeof Object; window: DocumentNode }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Node = class Node {}
  g.window = doc
}

installDom()

const outfile = join(mkdtempSync(join(tmpdir(), "ob-hold-")), "hold.mjs")
await build({
  stdin: {
    contents: `import { h } from "preact"
import { useDecision } from "./src/web/app/decision/use-decision.ts"
import { writerAlive, inboxItems, inboxRefused } from "./src/web/app/data.ts"
export { render, h } from "preact"
export { writerAlive, inboxItems, inboxRefused }
export function Probe({ id, badge }) {
  const view = useDecision(id, badge ?? "Needs review")
  return h("div", null, h("button", { onClick: () => view.mark("approve") }, "go"), h("span", null, (view.pill?.text ?? "") + "|" + (view.callout?.title ?? "") + "|" + (view.callout?.body ?? "") + "|" + view.live))
}`,
    resolveDir: new URL("../..", import.meta.url).pathname,
    sourcefile: "hold-entry.tsx",
    loader: "tsx",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile,
  jsx: "automatic",
  jsxImportSource: "preact",
})

const hold = await import(outfile)

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 80))
}

function button(node: { nodeType: number; nodeName: string; childNodes: never[]; click: () => void }): { click: () => void } | undefined {
  if (node.nodeType === 1 && node.nodeName === "BUTTON") return node
  for (const child of node.childNodes ?? []) {
    const found = button(child)
    if (found) return found
  }
  return undefined
}

test("approving one card does not hold the next card", async () => {
  hold.writerAlive.value = true
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[]; click: () => void } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  hold.render(hold.h(hold.Probe, { id: "T-1" }), root)
  await flush()
  button(root as unknown as { nodeType: number; nodeName: string; childNodes: never[]; click: () => void })!.click()
  await flush()
  assert.match(root.textContent, /Approving/)
  assert.match(root.textContent, /Approval sent/)
  hold.render(hold.h(hold.Probe, { id: "T-9" }), root)
  assert.equal(root.textContent.includes("Approving"), false)
  assert.equal(root.textContent.includes("Approval sent"), false)
  await flush()
  assert.equal(root.textContent.includes("Approving"), false)
  assert.equal(root.textContent.includes("Approval sent"), false)
  hold.render(null, root)
})

test("retry after a refusal still reaches the approved callout when the badge leaves needs review", async () => {
  hold.writerAlive.value = true
  hold.inboxItems.value = []
  hold.inboxRefused.value = []
  const root = (globalThis as { document: { createElement: (name: string) => { textContent: string; childNodes: never[]; click: () => void } } }).document.createElement("div")
  ;(globalThis as { document: { body: { appendChild: (node: unknown) => void } } }).document.body.appendChild(root)
  const draw = (badge: string) => {
    hold.render(hold.h(hold.Probe, { id: "T-2", badge }), root)
  }
  draw("Needs review")
  await flush()
  button(root as unknown as { nodeType: number; nodeName: string; childNodes: never[]; click: () => void })!.click()
  await flush()
  assert.match(root.textContent, /Approving/)
  hold.inboxRefused.value = [{
    id: "r1",
    action: "approve",
    target: "T-2",
    message: "The card changed before your decision arrived.",
    next: "",
    code: "stale_approval",
    path: "r1.json",
    ageMs: 30,
    ids: [],
  }]
  await flush()
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.match(root.textContent, /didn\u2019t apply/)
  hold.inboxRefused.value = [{ ...hold.inboxRefused.value[0], ageMs: 120000 }]
  button(root as unknown as { nodeType: number; nodeName: string; childNodes: never[]; click: () => void })!.click()
  await flush()
  assert.match(root.textContent, /Approving/)
  await new Promise((resolve) => setTimeout(resolve, 5200))
  assert.equal(root.textContent.includes("Approved"), false)
  draw("Ready")
  await flush()
  assert.match(root.textContent, /Approved/)
  assert.match(root.textContent, /Moved to Ready/)
  assert.match(root.textContent, /Approved\. Moved to Ready\./)
  hold.inboxRefused.value = []
  hold.render(null, root)
})
