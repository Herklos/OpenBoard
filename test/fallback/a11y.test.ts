import assert from "node:assert/strict"
import { mkdtempSync, readFileSync } from "node:fs"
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
      tagName: type === 3 ? "#text" : name.toUpperCase(),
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
const calls: { method: string; path: string; body?: string }[] = []
let actionStatus = 409

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const path = String(input)
  const method = init?.method ?? "GET"
  calls.push({ method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
  if (path === "/api/action") return new Response(JSON.stringify({ error: "refused", message: "refused" }), { status: actionStatus, headers: { "content-type": "application/json" } })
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
  if (path === "/api/inbox") return new Response(JSON.stringify({ items: [{ requestId: "req-1", state: "applied" }] }), { status: 200, headers: { "content-type": "application/json" } })
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
}) as typeof fetch

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 40))
}

function changesOf(body: string | undefined): { key: string; value: unknown }[] {
  const parsed = JSON.parse(body ?? "{}") as { changes?: { key: string; value: unknown }[] }
  return parsed.changes ?? []
}

let gate: Promise<void> = Promise.resolve()

async function submitMakeDefault(action: number): Promise<{ root: Node; writes: { method: string; body?: string }[] }> {
  const previous = gate
  let release: () => void = () => {}
  gate = new Promise<void>((resolve) => { release = resolve })
  await previous
  try {
    const root = await openMakeDefault(action)
    const writes = calls
      .filter((call) => call.method === "PUT" || (call.method === "POST" && call.path === "/api/action"))
      .map((call) => ({ method: call.method, ...(call.body ? { body: call.body } : {}) }))
    return { root, writes }
  } finally {
    release()
  }
}

async function openMakeDefault(action: number): Promise<Node> {
  actionStatus = action
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  calls.length = 0
  ui.render(ui.h(ui.SwitchPopover, { request: { role: "builder", until: "2026-12-09T18:00:00.000Z", cause: "quota", model: "anthropic/claude-sonnet-4-5" }, onClose: () => {}, onDone: () => {} }), root)
  await flush()
  const save = byAttr(root, "value", "save")[0]
  assert.ok(save)
  const probe = save as Node & { _listeners?: Record<string, unknown> }
  save.dispatch("input")
  save.dispatch("change")
  await flush()
  const submit = byAttr(root, "data-switch-submit")[0]
  assert.ok(submit)
  submit.click()
  await flush()
  await flush()
  return root
}

test("Make default success resumes after save with the configured model", async () => {
  const { root, writes } = await submitMakeDefault(200)
  assert.deepEqual(writes.map((call) => call.method), ["PUT", "POST"])
  const saved = changesOf(writes[0]?.body).find((change) => change.key === "models.builder")
  const posted = JSON.parse(writes[1]?.body ?? "{}") as { action?: string; model?: string }
  assert.equal(posted.action, "runner_resume")
  assert.equal(posted.model, saved?.value)
  assert.equal(typeof posted.model, "string")
  assert.doesNotMatch(root.textContent, /Couldn't resume builder/)
  ui.render(null, root)
})

test("Make default with failed resume rolls settings back", async () => {
  const { root, writes } = await submitMakeDefault(409)
  assert.deepEqual(writes.map((call) => call.method), ["PUT", "POST", "PUT"])
  const rolled = changesOf(writes[2]?.body)
  assert.equal(rolled.find((change) => change.key === "models.builder")?.value, "anthropic/claude-sonnet-4-5")
  assert.equal(rolled.find((change) => change.key === "roles.builder.providers")?.value, null)
  assert.match(root.textContent, /Couldn't resume builder/)
  ui.render(null, root)
})

test("a connected 202 for runner_resume waits for the inbox, and a rejection rolls Make default back", async () => {
  let inboxState: "done" | "refused" = "done"
  const previous = globalThis.fetch
  const settings = {
    version: "1", path: ".board/config.yaml", versions: {},
    values: { providers: ["openai/gpt-5-codex", "google/gemini-2.5-pro"] },
    models: { builder: { model: "anthropic/claude-sonnet-4-5" } },
  }
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? "GET"
    calls.push({ method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    if (path === "/api/action") {
      return new Response(JSON.stringify({ queued: "x", requestId: "req-1" }), { status: 202, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/inbox") {
      const refused = inboxState === "refused"
      return new Response(JSON.stringify({
        items: [{
          requestId: "req-1", action: "runner_resume", state: inboxState,
          ...(refused ? { error: { code: "independence", message: "builder must use a different family" } } : {}),
        }],
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/settings" && method === "GET") return new Response(JSON.stringify(settings), { status: 200, headers: { "content-type": "application/json" } })
    if (path === "/api/settings" && method === "PUT") return new Response(JSON.stringify(settings), { status: 200, headers: { "content-type": "application/json" } })
    if (path === "/api/models") return new Response(JSON.stringify({ models: ["openai/gpt-5-codex", "google/gemini-2.5-pro"], roles: { builder: { model: "anthropic/claude-sonnet-4-5" } } }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const done: { text: string; queued?: boolean }[] = []
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  calls.length = 0
  ui.render(ui.h(ui.SwitchPopover, {
    request: { role: "builder", until: "2026-12-09T18:00:00.000Z", cause: "quota", model: "anthropic/claude-sonnet-4-5" },
    onClose: () => {},
    onDone: (text: string, queued?: boolean) => { done.push({ text, ...(queued ? { queued } : {}) }) },
  }), root)
  await flush()
  const save = byAttr(root, "value", "save")[0]!
  save.dispatch("change")
  await flush()
  byAttr(root, "data-switch-submit")[0]!.click()
  await new Promise((resolve) => setTimeout(resolve, 250))
  assert.equal(done[0]?.queued, undefined)
  assert.match(done[0]?.text ?? "", /now uses/)
  assert.doesNotMatch(root.textContent, /Saved offline/)
  inboxState = "refused"
  calls.length = 0
  byAttr(root, "data-switch-submit")[0]!.click()
  await new Promise((resolve) => setTimeout(resolve, 400))
  assert.match(root.textContent, /different family/)
  const puts = calls.filter((call) => call.method === "PUT")
  assert.equal(puts.length >= 2, true)
  const rolled = changesOf(puts.at(-1)?.body)
  assert.equal(rolled.find((change) => change.key === "models.builder")?.value, "anthropic/claude-sonnet-4-5")
  globalThis.fetch = previous
  ui.render(null, root)
})

test("Make default puts the configured model ahead of a live override", async () => {
  const previous = globalThis.fetch
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? "GET"
    calls.push({ method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    if (path === "/api/action") return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
    if (path === "/api/settings" && method === "GET") {
      return new Response(JSON.stringify({
        version: "1", path: ".board/config.yaml", versions: {},
        values: { providers: ["openai/gpt-5-codex", "google/gemini-2.5-pro"] },
        models: { builder: { model: "anthropic/claude-sonnet-4-5" } },
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/settings" && method === "PUT") return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    if (path === "/api/models") {
      return new Response(JSON.stringify({
        models: ["openai/gpt-5-codex", "google/gemini-2.5-pro", "anthropic/claude-sonnet-4-5"],
        roles: { builder: { model: "anthropic/claude-sonnet-4-5" } },
        overrides: [{ role: "builder", model: "google/gemini-2.5-pro", until: "2099-01-01T00:00:00.000Z" }],
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  calls.length = 0
  ui.render(ui.h(ui.SwitchPopover, {
    request: { role: "builder", until: "2099-01-01T00:00:00.000Z", cause: "quota", model: "google/gemini-2.5-pro" },
    onClose: () => {},
    onDone: () => {},
  }), root)
  await flush()
  byAttr(root, "value", "save")[0]!.dispatch("change")
  await flush()
  const option = [...root.childNodes]
  walk(root, (node) => {
    if (node.getAttribute?.("role") === "option" && node.textContent.includes("gpt-5-codex") && node.getAttribute("aria-disabled") !== "true") node.click()
  })
  void option
  byAttr(root, "data-switch-submit")[0]!.click()
  await flush()
  await flush()
  const put = calls.find((call) => call.method === "PUT")
  const chain = changesOf(put?.body).find((change) => change.key === "roles.builder.providers")?.value
  assert.equal(Array.isArray(chain) && chain[0], "anthropic/claude-sonnet-4-5")
  globalThis.fetch = previous
  ui.render(null, root)
})

test("Enter on Set up opens settings and the phone sheet gives the link a 44px target", async () => {
  const css = readFileSync(new URL("../../src/web/app/styles/fallback.css", import.meta.url), "utf8")
  assert.match(css, /max-width: 479px[\s\S]*\.sw-pop \.sw-setup[\s\S]*min-height: 44px/)
  const previous = globalThis.fetch
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? "GET"
    calls.push({ method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    if (path === "/api/settings" && method === "GET") {
      return new Response(JSON.stringify({ version: "1", path: ".board/config.yaml", versions: {}, values: {}, models: { builder: { model: "" } } }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/models") return new Response(JSON.stringify({ models: [], roles: { builder: { model: "" } } }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  ;(globalThis as { location: { hash: string } }).location = { hash: "" }
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  calls.length = 0
  ui.render(ui.h(ui.SwitchPopover, { request: { role: "builder", cause: "quota" }, onClose: () => {}, onDone: () => {} }), root)
  await flush()
  let link: (Node & { l?: Record<string, (event: { preventDefault: () => void; key?: string; target?: Node }) => void> }) | undefined
  walk(root, (node) => { if (node.nodeName === "A" && node.textContent.includes("Set up")) link = node })
  assert.ok(link)
  const pop = byAttr(root, "id", "switch-model-pop")[0] as Node & { l?: Record<string, (event: { key?: string; target: Node; preventDefault: () => void }) => void> }
  let prevented = false
  const onKey = pop.l?.keydownfalse
  assert.equal(typeof onKey, "function")
  onKey!({ key: "Enter", target: link!, preventDefault() { prevented = true } })
  assert.equal(prevented, false)
  assert.equal(calls.some((call) => call.path === "/api/action"), false)
  const onClick = link!.l?.clickfalse ?? link!.l?.click
  assert.equal(typeof onClick, "function")
  onClick!({ preventDefault() {} })
  await flush()
  assert.match((globalThis as { location: { hash: string } }).location.hash, /settings\?focus=fallbacks/)
  globalThis.fetch = previous
  ui.render(null, root)
})

test("Make default still resumes when the follow-up settings read fails", async () => {
  const previous = globalThis.fetch
  let settingsGets = 0
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? "GET"
    calls.push({ method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    if (path === "/api/action") return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
    if (path === "/api/settings" && method === "GET") {
      settingsGets++
      if (settingsGets > 1) return new Response("no", { status: 500 })
      return new Response(JSON.stringify({
        version: "1", path: ".board/config.yaml", versions: { ".board/config.yaml": "1" },
        values: { providers: ["openai/gpt-5-codex"] },
        models: { builder: { model: "anthropic/claude-sonnet-4-5" } },
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/settings" && method === "PUT") {
      return new Response(JSON.stringify({ files: [{ path: ".board/config.yaml", version: "put-v2" }] }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/models") return new Response(JSON.stringify({ models: ["openai/gpt-5-codex", "google/gemini-2.5-pro"], roles: { builder: { model: "anthropic/claude-sonnet-4-5" } } }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  calls.length = 0
  ui.render(ui.h(ui.SwitchPopover, {
    request: { role: "builder", until: "2026-12-09T18:00:00.000Z", cause: "quota", model: "anthropic/claude-sonnet-4-5" },
    onClose: () => {},
    onDone: () => {},
  }), root)
  await flush()
  byAttr(root, "value", "save")[0]!.dispatch("change")
  await flush()
  byAttr(root, "data-switch-submit")[0]!.click()
  await flush()
  await flush()
  const methods = calls.filter((call) => call.method === "PUT" || (call.method === "POST" && call.path === "/api/action")).map((call) => call.method)
  assert.deepEqual(methods, ["PUT", "POST"])
  assert.doesNotMatch(root.textContent, /Couldn't resume builder/)
  globalThis.fetch = previous
  ui.render(null, root)
})

test("an inherited role chain shows in the switch dialog and is kept by Make default", async () => {
  const previous = globalThis.fetch
  const inherited = ["google/gemini-2.5-pro", "openai/gpt-5"]
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? "GET"
    calls.push({ method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    if (path === "/api/action") return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })
    if (path === "/api/settings" && method === "GET") {
      return new Response(JSON.stringify({
        version: "1", path: ".board/config.yaml", versions: {},
        values: { providers: ["openai/gpt-5-codex"] },
        models: { builder: { model: "anthropic/claude-sonnet-4-5" } },
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/settings" && method === "PUT") return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
    if (path === "/api/models") {
      return new Response(JSON.stringify({
        models: ["openai/gpt-5-codex", "google/gemini-2.5-pro", "openai/gpt-5"],
        roles: { builder: { model: "anthropic/claude-sonnet-4-5", providers: inherited } },
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const root = (globalThis as { document: DocumentNode }).document.createElement("div")
  ;(globalThis as { document: DocumentNode }).document.body.appendChild(root)
  calls.length = 0
  ui.render(ui.h(ui.SwitchPopover, {
    request: { role: "builder", until: "2026-12-09T18:00:00.000Z", cause: "quota", model: "anthropic/claude-sonnet-4-5" },
    onClose: () => {},
    onDone: () => {},
  }), root)
  await flush()
  let fallbacks = ""
  walk(root, (node) => { if (node.getAttribute?.("aria-label") === "Fallbacks") fallbacks = node.textContent })
  assert.match(fallbacks, /gemini-2\.5-pro/)
  walk(root, (node) => {
    if (node.getAttribute?.("role") === "option" && node.textContent.includes("gpt-5-codex")) node.click()
  })
  byAttr(root, "value", "save")[0]!.dispatch("change")
  await flush()
  byAttr(root, "data-switch-submit")[0]!.click()
  await flush()
  await flush()
  const put = calls.find((call) => call.method === "PUT")
  const chain = changesOf(put?.body).find((change) => change.key === "roles.builder.providers")?.value
  assert.equal(Array.isArray(chain) && chain.includes("google/gemini-2.5-pro"), true)
  globalThis.fetch = previous
  ui.render(null, root)
})

test("Show all keeps keyboard focus inside the switch dialog", async () => {
  const previous = globalThis.fetch
  const catalog = ["openai/gpt-5-codex", "m1/a", "m2/b", "m3/c", "m4/d", "m5/e", "m6/f", "m7/g"]
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = String(input)
    const method = init?.method ?? "GET"
    calls.push({ method, path, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
    if (path === "/api/settings" && method === "GET") {
      return new Response(JSON.stringify({
        version: "1", path: ".board/config.yaml", versions: {},
        values: { providers: ["openai/gpt-5-codex"] },
        models: { builder: { model: "anthropic/claude-sonnet-4-5" } },
      }), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path === "/api/models") return new Response(JSON.stringify({ models: catalog, roles: { builder: { model: "anthropic/claude-sonnet-4-5" } } }), { status: 200, headers: { "content-type": "application/json" } })
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  const doc = (globalThis as { document: DocumentNode }).document
  const root = doc.createElement("div")
  doc.body.appendChild(root)
  ui.render(ui.h(ui.SwitchPopover, {
    request: { role: "builder", cause: "quota", model: "anthropic/claude-sonnet-4-5" },
    onClose: () => {},
    onDone: () => {},
  }), root)
  let more: Node | undefined
  for (let i = 0; i < 20 && !more; i++) {
    await flush()
    walk(root, (node) => { if (node.nodeName === "BUTTON" && node.textContent.includes("Show all")) more = node })
  }
  assert.ok(more)
  more!.click()
  await flush()
  const dialog = byAttr(root, "id", "switch-model-pop")[0]!
  assert.equal(dialog.contains(doc.activeElement!), true)
  assert.equal(doc.activeElement?.nodeName, "INPUT")
  globalThis.fetch = previous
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
