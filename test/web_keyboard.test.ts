import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { pageAssets } from "../src/web/generated.ts"
import {
  decideShortcut,
  jumpQuery,
  KEY_SCREENS,
  keyAction,
  nextListCursor,
  openListItem,
  paintListCursor,
  renderNeeds,
  searchLoadedLabel,
  selectDecide,
} from "../src/web/render.ts"
import { ACTION_TEXT, decideHint, helpTitle, noteRequired } from "../src/web/text.ts"

const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const css = pageAssets["/app.css"]!.body
const shell = pageAssets["/"]!.body
const text = readFileSync(new URL("../src/web/text.ts", import.meta.url), "utf8")

function cursorEl() {
  const attrs = new Map<string, string>()
  const classes = new Set<string>()
  let scrolled = 0
  return {
    attrs,
    classes,
    scrolled: () => scrolled,
    setAttribute(name: string, value: string) { attrs.set(name, value) },
    removeAttribute(name: string) { attrs.delete(name) },
    classList: {
      add(name: string) { classes.add(name) },
      remove(name: string) { classes.delete(name) },
    },
    scrollIntoView() { scrolled++ },
  }
}

const need = {
  id: "T-4",
  title: "Decide",
  kind: "task",
  ageSeconds: 240,
  summary: "First question?\n\nMore detail.",
  evidence: { check: "npm test" },
  commands: ["openboard approve T-4", "openboard reject T-4 --note \"…\""],
  gate: true,
  requeueable: false,
  seen: { phase: "awaiting_approval", step: "approve", pendingHash: "a".repeat(64) },
}

test("shortcut help sheet lists every key and is a real dialog", () => {
  assert.match(text, /helpTitle/)
  assert.equal(helpTitle, "Keyboard shortcuts")
  assert.match(shell, /id="help"/)
  assert.match(shell, /role="dialog"/)
  assert.match(shell, /j\s*\/\s*k|Move list cursor|list cursor/i)
  assert.match(shell, /Enter/)
  assert.match(shell, /Quick jump|\//)
  assert.match(shell, /\bN\b/)
  assert.match(shell, /1\s*[-–]\s*5|1 to 5/)
  assert.match(shell, /6\s*[-–]\s*8|6 to 8/)
  assert.match(shell, /\ba\b/i)
  assert.match(shell, /\br\b/i)
  assert.match(shell, /Cmd|Ctrl|⌘/)
  assert.match(shell, /\?/)
  assert.match(shell, /Esc/)
  assert.doesNotMatch(shell, /N: new\. Keys 1 to 8/)
})

test("keyAction maps list cursor, open, search, decide, N, 1-8, ?, and Esc", () => {
  assert.deepEqual(keyAction("n", { typing: false, modalOpen: false }), { compose: true })
  assert.deepEqual(keyAction("N", { typing: false, modalOpen: false }), { compose: true })
  assert.deepEqual(keyAction("?", { typing: false, modalOpen: false }), { help: true })
  assert.deepEqual(keyAction("Escape", { typing: false, modalOpen: false }), { close: true })
  assert.deepEqual(keyAction("j", { typing: false, modalOpen: false }), { move: 1 })
  assert.deepEqual(keyAction("k", { typing: false, modalOpen: false }), { move: -1 })
  assert.deepEqual(keyAction("Enter", { typing: false, modalOpen: false }), { open: true })
  assert.deepEqual(keyAction("/", { typing: false, modalOpen: false }), { search: true })
  assert.deepEqual(keyAction("a", { typing: false, modalOpen: false }), { decide: "approve" })
  assert.deepEqual(keyAction("r", { typing: false, modalOpen: false }), { decide: "reject" })
  assert.deepEqual(
    [...KEY_SCREENS],
    ["needs", "board", "agents", "activity", "stats", "failures", "roadmap", "release"],
  )
  for (let i = 0; i < KEY_SCREENS.length; i++) {
    assert.deepEqual(
      keyAction(String(i + 1), { typing: false, modalOpen: false }),
      { screen: KEY_SCREENS[i] },
    )
  }
})

test("keyAction does nothing while typing or (except Esc) while a modal is open", () => {
  for (const key of ["n", "N", "?", "1", "8", "j", "k", "Enter", "/", "a", "r"]) {
    assert.equal(keyAction(key, { typing: true, modalOpen: false }), null)
    assert.equal(keyAction(key, { typing: false, modalOpen: true }), null)
  }
  assert.deepEqual(keyAction("Escape", { typing: true, modalOpen: false }), { close: true })
  assert.deepEqual(keyAction("Escape", { typing: false, modalOpen: true }), { close: true })
})

test("list cursor j/k paints aria-current, Enter opens, and a/r only select decide", () => {
  const down = keyAction("j", { typing: false, modalOpen: false })
  const up = keyAction("k", { typing: false, modalOpen: false })
  assert.ok(down && "move" in down)
  assert.ok(up && "move" in up)
  assert.equal(nextListCursor(3, -1, down.move), 0)
  assert.equal(nextListCursor(3, 0, down.move), 1)
  assert.equal(nextListCursor(3, 2, down.move), 2)
  assert.equal(nextListCursor(3, -1, up.move), 2)
  assert.equal(nextListCursor(0, -1, 1), -1)
  const a = cursorEl()
  const b = cursorEl()
  const cursor = nextListCursor(2, -1, 1)
  paintListCursor([a, b], cursor)
  assert.equal(a.attrs.get("aria-current"), "true")
  assert.equal(a.classes.has("is-cursor"), true)
  assert.equal(a.scrolled(), 1)
  assert.equal(b.attrs.get("aria-current"), undefined)
  assert.equal(b.classes.has("is-cursor"), false)
  paintListCursor([a, b], nextListCursor(2, cursor, 1))
  assert.equal(a.attrs.get("aria-current"), undefined)
  assert.equal(b.attrs.get("aria-current"), "true")
  assert.equal(b.scrolled(), 1)
  const opened: string[] = []
  openListItem({
    querySelector(sel: string) {
      if (sel === "[data-id]") return { click() { opened.push("card") } }
      return null
    },
  })
  assert.deepEqual(opened, ["card"])
  assert.deepEqual(keyAction("Enter", { typing: false, modalOpen: false }), { open: true })
  const focused: string[] = []
  const clicks: string[] = []
  const approve = { checked: false, dispatchEvent() { return true } }
  const reject = { checked: false, dispatchEvent() { return true } }
  const form = {
    querySelector(sel: string) {
      if (sel.includes('value="approve"')) return approve
      if (sel.includes('value="reject"')) return reject
      if (sel.includes("textarea[data-note]")) return { focus() { focused.push("note") } }
      if (sel.includes("data-act")) return { click() { clicks.push("submit") } }
      return null
    },
  }
  assert.deepEqual(keyAction("a", { typing: false, modalOpen: false }), { decide: "approve" })
  selectDecide(form, "approve")
  assert.equal(approve.checked, true)
  assert.deepEqual(focused, ["note"])
  assert.deepEqual(clicks, [])
  assert.deepEqual(keyAction("r", { typing: false, modalOpen: false }), { decide: "reject" })
  selectDecide(form, "reject")
  assert.equal(reject.checked, true)
  assert.deepEqual(focused, ["note", "note"])
  assert.deepEqual(clicks, [])
  assert.match(client, /paintListCursor|nextListCursor/)
  assert.match(client, /selectDecide|openListItem/)
  assert.match(client, /metaKey \|\| event\.ctrlKey/)
})

test("Note Cmd/Ctrl+Enter runs only the selected segmented action", () => {
  const html = renderNeeds({ items: [need] }, true)
  assert.match(html, /name="decide-action-T-4"/)
  assert.match(client, /decideShortcut/)
  assert.match(client, /metaKey \|\| event\.ctrlKey/)
  assert.deepEqual(decideShortcut(null, ""), { kind: "hint" })
  assert.deepEqual(decideShortcut("", "note"), { kind: "hint" })
  assert.deepEqual(decideShortcut("reject", ""), { kind: "error", error: noteRequired })
  assert.deepEqual(decideShortcut("reject", "   "), { kind: "error", error: noteRequired })
  assert.deepEqual(decideShortcut("approve", ""), { kind: "action", action: "approve" })
  assert.deepEqual(decideShortcut("requeue", ""), { kind: "action", action: "requeue" })
  assert.deepEqual(decideShortcut("reject", "fix it"), { kind: "action", action: "reject" })
  assert.match(html, new RegExp(decideHint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
})

test("visible focus ring is 2px accent with 2px offset", () => {
  assert.match(css, /:focus-visible/)
  assert.match(css, /outline[^;]*2px/)
  assert.match(css, /outline-offset:\s*2px/)
})

test("multiline summary keeps newlines and never emits replacement char", () => {
  const html = renderNeeds({ items: [need] }, true)
  assert.match(html, /First question\?/)
  assert.match(html, /More detail\./)
  assert.match(html, /\n\n/)
  assert.match(html, /Show more/)
  assert.equal(html.includes("\uFFFD"), false)
  assert.match(css, /white-space:\s*pre-wrap|pre-line/)
})

test("reject without note stays client-side with noteRequired copy", () => {
  assert.equal(noteRequired, "Add a note so the next agent knows what to change.")
  assert.match(client, /note_required/)
  assert.match(client, /aria-invalid/)
  const html = renderNeeds({ items: [need] }, true)
  assert.match(html, /data-act="reject"|value="reject"/)
  assert.match(html, new RegExp(ACTION_TEXT.reject))
})

test("quick-jump overlay searches loaded items and is accessible", () => {
  assert.equal(searchLoadedLabel(3), "Searching 3 loaded items")
  assert.match(shell, /id="jump"/)
  assert.match(shell, /role="dialog"/)
  assert.match(shell, /role="listbox"|aria-controls/)
  assert.match(client, /jumpQuery|searchLoadedLabel/)
  assert.match(client, /aria-selected/)
  const items = [
    { id: "T-1", title: "Bound retries", actor: "builder" },
    { id: "S-2", title: "Spec row", actor: "You" },
    { id: "T-9", title: "Other", actor: "reviewer" },
  ]
  assert.deepEqual(jumpQuery(items, "bound").map((item) => item.id), ["T-1"])
  assert.deepEqual(jumpQuery(items, "you").map((item) => item.id), ["S-2"])
  assert.deepEqual(jumpQuery(items, "t-9").map((item) => item.id), ["T-9"])
  assert.equal(jumpQuery(items, "").length, 3)
})
