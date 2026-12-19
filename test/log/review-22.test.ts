import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { isSensitiveReadPath } from "../../src/session-log/redact.ts"
import { readTranscript, sessionPath } from "../../src/session-log/read.ts"
import { attachTranscript } from "../../src/session-log/writer.ts"

const board = () => join(mkdtempSync(join(tmpdir(), "log-22-")), ".board")
const writer = (dir: string) => attachTranscript(dir, {
  owns: () => true, show: () => ["text", "reasoning", "output"], now: () => new Date("2026-06-01T00:00:00.000Z"), roots: () => ["/proj"],
})
const opts = { show: ["text", "output"], readOnly: false, roots: [] as string[] }

test("sensitive reads ignore surrounding whitespace", () => {
  for (const target of [" .env", "\tid_rsa", "key.pem ", "server.pem "]) assert.equal(isSensitiveReadPath(target), true, target)
  const dir = board()
  const w = writer(dir)
  const secret = "PEM_BODY_SHOULD_NOT_LAND"
  w.onEvent({
    type: "message.part.updated",
    data: { sessionID: "ses_ok", part: { id: "t", callID: "c", type: "tool", tool: "read", state: { status: "completed", input: { filePath: " .env" }, output: secret } } },
  })
  w.flush()
  const raw = readFileSync(sessionPath(dir, "ses_ok"), "utf8")
  w.close()
  assert.equal(raw.includes(secret), false)
  assert.match(raw, /"secret":true/)
  const page = readTranscript(dir, "ses_ok", 0, undefined, opts)
  const tool = page?.lines.find((line) => line.type === "tool")
  assert.equal(tool?.type, "tool")
  if (tool?.type !== "tool") return
  assert.equal(tool.output, undefined)
  assert.equal(tool.secret, true)
})

test("a live owned child with no daily rows is running", () => {
  const dir = board()
  const w = writer(dir)
  w.onEvent({ type: "session.execution.started", data: { sessionID: "child" } })
  w.onEvent({ type: "session.text.delta", data: { sessionID: "child", assistantMessageID: "m", ordinal: 1, delta: "still going" } })
  w.onEvent({ type: "session.text.ended", data: { sessionID: "child", assistantMessageID: "m", ordinal: 1, text: "still going" } })
  w.flush()
  w.close()
  const page = readTranscript(dir, "child", 0, undefined, opts)
  assert.equal(page?.head.state, "running")
  assert.ok(page?.lines.some((line) => line.type === "text"))
})

test("execution end and session error close the life head", () => {
  for (const [type, state] of [["session.execution.ended", "done"], ["session.error", "failed"]] as const) {
    const dir = board()
    const w = writer(dir)
    const id = "child"
    w.onEvent({ type: "session.execution.started", data: { sessionID: id } })
    w.onEvent({ type: "session.text.ended", data: { sessionID: id, assistantMessageID: "m", ordinal: 1, text: "note" } })
    w.onEvent({ type, data: { sessionID: id, error: type === "session.error" ? { message: "boom" } : undefined } })
    w.flush()
    w.close()
    const page = readTranscript(dir, id, 0, undefined, opts)
    assert.equal(page?.head.state, state, type)
    assert.ok(page?.head.endedAt, type)
    assert.equal(page?.head.state === "running" || page?.head.state === "unknown", false)
  }
})

type El = {
  nodeType: number
  nodeName: string
  parentNode: El | null
  childNodes: El[]
  attributes: Map<string, string>
  textContent: string
  className: string
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  listeners: Map<string, Set<(event: { key?: string; target?: unknown; preventDefault: () => void }) => void>>
  appendChild: (child: El) => El
  removeChild: (child: El) => El
  insertBefore: (child: El, ref: El | null) => El
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  removeAttribute: (name: string) => void
  addEventListener: (name: string, fn: (event: { key?: string; target?: unknown; preventDefault: () => void }) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  querySelector: (sel: string) => El | null
  focus: () => void
  focuses: number
}

function installDom(): El {
  const nodes: El[] = []
  const link = (parent: El) => {
    parent.childNodes.forEach((child, index) => {
      child.parentNode = parent
      Object.assign(child, { previousSibling: parent.childNodes[index - 1] ?? null, nextSibling: parent.childNodes[index + 1] ?? null })
    })
  }
  const textOf = (node: El): string => node.nodeType === 3 ? (node as El & { data?: string }).data ?? "" : node.childNodes.map(textOf).join("")
  function make(name: string, type = 1): El {
    const node = {
      nodeType: type, nodeName: type === 3 ? "#text" : name.toUpperCase(), parentNode: null, childNodes: [] as El[],
      attributes: new Map<string, string>(), style: {}, className: "", scrollTop: 0, scrollHeight: 500, clientHeight: 40, focuses: 0, onkeydown: null,
      listeners: new Map(),
      get textContent() { return textOf(node) },
      set textContent(value: string) { node.childNodes = []; if (value) node.appendChild(text(value)) },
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
      setAttribute(attr: string, value: string) { node.attributes.set(attr, String(value)); if (attr === "class") node.className = String(value) },
      getAttribute(attr: string) { return node.attributes.get(attr) ?? null },
      removeAttribute(attr: string) { node.attributes.delete(attr) },
      addEventListener(evt: string, fn: (event: { key?: string; target?: unknown; preventDefault: () => void }) => void) {
        const set = node.listeners.get(evt) ?? new Set()
        set.add(fn)
        node.listeners.set(evt, set)
      },
      removeEventListener(evt: string, fn: unknown) { node.listeners.get(evt)?.delete(fn as never) },
      querySelector(sel: string) {
        const want = sel.startsWith(".") ? sel.slice(1) : ""
        const walk = (current: El): El | null => {
          if (current.nodeType === 1 && want && (current.getAttribute("class") ?? "").split(/\s+/).includes(want)) return current
          for (const child of current.childNodes) { const hit = walk(child); if (hit) return hit }
          return null
        }
        return walk(node)
      },
      focus() { node.focuses += 1 },
    } as El
    nodes.push(node)
    return node
  }
  const text = (data: string) => { const node = make("#text", 3) as El & { data?: string }; node.data = data; return node }
  const doc = make("#document", 9) as El & { body: El; head: El; createElement: (name: string) => El; createElementNS: (_ns: string, name: string) => El; createTextNode: (data: string) => El; documentElement: El }
  doc.createElement = (name: string) => make(name)
  doc.createElementNS = (_ns, name) => make(name)
  doc.createTextNode = text
  doc.body = doc.createElement("body")
  doc.head = doc.createElement("head")
  doc.documentElement = doc
  const g = globalThis as unknown as { document: typeof doc; HTMLElement: typeof Object; Element: typeof Object; Node: typeof Object; window: typeof doc; location: { hash: string; pathname: string; search: string }; history: { pushState: () => void; replaceState: () => void; state: unknown }; sessionStorage: { getItem: () => string | null; setItem: () => void }; Headers: typeof Headers }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Element = class Element {}
  g.Node = class Node {}
  g.window = doc
  g.location = { hash: "", pathname: "/", search: "" }
  g.history = { pushState() {}, replaceState() {}, state: null }
  g.sessionStorage = { getItem: () => null, setItem() {} }
  return doc.body
}

const viewFile = join(mkdtempSync(join(tmpdir(), "ob-r22-")), "view.mjs")
await build({
  stdin: {
    contents: `export { render, h } from "preact"\nexport { LogView } from "./src/web/app/log/log-view.tsx"\n`,
    resolveDir: new URL("../..", import.meta.url).pathname,
    sourcefile: "review-22-entry.ts",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile: viewFile,
  jsx: "automatic",
  jsxImportSource: "preact",
})

test("End on a nested target does not scroll the log", async () => {
  const root = installDom()
  const ui = await import(viewFile)
  const previous = globalThis.fetch
  globalThis.fetch = (async () => new Response(JSON.stringify({
    id: "ses", head: { state: "running", steps: 0 }, gates: { text: true, reasoning: false, output: true }, readOnly: false,
    lines: [], next: 0, legacy: false, capped: false,
  }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch
  try {
    ui.render(ui.h(ui.LogView, { session: "ses", card: "T-1", onClose: () => {} }), root)
    await new Promise((done) => setTimeout(done, 30))
    const box = root.querySelector(".drawer-body")
    assert.ok(box)
    const name = [...box.listeners.keys()].find((key) => key.toLowerCase() === "keydown")
    assert.ok(name)
    box.scrollTop = 0
    const fire = (target: unknown) => {
      const event = { type: name, key: "End", target, preventDefault() {} }
      for (const fn of box.listeners.get(name) ?? []) fn.call(box, event)
    }
    const nested = { nodeType: 1 }
    fire(nested)
    assert.equal(box.scrollTop, 0)
    assert.equal(box.focuses, 0)
    fire(box)
    assert.equal(box.scrollTop, box.scrollHeight)
    assert.equal(box.focuses, 1)
  } finally {
    ui.render(null, root)
    globalThis.fetch = previous
  }
})

test("load and error chrome keep the drawer head and callout", () => {
  const entry = readFileSync(new URL("../../src/web/app/log/entry.tsx", import.meta.url), "utf8")
  const chrome = readFileSync(new URL("../../src/web/app/log/chrome.tsx", import.meta.url), "utf8")
  assert.match(entry, /logChrome\(p\.onClose, logBones\(\)\)/)
  assert.match(chrome, /callout callout-danger/)
  assert.match(chrome, /btn btn-secondary/)
  assert.match(chrome, /class: "drawer-head"/)
  assert.match(chrome, /aria-label": "Close"/)
  assert.match(chrome, /class: "drawer-body"/)
})
