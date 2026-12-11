import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { ago, formatUtc, schemeFromHash } from "../src/web/text.ts"
import { renderActivity, renderAgents, renderApp, renderBoard, renderFailures, renderNeeds, renderRecord, renderRelease, renderRoadmap, SCREENS } from "../src/web/render.ts"

const css = readFileSync(new URL("../src/web/app.css", import.meta.url), "utf8")
const render = readFileSync(new URL("../src/web/render.ts", import.meta.url), "utf8")
const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const text = readFileSync(new URL("../src/web/text.ts", import.meta.url), "utf8")
const server = readFileSync(new URL("../src/web/server.ts", import.meta.url), "utf8")

const FRENCH = ["il y a", "Afficher", "Pour répondre", "Tâches", "Reconnexion", "Aucun", "Retour", "Copier", "Rien ne", "jeton", "Tous", "attend", "en attente", "depuis", "chez"]
const ACCENT = /[ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝàáâãäåæçèéêëìíîïðñòóôõöøùúûüýÿŒœ]/

test("relative times are English and absolute titles say UTC", () => {
  assert.equal(ago(0), "just now")
  assert.equal(ago(4 * 60), "4 min ago")
  assert.equal(ago(2 * 3600), "2 h ago")
  assert.equal(ago(3 * 86400), "3 d ago")
  assert.equal(formatUtc(Date.parse("2026-12-10T16:20:45.000Z")), "2026-12-10 16:20 UTC")
  const html = renderActivity({ events: [{ ts: "2026-12-10T16:20:45.000Z", actor: "builder", verb: "filed", record: "T-1", detail: "ok" }] }, Date.parse("2026-12-10T16:20:45.000Z"))
  assert.match(html, /title="2026-12-10 16:20 UTC"/)
  assert.match(html, /just now/)
})

test("one text module owns visible copy, and rendered screens stay in English", () => {
  for (const source of [text, render, client]) {
    for (const word of FRENCH) assert.equal(source.includes(word), false, word)
    assert.equal(ACCENT.test(source), false)
  }
  const title = "Café déjà"
  const views = {
    needs: { items: [{ id: "T-1", title, reply: "openboard approve T-1", summary: title, ageSeconds: 240, kind: "task", evidence: { check: "npm test" } }] },
    board: { kind: "task", counts: { task: 1 }, columns: [{ id: "done", cards: [] }, { id: "queued", cards: [{ id: "T-1", title, ageSeconds: 90 }] }] },
    agents: { roles: [{ role: "builder", state: { kind: "running", detail: title }, model: "m" }] },
    failures: { events: [{ message: title, role: "builder", causeKind: "x", record: "T-1" }] },
    roadmap: { nodes: [{ id: "P-1", title, counts: { done: 1, open: 1 }, children: [] }] },
    release: { releases: [{ id: "R-1", title, blockers: [], checklist: [{ step: "ship", state: "done" }], ships: [] }] },
    activity: { events: [{ ts: "2026-12-10T16:20:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: title }] },
  }
  for (const name of SCREENS) {
    const html = renderApp({ views, journal: "live" }, name, Date.parse("2026-12-10T16:24:00.000Z")).split(title).join("")
    for (const word of FRENCH) assert.equal(html.includes(word), false, `${name} ${word}`)
    assert.equal(ACCENT.test(html), false, name)
  }
  const blocked = renderBoard({
    kind: "task",
    columns: [{ id: "queued", cards: [{ id: "T-1", title: "One", openDependsOn: ["T-9"] }] }],
  })
  assert.match(blocked, /waits for T-9/)
  assert.doesNotMatch(blocked, /attend/)
  assert.match(renderNeeds(views.needs), /Reply/)
  assert.match(renderNeeds(views.needs), /This page is read-only\. Run this in your terminal or in opencode:/)
  assert.doesNotMatch(renderNeeds(views.needs), /Read only\./)
  const record = renderRecord({ id: "T-1", title, reply: "openboard approve T-1", history: [{ ts: "2026-12-10T16:20:00.000Z", event: "filed" }] })
  assert.match(record, /Reply/)
  assert.match(record, /2026-12-10 16:20 UTC/)
})

test("render and client templates do not carry literal labels", () => {
  // Exceptions: board-field prefix, commands, and state keys. Visible sentences live in text.ts.
  const allow = /^(?:waiting on |openboard status|openboard web|journal stopped|token missing|reconnecting|live|all|task|off|running|waiting|suspended|done|hidden|open|true|false|page|status|polite|button|img)$/
  const literals = [...`${render}\n${client}`.matchAll(/>([A-Za-z][^<${`]{2,})</g)].map((match) => match[1]!.trim())
  const leaked = literals.filter((line) => !allow.test(line))
  assert.deepEqual(leaked, [])
  assert.match(client, /textContent = showMore/)
  assert.match(client, /textContent = missingTokenText/)
})

test("the phone bar has five entries and More holds the other three", () => {
  const html = renderApp({ views: { needs: { items: [{ id: "T-1" }] } } }, "roadmap")
  const nav = html.slice(html.indexOf("<nav"), html.indexOf("</nav>") + 6)
  assert.deepEqual([...nav.matchAll(/data-screen="([^"]+)"/g)].map((match) => match[1]), ["needs", "board", "agents", "activity", "failures", "roadmap", "release"])
  const more = nav.slice(nav.indexOf("<details"), nav.indexOf("</details>"))
  assert.equal(more.match(/data-screen=/g)?.length, 3)
  assert.match(more, /<summary[^>]*aria-current="page"/)
  assert.match(more, />More</)
  assert.equal(nav.slice(0, nav.indexOf("<details")).match(/<button/g)?.length, 4)
  assert.doesNotMatch(css, /nav[^{]*\{[^}]*overflow-x:\s*auto/)
  assert.match(css, /#content\s*\{[^}]*max-width:\s*72rem/)
})

test("scheme in the fragment is ignored unless debug=layout", () => {
  assert.equal(schemeFromHash("#scheme=dark"), "")
  assert.equal(schemeFromHash("#token=abc&scheme=light"), "")
  assert.equal(schemeFromHash("#debug=layout&scheme=dark"), "dark")
  assert.equal(schemeFromHash("#debug=layout&scheme=light"), "light")
  assert.equal(schemeFromHash("#debug=layout&scheme=nope"), "")
  assert.match(css, /html\[data-scheme="light"\]/)
  assert.match(css, /html\[data-scheme="dark"\]/)
  assert.match(client, /schemeFromHash/)
})

test("spacing outside the token block uses space variables", () => {
  // Exceptions: none. Touch size (44px) and 1px borders are not padding, margin, gap, or insets.
  const spaced = css.replace(/\/\*[\s\S]*?\*\//g, "")
  const decls = [...spaced.matchAll(/(?:^|[;{}])\s*((?:padding|margin|gap|top|right|bottom|left)(?:-(?:top|right|bottom|left))?)\s*:\s*([^;}{]+)/g)]
  const raw = decls.filter((match) => /\d+px/.test(match[2]!) && !match[2]!.includes("var(--space-"))
  assert.deepEqual(raw.map((match) => `${match[1]}: ${match[2]!.trim()}`), [])
})

test("page assets are looked up with Object.hasOwn", () => {
  assert.match(server, /Object\.hasOwn\(pageAssets,\s*path\)/)
})

test("hostile titles stay escaped on every screen", () => {
  const title = `<img src=x onerror=alert(1)>${"A".repeat(80)}`
  const views = {
    needs: { items: [{ id: "T-1", title, reply: "openboard status" }] },
    board: { kind: "task", columns: [{ id: "queued", cards: [{ id: "T-1", title }] }] },
    agents: { roles: [{ role: "builder", state: { kind: "off", detail: title } }] },
    failures: { events: [{ message: title, role: "builder", causeKind: "x", record: "T-1" }] },
    roadmap: { nodes: [{ id: "P-1", title, counts: { done: 0 }, children: [] }] },
    release: { releases: [{ id: "R-1", title, blockers: [], checklist: [], ships: [] }] },
    activity: { events: [{ ts: "2026-12-10T00:00:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: title }] },
  }
  for (const name of SCREENS) assert.doesNotMatch(renderApp({ views }, name), /<img|<script/)
  void renderBoard
  void renderFailures
  void renderRoadmap
  void renderRelease
  void renderAgents
})
