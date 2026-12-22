import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { build } from "esbuild"
import { FAIL_AFTER_MS, SLOW_AFTER_MS, chatTurnState, composerState, confirmBody, elapsed, isOrchestratorShortcut, limitNotice, proposalCopy, replying, showSuggestions, targetLine, tickTurn, turnPending } from "../src/web/app/orchestrator-model.ts"

const at = "2026-12-15T12:00:00.000Z"
const user = { role: "user" as const, text: "File a spec", at, pending: false }
const proposal = (n: number, state: string, extra: Record<string, unknown> = {}) => ({
  id: `p${n}`, action: "file", domain: "engineering", kind: "spec", title: `Proposal ${n}`,
  fields: { kind: "spec_row", title: `Proposal ${n}` }, steps: ["Add the spec"], createdAt: at, expiresAt: "2026-12-16T12:00:00.000Z", state, ...extra,
})

test("suggestions stay hidden after the first message", () => {
  assert.equal(showSuggestions([]), true)
  assert.equal(showSuggestions([user]), false)
  assert.equal(showSuggestions([{ ...user, pending: true }]), false)
})

test("each proposal state maps to the drawer copy", () => {
  const now = Date.parse("2026-12-15T12:19:00.000Z")
  assert.equal(targetLine(proposal(1, "Pending")), "engineering · file spec")
  const pending = proposalCopy(proposal(1, "Pending"), now)
  assert.equal(pending.confirm, true)
  assert.equal(pending.reject, true)
  assert.match(pending.expiry, /Expires in 23 h 41 min/)
  assert.equal(proposalCopy(proposal(1, "expired"), now).confirm, false)
  assert.equal(proposalCopy(proposal(1, "expired"), now).askAgain, true)
  assert.match(proposalCopy(proposal(1, "expired"), now).detail, /Ask again/)
  assert.equal(proposalCopy(proposal(1, "Stale"), now).confirm, false)
  assert.match(proposalCopy(proposal(1, "Stale"), now).detail, /Out of date: the card changed/)
  assert.match(proposalCopy(proposal(1, "Applied", { appliedId: "S-4" }), now).detail, /Open S-4/)
  assert.equal(proposalCopy(proposal(1, "Applied"), now).detail.includes("Open "), false)
  assert.match(proposalCopy(proposal(1, "Rejected"), now).detail, /Rejected by you/)
  assert.equal(proposalCopy(proposal(1, "Refused", { reason: "stale_proposal" }), now).pill, "Refused")
  assert.match(proposalCopy(proposal(1, "Refused", { reason: "stale_proposal" }), now).detail, /stale_proposal/)
  assert.equal(proposalCopy(proposal(1, "Queued"), now).pill, "Queued")
  assert.equal(proposalCopy(proposal(1, "Stalled"), now).pill, "Queued")
  const six = [1, 2, 3, 4, 5, 6].map((n) => proposal(n, "Pending"))
  assert.equal(limitNotice(turnPending([user], six).length), true)
  assert.equal(limitNotice(turnPending([user], six.slice(0, 5)).length), false)
  assert.equal(replying([user]), true)
  assert.equal(replying([{ ...user, pending: true }, { role: "assistant", text: "ok", at }]), true)
  assert.equal(replying([user, { role: "assistant", text: "ok", at }]), false)
})

test("a cancel with no domain or kind names the board, the action and the id", () => {
  const cancel = proposal(1, "Pending", { action: "cancel", domain: null, kind: null, fields: { id: "S-1", note: "duplicate" } })
  assert.equal(targetLine(cancel), "Board · Cancel S-1")
})

test("confirm sends one action and an expired card has no confirm", () => {
  const body = confirmBody(proposal(1, "Pending"))
  assert.equal(body.action, "file")
  assert.equal(body.proposalId, "p1")
  assert.equal(body.via, "web")
  assert.equal(body.kind, "spec_row")
  assert.equal(Object.keys(body).filter((key) => key === "proposalId").length, 1)
  assert.equal(proposalCopy(proposal(1, "expired"), Date.parse(at)).confirm, false)
})

test("the orchestrator shortcut is ⌘J or Ctrl+J, including while a field is focused", () => {
  assert.equal(isOrchestratorShortcut({ key: "j", metaKey: true, ctrlKey: false }), true)
  assert.equal(isOrchestratorShortcut({ key: "J", metaKey: false, ctrlKey: true }), true)
  assert.equal(isOrchestratorShortcut({ key: "j", metaKey: false, ctrlKey: false }), false)
  assert.equal(isOrchestratorShortcut({ key: "k", metaKey: true, ctrlKey: false }), false)
})

type Mini = {
  nodeType: number
  nodeName: string
  parentNode: Mini | null
  childNodes: Mini[]
  attributes: Map<string, string>
  listeners: Map<string, ((event: Record<string, unknown>) => void)[]>
  value?: string
  disabled?: boolean
  textContent: string
  appendChild: (child: Mini) => Mini
  insertBefore: (child: Mini, ref: Mini | null) => Mini
  removeChild: (child: Mini) => Mini
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  hasAttribute: (name: string) => boolean
  removeAttribute: (name: string) => void
  addEventListener: (name: string, fn: (event: Record<string, unknown>) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
  focus: () => void
  click: () => void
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
    ;(parent as Mini & { firstChild: Mini | null; lastChild: Mini | null }).firstChild = parent.childNodes[0] ?? null
    ;(parent as Mini & { lastChild: Mini | null }).lastChild = prev
  }
  const match = (node: Mini, sel: string) => sel.split(",").some((part) => {
    const one = part.trim()
    if (one.startsWith("[")) {
      const body = one.slice(1, -1)
      const [key, raw] = body.split("=")
      return raw === undefined ? node.hasAttribute(key!) : node.getAttribute(key!) === raw.replace(/['"]/g, "")
    }
    return node.nodeName === one.toUpperCase()
  })
  function make(doc: Mini & { activeElement: Mini | null; body: Mini; createElement: (name: string) => Mini; createTextNode: (data: string) => Mini }, name: string, type = 1): Mini {
    const node = {
      nodeType: type, nodeName: type === 3 ? "#text" : name.toUpperCase(), parentNode: null as Mini | null, childNodes: [] as Mini[],
      attributes: new Map<string, string>(), listeners: new Map<string, ((event: Record<string, unknown>) => void)[]>(),
      style: {}, ownerDocument: doc, data: "",
    } as Mini & { data?: string; style: Record<string, string> }
    const textOf = (current: Mini & { data?: string }): string => current.nodeType === 3 ? current.data ?? "" : current.childNodes.map((child) => textOf(child as Mini & { data?: string })).join("")
    Object.defineProperty(node, "textContent", {
      get() { return textOf(node) },
      set(value: string) { node.childNodes = []; if (value) node.appendChild(doc.createTextNode(value)) },
    })
    node.setAttribute = (attr, value) => { node.attributes.set(attr, value) }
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
    node.addEventListener = (event, fn) => { const list = node.listeners.get(event) ?? []; list.push(fn); node.listeners.set(event, list) }
    node.removeEventListener = (event, fn) => { node.listeners.set(event, (node.listeners.get(event) ?? []).filter((item) => item !== fn)) }
    node.querySelectorAll = (sel) => {
      const found: Mini[] = []
      const walk = (current: Mini) => { if (current.nodeType === 1 && match(current, sel)) found.push(current); for (const child of current.childNodes) walk(child) }
      walk(node)
      return found
    }
    node.querySelector = (sel) => node.querySelectorAll(sel)[0] ?? null
    node.focus = () => { doc.activeElement = node }
    node.click = () => {
      for (const [type, list] of node.listeners) {
        if (type.toLowerCase() !== "click") continue
        const event = { type, target: node, currentTarget: node, preventDefault() {}, stopPropagation() {} }
        for (const fn of list) fn.call(node, event)
      }
    }
    return node
  }
  const doc = {} as Mini & { activeElement: Mini | null; body: Mini; documentElement: Mini; createElement: (name: string) => Mini; createElementNS: (ns: string, name: string) => Mini; createTextNode: (data: string) => Mini }
  Object.assign(doc, make(doc, "document", 9))
  doc.activeElement = null
  doc.createElement = (name) => make(doc, name)
  doc.createElementNS = (_ns, name) => make(doc, name)
  doc.createTextNode = (data) => { const node = make(doc, "#text", 3) as Mini & { data?: string }; node.data = data; return node }
  doc.body = doc.createElement("body")
  doc.documentElement = doc.createElement("html")
  doc.documentElement.appendChild(doc.body)
  const g = globalThis as unknown as { document: typeof doc; HTMLElement: typeof Object; Node: typeof Object; window: typeof doc; requestAnimationFrame: (fn: () => void) => number }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Node = class Node {}
  g.window = doc
  g.requestAnimationFrame = (fn) => setTimeout(fn, 0) as unknown as number
  ;(g as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = (id) => clearTimeout(id)
  return doc
}

installDom()
const outfile = join(mkdtempSync(join(tmpdir(), "ob-orch-")), "orch.mjs")
await build({
  stdin: {
    contents: `export { render, h } from "preact"
export { Orchestrator } from "./src/web/app/orchestrator.tsx"
export { agents, panel, writeMode } from "./src/web/app/data.ts"`,
    resolveDir: new URL("..", import.meta.url).pathname,
    sourcefile: "orch-entry.tsx",
    loader: "tsx",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile,
  jsx: "automatic",
  jsxImportSource: "preact",
})
const ui = await import(outfile)

const posts: { path: string; body: Record<string, unknown> }[] = []
const deletes: { path: string }[] = []
let chat: Record<string, unknown> = { session: "primary", messages: [], suggestions: [], proposals: [], write: true }
let chatStatus = 200
let deleteStatus = 200
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const path = String(input)
  if (init?.method === "DELETE") {
    deletes.push({ path })
    if (deleteStatus < 300 && path.startsWith("/api/inbox/")) {
      const msgs = (chat.messages as { role: string; text: string; at: string; id?: string; pending?: boolean }[] | undefined) ?? []
      if (msgs.length && !msgs.some((m) => m.role === "assistant" || m.role === "system")) {
        const cleared = msgs.map((m) => m.role === "user" ? { ...m, pending: false } : m)
        chat = { ...chat, messages: [...cleared, { role: "system", text: "Cancelled by you.", at: msgs.at(-1)!.at }] }
      }
    }
    return new Response(deleteStatus < 300 ? JSON.stringify({ cancelled: true }) : "no", { status: deleteStatus })
  }
  if (init?.body) posts.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> })
  if (chatStatus >= 500 || path === "/api/chat" && chatStatus >= 500) return new Response("no", { status: chatStatus })
  return new Response(JSON.stringify(path.startsWith("/api/chat") ? chat : { queued: "a", requestId: "b" }), { status: path === "/api/action" ? 202 : 200 })
}) as typeof fetch

function flush() { return new Promise((resolve) => setTimeout(resolve, 40)) }

async function until(ready: () => boolean) {
  const deadline = Date.now() + 2_000
  while (!ready()) {
    if (Date.now() >= deadline) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function mount() {
  const doc = (globalThis as { document: { createElement: (name: string) => Mini; body: Mini } }).document
  const root = doc.createElement("div")
  doc.body.appendChild(root)
  ui.render(ui.h(ui.Orchestrator, { onClose: () => { ui.panel.value = "" } }), root)
  return root
}

test("the drawer confirms once, hides confirm when expired, keeps text offline, and focuses the textarea", async () => {
  ui.writeMode.value = true
  ui.agents.value = { roles: [{ role: "primary", model: "opencode/claude" }] }
  chat = {
    session: "primary", write: true, messages: [],
    suggestions: [{ title: "File the spec", action: "file", fields: { title: "File the spec" } }],
    proposals: [],
  }
  chatStatus = 200
  posts.length = 0
  let root = mount()
  try {
  await until(() => /File the spec/.test(root.textContent))
  const active = (globalThis as { document: { activeElement: Mini | null } }).document.activeElement
  assert.equal(active?.nodeName, "TEXTAREA", root.textContent.slice(0, 180))
  assert.match(root.textContent, /File the spec/)
  const suggestion = root.querySelectorAll("button").find((node) => node.textContent.includes("File the spec"))
  assert.ok(suggestion, root.textContent)
  suggestion.click()
  await flush()
  const box = root.querySelector("textarea") as Mini
  assert.equal(box?.value ?? box?.getAttribute("value"), "File the spec", root.textContent.slice(0, 240))
  assert.equal(posts.length, 0)
  const liveUser = { ...user, at: new Date().toISOString() }
  chat = {
    ...chat,
    messages: [liveUser],
    suggestions: [{ title: "File the spec", action: "file", fields: {} }],
    proposals: [proposal(1, "Pending"), proposal(2, "expired"), proposal(3, "Rejected"), proposal(4, "Applied", { appliedId: "S-4" }), proposal(5, "Stale"), proposal(6, "Refused", { reason: "note_required" })],
  }
  ui.render(null, root)
  root = mount()
  await until(() => /Writing…/.test(root.textContent))
  assert.equal(root.textContent.includes("Suggested"), false)
  assert.match(root.textContent, /Writing…/)
  assert.match(root.textContent, /Cancel/)
  assert.equal(root.textContent.includes("Stop"), false)
  const confirm = root.querySelectorAll("button").filter((node) => node.textContent === "Confirm")
  assert.equal(confirm.length, 1)
  confirm[0]!.click()
  await flush()
  assert.equal(posts.filter((row) => row.path === "/api/action").length, 1)
  assert.equal(posts[0]!.body.proposalId, "p1")
  assert.equal(posts[0]!.body.via, "web")
  const expired = root.textContent
  assert.match(expired, /Ask again/)
  assert.equal(root.querySelectorAll("button").some((node) => node.textContent === "Confirm" && node.textContent.includes("Expired")), false)
  const six = [1, 2, 3, 4, 5, 6].map((n) => proposal(n, "Pending", { createdAt: at }))
  chat = { ...chat, messages: [user, { role: "assistant", text: "Six cards", at }], proposals: six }
  ui.render(null, root)
  root = mount()
  await until(() => /Limit reached: 6 proposals this turn/.test(root.textContent))
  assert.match(root.textContent, /Limit reached: 6 proposals this turn/)
  chatStatus = 502
  const live = root.querySelector("textarea") as Mini
  live.value = "keep me"
  for (const [type, list] of live.listeners) {
    if (type.toLowerCase() !== "input") continue
    const input = { type, target: live, currentTarget: live, preventDefault() {}, stopPropagation() {} }
    for (const fn of list) fn.call(live, input)
  }
  await flush()
  const send = root.querySelectorAll("button").find((node) => node.textContent === "Send")
  send?.click()
  await flush()
  assert.equal((root.querySelector("textarea") as Mini).value, "keep me")
  assert.match(root.textContent, /Board server offline/)
  } finally { ui.render(null, root) }
})

test("a proposal lists every step, including a fifth", async () => {
  ui.writeMode.value = true
  chatStatus = 200
  chat = {
    session: "primary", write: true,
    messages: [user, { role: "assistant", text: "here", at }],
    suggestions: [],
    proposals: [proposal(1, "Pending", { steps: ["one", "two", "three", "four", "five"] })],
  }
  const root = mount()
  try {
    await until(() => root.querySelectorAll("li").length === 5)
    const items = root.querySelectorAll("li").map((node) => node.textContent)
    assert.deepEqual(items, ["one", "two", "three", "four", "five"])
  } finally { ui.render(null, root) }
})

test("orchestrator turn phases, timeout, composer state, and chatTurnState", () => {
  assert.equal(chatTurnState([user]).status, "pending")
  assert.equal(chatTurnState([user, { role: "assistant", text: "Done", at }]).status, "idle")
  const failed = chatTurnState([user, { role: "system", text: "The primary turn failed: 429", at }])
  assert.equal(failed.status, "failed")
  assert.match(failed.error ?? "", /429/)
  const aged = chatTurnState([{ ...user, at: new Date(Date.parse(at) - FAIL_AFTER_MS - 1_000).toISOString() }])
  assert.equal(aged.status, "pending")
  assert.ok(aged.since && Date.now() - aged.since >= FAIL_AFTER_MS)

  const start = 1_000_000
  assert.equal(tickTurn({ is: "waiting", since: start }, start + 5_000).is, "waiting")
  assert.equal(tickTurn({ is: "waiting", since: start }, start + SLOW_AFTER_MS).is, "slow")
  const timedOut = tickTurn({ is: "slow", since: start }, start + FAIL_AFTER_MS)
  assert.equal(timedOut.is, "failed")
  if (timedOut.is === "failed") assert.match(timedOut.reason, /10 minutes/)

  assert.equal(elapsed(45_000), "45s")
  assert.equal(elapsed(185_000), "3 m 05 s")

  const locked = composerState({ draft: "Hello", turn: { is: "waiting", since: start }, health: "ready", canWrite: true, mac: true, showKeys: true })
  assert.equal(locked.locked, true)
  assert.equal(locked.canSend, false)
  const empty = composerState({ draft: "   ", turn: { is: "idle" }, health: "ready", canWrite: true, mac: true, showKeys: true })
  assert.equal(empty.canSend, false)
  const ready = composerState({ draft: "Hi", turn: { is: "failed", reason: "err", details: "" }, health: "ready", canWrite: true, mac: true, showKeys: true })
  assert.equal(ready.locked, false)
  assert.equal(ready.canSend, true)
  const long = composerState({ draft: "a".repeat(1800), turn: { is: "idle" }, health: "ready", canWrite: true, mac: true, showKeys: true })
  assert.equal(long.counter, "1,800 of 2,000")
  const afterAccept = composerState({ draft: "", turn: tickTurn({ is: "waiting", since: start }, start + 1_000), health: "ready", canWrite: true, mac: true, showKeys: true })
  assert.equal(afterAccept.locked, true)
  assert.match(afterAccept.hint, /Waiting/)
  const cancelled = composerState({ draft: "again", turn: { is: "cancelled", after: 12_000 }, health: "ready", canWrite: true, mac: true, showKeys: true })
  assert.equal(cancelled.locked, false)
  assert.equal(cancelled.canSend, true)
})

test("drawer timeout cancels server-side before unlock, and Retry awaits cancel", async () => {
  ui.writeMode.value = true
  chatStatus = 200
  deleteStatus = 200
  const old = new Date(Date.now() - FAIL_AFTER_MS - 5_000).toISOString()
  chat = {
    session: "primary", write: true,
    messages: [{ role: "user", text: "Stale waiting turn", at: old, id: "00000000000000ff", pending: true }],
    suggestions: [], proposals: [],
  }
  posts.length = 0
  deletes.length = 0
  const root = mount()
  try {
    await until(() => deletes.some((row) => row.path.includes("/api/inbox/00000000000000ff")))
    assert.equal(deletes.some((row) => row.path.includes("/api/inbox/00000000000000ff")), true)
    await until(() => /Cancelled by you|No reply after 10 minutes/.test(root.textContent) && /⌘Enter to send/.test(root.textContent))
    assert.match(root.textContent, /Cancelled by you|No reply after 10 minutes/)
    assert.equal(root.textContent.includes("Writing…"), false)
    assert.match(root.textContent, /⌘Enter to send/)
    const retry = root.querySelectorAll("button").find((node) => node.textContent === "Retry")
    assert.ok(retry, root.textContent.slice(0, 240))
    deletes.length = 0
    posts.length = 0
    chat = {
      ...chat,
      messages: [
        { role: "user", text: "Stale waiting turn", at: old, id: "00000000000000ff", pending: false },
        { role: "system", text: "Cancelled by you.", at: old },
      ],
    }
    ui.render(null, root)
    const again = mount()
    try {
      await until(() => /Retry/.test(again.textContent) && /⌘Enter to send/.test(again.textContent))
      again.querySelectorAll("button").find((node) => node.textContent === "Retry")?.click()
      await until(() => posts.some((row) => row.path === "/api/chat"))
      assert.equal(posts.some((row) => row.path === "/api/chat" && row.body.text === "Stale waiting turn"), true)
    } finally { ui.render(null, again) }
  } finally { ui.render(null, root) }
})

test("cancelQueued refuses non-2xx so Cancel surfaces failure", async () => {
  const { cancelQueued } = await import("../src/web/app/data.ts")
  deleteStatus = 500
  deletes.length = 0
  await assert.rejects(() => cancelQueued("00000000000000ee"))
  assert.equal(deletes.some((row) => row.path.includes("/api/inbox/00000000000000ee")), true)
  deleteStatus = 200
})

test("timeout Retry resends after cancel 404 when the turn is already settled", async () => {
  ui.writeMode.value = true
  chatStatus = 200
  deleteStatus = 404
  const old = new Date(Date.now() - FAIL_AFTER_MS - 5_000).toISOString()
  chat = {
    session: "primary", write: true,
    messages: [
      { role: "user", text: "Stale after server settle", at: old, id: "00000000000000f1", pending: false },
      { role: "system", text: "No reply after 10 minutes", at: old },
    ],
    suggestions: [], proposals: [],
  }
  posts.length = 0
  deletes.length = 0
  const root = mount()
  try {
    await until(() => /Retry/.test(root.textContent) && /⌘Enter to send/.test(root.textContent))
    root.querySelectorAll("button").find((node) => node.textContent === "Retry")?.click()
    await until(() => posts.some((row) => row.path === "/api/chat" && row.body.text === "Stale after server settle"))
    assert.equal(posts.some((row) => row.path === "/api/chat" && row.body.text === "Stale after server settle"), true)
    assert.equal(deletes.some((row) => row.path.includes("/api/inbox/00000000000000f1")), false)
  } finally {
    deleteStatus = 200
    ui.render(null, root)
  }
})

test("timeout Retry loads then resends when cancel rejects while still replying", async () => {
  ui.writeMode.value = true
  chatStatus = 200
  deleteStatus = 404
  const old = new Date(Date.now() - FAIL_AFTER_MS - 5_000).toISOString()
  chat = {
    session: "primary", write: true,
    messages: [{ role: "user", text: "Still pending locally", at: old, id: "00000000000000f2", pending: true }],
    suggestions: [], proposals: [],
  }
  posts.length = 0
  deletes.length = 0
  const root = mount()
  try {
    await until(() => deletes.length >= 1)
    deletes.length = 0
    posts.length = 0
    await until(() => /Retry/.test(root.textContent))
    chat = {
      ...chat,
      messages: [
        { role: "user", text: "Still pending locally", at: old, id: "00000000000000f2", pending: false },
        { role: "system", text: "No reply after 10 minutes", at: old },
      ],
    }
    root.querySelectorAll("button").find((node) => node.textContent === "Retry")?.click()
    await until(() => posts.some((row) => row.path === "/api/chat" && row.body.text === "Still pending locally"))
    assert.equal(posts.some((row) => row.path === "/api/chat" && row.body.text === "Still pending locally"), true)
  } finally {
    deleteStatus = 200
    ui.render(null, root)
  }
})

test("offline Retry resends a retained draft once connectivity returns", async () => {
  ui.writeMode.value = true
  chatStatus = 200
  chat = { session: "primary", write: true, messages: [], suggestions: [], proposals: [] }
  posts.length = 0
  const root = mount()
  try {
    await until(() => !!root.querySelector("textarea"))
    const box = root.querySelector("textarea") as Mini
    box.value = "keep the draft"
    for (const [type, list] of box.listeners) {
      if (type.toLowerCase() !== "input") continue
      const input = { type, target: box, currentTarget: box, preventDefault() {}, stopPropagation() {} }
      for (const fn of list) fn.call(box, input)
    }
    await flush()
    chatStatus = 502
    root.querySelectorAll("button").find((node) => node.textContent === "Send")?.click()
    await until(() => /Board server offline/.test(root.textContent))
    await flush()
    assert.match(root.textContent, /Board server offline/)
    chatStatus = 200
    posts.length = 0
    root.querySelectorAll("button").find((node) => node.textContent === "Retry")?.click()
    await until(() => posts.some((row) => row.path === "/api/chat" && row.body.text === "keep the draft"))
    assert.equal(posts.some((row) => row.path === "/api/chat" && row.body.text === "keep the draft"), true)
  } finally { ui.render(null, root) }
})

test("timeout Retry does not force-send when cancel fails and server is still replying", async () => {
  ui.writeMode.value = true
  chatStatus = 200
  deleteStatus = 500
  const old = new Date(Date.now() - FAIL_AFTER_MS - 5_000).toISOString()
  chat = {
    session: "primary", write: true,
    messages: [{ role: "user", text: "Still live on server", at: old, id: "00000000000000f3", pending: true }],
    suggestions: [], proposals: [],
  }
  posts.length = 0
  deletes.length = 0
  const root = mount()
  try {
    await until(() => deletes.length >= 1)
    await until(() => /Retry/.test(root.textContent))
    deletes.length = 0
    posts.length = 0
    root.querySelectorAll("button").find((node) => node.textContent === "Retry")?.click()
    await until(() => deletes.length >= 1)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(posts.length, 0)
  } finally {
    deleteStatus = 200
    ui.render(null, root)
  }
})
