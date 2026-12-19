import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { build } from "esbuild"

type Mini = {
  nodeType: number
  nodeName: string
  parentNode: Mini | null
  childNodes: Mini[]
  attributes: Map<string, string>
  style: { cssText: string }
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  hasAttribute: (name: string) => boolean
  removeAttribute: (name: string) => void
  appendChild: (child: Mini) => Mini
  insertBefore: (child: Mini, ref: Mini | null) => Mini
  removeChild: (child: Mini) => Mini
  addEventListener: () => void
  removeEventListener: () => void
  querySelector: (sel: string) => Mini | null
  querySelectorAll: (sel: string) => Mini[]
}

function installDom() {
  function link(parent: Mini): void {
    let prev: Mini | null = null
    for (const child of parent.childNodes) {
      child.parentNode = parent
      ;(child as Mini & { previousSibling: Mini | null; nextSibling: Mini | null }).previousSibling = prev
      ;(child as Mini & { nextSibling: Mini | null }).nextSibling = null
      if (prev) (prev as Mini & { nextSibling: Mini | null }).nextSibling = child
      prev = child
    }
  }
  function make(doc: { createTextNode: (data: string) => Mini }, name: string, type = 1): Mini {
    const node = {
      nodeType: type, nodeName: type === 3 ? "#text" : name.toUpperCase(), parentNode: null as Mini | null, childNodes: [] as Mini[],
      attributes: new Map<string, string>(), style: { cssText: "" },
    } as Mini & { data?: string }
    const textOf = (current: Mini & { data?: string }): string => current.nodeType === 3 ? current.data ?? "" : current.childNodes.map((child) => textOf(child as Mini & { data?: string })).join("")
    Object.defineProperty(node, "textContent", {
      get() { return textOf(node) },
      set(value: string) { node.childNodes = []; if (value) node.appendChild(doc.createTextNode(value)) },
    })
    node.setAttribute = (attr, value) => { node.attributes.set(attr, String(value)) }
    node.getAttribute = (attr) => node.attributes.get(attr) ?? null
    node.hasAttribute = (attr) => node.attributes.has(attr)
    node.removeAttribute = (attr) => { node.attributes.delete(attr) }
    node.appendChild = (child) => { if (child.parentNode) child.parentNode.removeChild(child); node.childNodes.push(child); link(node); return child }
    node.insertBefore = (child, ref) => {
      if (child.parentNode) child.parentNode.removeChild(child)
      const index = ref ? node.childNodes.indexOf(ref) : -1
      if (index < 0) node.childNodes.push(child)
      else node.childNodes.splice(index, 0, child)
      link(node)
      return child
    }
    node.removeChild = (child) => { node.childNodes = node.childNodes.filter((item) => item !== child); child.parentNode = null; link(node); return child }
    node.addEventListener = () => {}
    node.removeEventListener = () => {}
    node.querySelectorAll = () => []
    node.querySelector = () => null
    return node
  }
  const doc = {} as Mini & { body: Mini; createElement: (name: string) => Mini; createElementNS: (ns: string, name: string) => Mini; createTextNode: (data: string) => Mini; getElementById: () => null }
  Object.assign(doc, make(doc, "document", 9))
  doc.createElement = (name) => make(doc, name)
  doc.createElementNS = (_ns, name) => make(doc, name)
  doc.createTextNode = (data) => { const node = make(doc, "#text", 3) as Mini & { data?: string }; node.data = data; return node }
  doc.getElementById = () => null
  doc.body = doc.createElement("body")
  const g = globalThis as unknown as { document: typeof doc; HTMLElement: typeof Object; Node: typeof Object; Element: typeof Object; window: typeof doc; location: { hash: string; pathname: string; search: string }; requestAnimationFrame: (fn: () => void) => number; cancelAnimationFrame: (id: number) => void }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Element = class Element {}
  g.Node = class Node {}
  g.window = doc
  g.location = { hash: "#/needs", pathname: "/", search: "" }
  g.requestAnimationFrame = (fn) => setTimeout(fn, 0) as unknown as number
  g.cancelAnimationFrame = (id) => clearTimeout(id)
  const clock = doc as unknown as { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }
  clock.setTimeout = setTimeout
  clock.clearTimeout = clearTimeout
  return doc
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

let tail = Promise.resolve()
function solo(fn) {
  const run = tail.then(fn, fn)
  tail = run.then(() => undefined, () => undefined)
  return run
}

const uiBundle = (() => {
  const outfile = join(mkdtempSync(join(tmpdir(), "ob-watch-")), "watch.mjs")
  return build({
    stdin: {
      contents: `export { render, h } from "preact"
export { NeedsScreen } from "./src/web/app/needs.tsx"
export { needs, inboxItems, inboxRefused } from "./src/web/app/data.ts"
export { trackBoardRequest } from "./src/web/app/settled/follow.tsx"`,
      resolveDir: new URL("../..", import.meta.url).pathname,
      sourcefile: "watch-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile,
    jsx: "automatic",
    jsxImportSource: "preact",
  }).then(() => import(outfile))
})()

test("settled rows hide the empty needs state", async () => solo(async () => {
  installDom()
  const ui = await uiBundle
  ui.needs.value = {
    items: [],
    settled: { unacked: 1, rows: [{ seq: 4, id: "T-1", title: "Keep", question: "Which library?", answer: "None.", askedBy: "builder", state: "open", at: "2026-01-01T00:00:00.000Z" }] },
  }
  ui.inboxItems.value = []
  ui.inboxRefused.value = []
  const root = document.createElement("div")
  document.body.appendChild(root)
  ui.render(ui.h(ui.NeedsScreen, null), root)
  await flush()
  const text = root.textContent || ""
  assert.equal(text.includes("Nothing needs you"), false)
  assert.equal(text.includes("Settled without you"), true)
  ui.render(null, root)
}))

test("one queued request survives two needs-only refreshes and is unconfirmed on the third tick", async () => solo(async () => {
  installDom()
  const ui = await uiBundle
  ui.needs.value = { items: [] }
  ui.inboxItems.value = []
  ui.inboxRefused.value = []
  const root = document.createElement("div")
  document.body.appendChild(root)
  ui.render(ui.h(ui.NeedsScreen, null), root)
  await flush()
  let unconfirmed = 0
  ui.trackBoardRequest("req-1", {
    onApplied() {},
    onRefused() {},
    onCancelled() {},
    onUnconfirmed() { unconfirmed += 1 },
  })
  const refreshNeeds = async () => {
    ui.needs.value = { items: [] }
    await flush()
  }
  await refreshNeeds()
  await refreshNeeds()
  assert.equal(unconfirmed, 0)
  await refreshNeeds()
  assert.equal(unconfirmed, 1)
  ui.render(null, root)
}))
