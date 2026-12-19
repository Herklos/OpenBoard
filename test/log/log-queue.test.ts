import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"

type El = {
  nodeType: number
  nodeName: string
  data?: string
  parentNode: El | null
  childNodes: El[]
  attributes: Map<string, string>
  textContent: string
  className: string
  append: (...children: El[]) => void
  appendChild: (child: El) => El
  insertBefore: (child: El, ref: El | null) => El
  removeChild: (child: El) => El
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  removeAttribute: (name: string) => void
  hasAttribute: (name: string) => boolean
  addEventListener: (name: string, fn: (event: { preventDefault: () => void; stopPropagation: () => void }) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  querySelector: (sel: string) => El | null
  querySelectorAll: (sel: string) => El[]
  focus: () => void
  contains: (node: El) => boolean
}

function installDom(): El {
  const nodes: El[] = []
  const link = (parent: El) => {
    parent.childNodes.forEach((child, index) => {
      child.parentNode = parent
      Object.assign(child, { previousSibling: parent.childNodes[index - 1] ?? null, nextSibling: parent.childNodes[index + 1] ?? null })
    })
  }
  const textOf = (node: El): string => node.nodeType === 3 ? node.data ?? "" : node.childNodes.map(textOf).join("")
  function make(name: string, type = 1): El {
    const node = {
      nodeType: type, nodeName: type === 3 ? "#text" : name.toUpperCase(), parentNode: null, childNodes: [] as El[],
      attributes: new Map<string, string>(), style: {}, className: "", scrollTop: 0, scrollHeight: 0, clientHeight: 0,
      get textContent() { return textOf(node) },
      set textContent(value: string) { node.childNodes = []; if (value) node.appendChild(text(value)) },
      append(...children: El[]) { for (const child of children) node.appendChild(child) },
      appendChild(child: El) { child.parentNode?.removeChild(child); node.childNodes.push(child); link(node); return child },
      insertBefore(child: El, ref: El | null) {
        child.parentNode?.removeChild(child)
        const index = ref ? node.childNodes.indexOf(ref) : -1
        if (index < 0) node.childNodes.push(child)
        else node.childNodes.splice(index, 0, child)
        link(node)
        return child
      },
      removeChild(child: El) { node.childNodes = node.childNodes.filter((item) => item !== child); child.parentNode = null; link(node); return child },
      setAttribute(attr: string, value: string) { node.attributes.set(attr, String(value)) },
      getAttribute(attr: string) { return node.attributes.get(attr) ?? null },
      removeAttribute(attr: string) { node.attributes.delete(attr) },
      hasAttribute(attr: string) { return node.attributes.has(attr) },
      addEventListener() {},
      removeEventListener() {},
      querySelector(sel: string) { return node.querySelectorAll(sel)[0] ?? null },
      querySelectorAll(sel: string) {
        const id = sel.startsWith("#") ? sel.slice(1) : ""
        const found: El[] = []
        const walk = (current: El) => {
          if (current.nodeType === 1 && (id ? current.getAttribute("id") === id : false)) found.push(current)
          current.childNodes.forEach(walk)
        }
        node.childNodes.forEach(walk)
        return found
      },
      focus() {},
      contains(other: El) { let current: El | null = other; while (current) { if (current === node) return true; current = current.parentNode } return false },
    } as El
    nodes.push(node)
    return node
  }
  const text = (data: string) => { const node = make("#text", 3); node.data = data; return node }
  const doc = make("#document", 9) as El & { body: El; head: El; createElement: (name: string) => El; createElementNS: (_ns: string, name: string) => El; createTextNode: (data: string) => El; getElementById: (id: string) => El | null; activeElement: El | null }
  doc.createElement = (name: string) => make(name)
  doc.createElementNS = (_ns, name) => make(name)
  doc.createTextNode = text
  doc.body = doc.createElement("body")
  doc.head = doc.createElement("head")
  doc.activeElement = null
  doc.getElementById = (id: string) => nodes.find((node) => node.getAttribute("id") === id) ?? null
  const g = globalThis as unknown as { document: typeof doc; HTMLElement: typeof Object; Element: typeof Object; Node: typeof Object; window: typeof doc; location: { hash: string; pathname: string; search: string }; history: { pushState: () => void; replaceState: () => void; state: unknown } }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Element = class Element {}
  g.Node = class Node {}
  g.window = doc
  g.location = { hash: "", pathname: "/", search: "" }
  g.history = { pushState() {}, replaceState() {}, state: null }
  return doc.body
}

const outfile = join(mkdtempSync(join(tmpdir(), "ob-log-")), "log.mjs")
await build({
  stdin: {
    contents: `export { render, h } from "preact"\nexport { LogView } from "./src/web/app/log/log-view.tsx"\nexport { takeLog } from "./src/web/app/log/bus.ts"\n`,
    resolveDir: new URL("../..", import.meta.url).pathname,
    sourcefile: "log-entry.ts",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile,
  jsx: "automatic",
  jsxImportSource: "preact",
})

test("an initial SSE read keeps the open session when a second session follows", async () => {
  const root = installDom()
  const ui = await import(outfile)
  let release: (body: string) => void = () => {}
  const pending = new Promise<string>((done) => { release = done })
  const previous = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    calls.push(String(url))
    if (String(url).includes("/api/session/ses-open/")) return new Response(await pending, { status: 200 })
    return new Response("{}", { status: 200 })
  }) as typeof fetch
  const page = {
    id: "ses-open", head: { state: "running", steps: 1, role: "builder", card: "T-1" },
    gates: { text: true, reasoning: false, output: false }, readOnly: false,
    lines: [{ ts: "t", id: "p", type: "text", add: "from-http" }], next: 10, legacy: false, capped: false,
  }
  try {
    ui.render(ui.h(ui.LogView, { session: "ses-open", card: "T-1", onClose: () => {} }), root)
    await new Promise((done) => setTimeout(done, 80))
    const frame = (session: string, add: string, from: number, next: number) =>
      `event: log\ndata: ${JSON.stringify({ session, from, next, lines: [{ ts: "t", id: add, type: "text", add }] })}\n`
    ui.takeLog(frame("ses-open", "kept-open", 10, 20))
    ui.takeLog(frame("ses-other", "other-session", 0, 4))
    release(JSON.stringify(page))
    await new Promise((done) => setTimeout(done, 80))
    const text = root.textContent
    assert.ok(calls.length > 0, "the open log request ran")
    assert.match(text, /from-http/)
    assert.match(text, /kept-open/)
    assert.equal(text.includes("other-session"), false)
  } finally {
    ui.render(null, root)
    globalThis.fetch = previous
  }
})
