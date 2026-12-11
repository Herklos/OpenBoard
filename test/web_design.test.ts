import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { doctorBuild, staleWarning, warnIfStale } from "../src/stamp.ts"
import { STATE_TEXT, esc, kindLabel, mergeBoardColumns, renderActivity, renderAgents, renderApp, renderBanner, renderBoard, renderFailures, renderNeeds, renderRecord, renderRelease, renderRoadmap, SCREENS } from "../src/web/render.ts"

const css = readFileSync(new URL("../src/web/app.css", import.meta.url), "utf8")
const shell = readFileSync(new URL("../scripts/build.mjs", import.meta.url), "utf8")

test("a card keeps the title and the meta in separate elements", () => {
  const title = "A".repeat(300)
  const html = renderBoard({
    kind: "task",
    counts: { task: 1 },
    columns: [{ id: "queued", cards: [{ id: "T-1", title, step: "1/2", role: "builder", openDependsOn: ["T-9"], blocked: "waiting on T-9" }] }],
  })
  assert.match(html, /class="title"/)
  assert.match(html, /class="meta"/)
  assert.doesNotMatch(html, /class="title"[^>]*>[^<]*1\/2/)
  assert.doesNotMatch(html, /<\/h3>\s*builder/)
  assert.match(html, new RegExp(`title="${title}"`))
  assert.match(css, /-webkit-line-clamp:\s*2/)
  assert.match(html, /waits for T-9/)
})

test("an openable card contains a focusable control and no positive tabindex", () => {
  const samples = [
    renderNeeds({ items: [{ id: "T-1", title: "Wait", reply: "openboard status" }] }),
    renderBoard({
      kind: "task",
      counts: { task: 1 },
      columns: [{ id: "queued", cards: [{ id: "T-1", title: "One", openDependsOn: ["T-9"] }] }],
    }),
    renderFailures({
      events: [{ ts: "2026-01-01T00:00:00.000Z", message: "boom", role: "builder", causeKind: "x", record: "T-1" }],
      records: [{ id: "T-2", title: "Bad", reason: "broken" }],
    }),
    renderRelease({ releases: [{ id: "R-1", title: "0.1", blockers: [], checklist: [], ships: [] }] }),
    renderActivity({ events: [{ ts: "2026-01-01T00:00:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: "ok" }] }),
  ]
  const opener = /<button\b[^>]*\bclass="card-open"[^>]*\bdata-id="[^"]+"|<a\b[^>]*\bhref="[^"]+"[^>]*\bdata-id="[^"]+"/
  for (const html of samples) {
    assert.doesNotMatch(html, /tabindex="[1-9]/)
    const articles = html.match(/<article\b[^>]*\bclass="card[\s\S]*?<\/article>/g) ?? []
    assert.ok(articles.length > 0)
    for (const article of articles) {
      assert.match(article, opener)
      assert.match(article, /<(?:button|a)\b[^>]*\bdata-id="[^"]+"/)
      assert.doesNotMatch(article, /<article\b[^>]*\bdata-id=/)
    }
  }
  assert.match(css, /\.card-open::after\s*\{[^}]*position:\s*absolute/)
  assert.match(css, /\.card:focus-within|\.card-open:focus-visible/)
  assert.match(css, /button[^{]*\{[^}]*min-height:\s*44px/)
})

test("filters use readable labels and counts", () => {
  const html = renderBoard({
    kind: "task",
    counts: { task: 6, spec_row: 1, weird_kind: 2 },
    columns: [{ id: "queued", cards: [] }],
  })
  assert.match(html, /Tasks[\s\S]{0,80}6/)
  assert.match(html, /Spec rows[\s\S]{0,80}1/)
  assert.equal(kindLabel("weird_kind"), "Weird kind")
  assert.match(html, /Weird kind[\s\S]{0,40}2/)
  assert.equal(html.includes("spec_row"), false)
  assert.equal(html.includes(">task<"), false)
  assert.match(html, /All[\s\S]{0,40}9/)
  assert.equal(html.includes("Epics"), false)
  assert.match(html, /Tasks/)
})

test("All is the sum of kinds already loaded, concatenated per column", () => {
  const task = { columns: [{ id: "queued", cards: [{ id: "T-1", title: "Task one" }] }, { id: "done", cards: [] }] }
  const bug = { columns: [{ id: "queued", cards: [] }, { id: "done", cards: [] }] }
  const spec = { columns: [{ id: "queued", cards: [{ id: "S-1", title: "Spec one" }], truncated: true }, { id: "done", cards: [{ id: "S-2", title: "Spec done" }] }] }
  const merged = mergeBoardColumns([task, bug, spec])
  assert.deepEqual(merged.columns.map((column) => column.id), ["queued", "done"])
  assert.deepEqual(merged.columns[0]?.cards.map((card) => card.id), ["T-1", "S-1"])
  assert.equal(merged.columns[0]?.truncated, true)
  assert.deepEqual(mergeBoardColumns([task, bug, spec]), merged)
  const html = renderBoard({ ...merged, kind: "all", counts: { task: 1, spec_row: 2, bug: 0 } })
  assert.match(html, /All[\s\S]{0,40}3/)
  assert.match(html, /data-kind="a"[^>]*aria-pressed="true"/)
  const queued = html.slice(html.indexOf("is-queued"), html.indexOf("is-done"))
  assert.match(queued, /T-1/)
  assert.match(queued, /S-1/)
  assert.match(queued, /truncated/)
})

test("renderBoard is pure across calls", () => {
  const first = { kind: "task", counts: { task: 1, weird_kind: 2 }, columns: [{ id: "queued", cards: [{ id: "T-1", title: "A" }] }] }
  const once = renderBoard(first)
  assert.equal(renderBoard(first), once)
  const other = renderBoard({ kind: "spec_row", counts: { spec_row: 1 }, columns: [{ id: "queued", cards: [{ id: "S-9", title: "B" }] }] })
  assert.match(other, /Spec rows/)
  assert.equal(renderBoard(first), once)
  const source = readFileSync(new URL("../src/web/render.ts", import.meta.url), "utf8")
  assert.equal(source.includes("extraKinds"), false)
})

test("empty states are sentences and empty columns stay compact", () => {
  const html = renderBoard({ kind: "task", counts: { task: 0 }, columns: [{ id: "done", cards: [] }, { id: "queued", cards: [{ id: "T-1", title: "One", role: "builder", step: "1/2" }] }] })
  assert.doesNotMatch(html, /\(none\)/)
  assert.match(html, /col-empty/)
  assert.match(html, /class="n">0</)
  const emptyCol = html.match(/<details class="col col-empty[\s\S]*?<\/summary>/)?.[0] ?? ""
  assert.equal(emptyCol.split("✓").length - 1, 1)
  assert.doesNotMatch(html, /col-empty[\s\S]*?<ul/)
  const phrases: Record<(typeof SCREENS)[number], string> = {
    needs: "Nothing is waiting on you. The agents are working on their own.",
    board: "No cards on this board.",
    agents: "No roles configured.",
    failures: "No failures recorded.",
    roadmap: "No phases on the roadmap.",
    release: "No release in progress.",
    activity: "No events yet.",
  }
  for (const name of SCREENS) {
    const drawn = renderApp({ views: { [name]: name === "board" ? { columns: [] } : {} }, journal: "stopped" }, name)
    assert.match(drawn, /class="empty"/)
    assert.ok(drawn.includes(esc(phrases[name])), name)
  }
})

test("the status banner keeps a compact command row", () => {
  assert.match(css, /\.banner \.copy,[^{]*\{[^}]*display:\s*inline-flex/)
  assert.match(css, /\.banner\.is-stopped,\s*\.banner\.is-missing \{[^}]*border-radius:\s*var\(--r-control\)/)
  assert.doesNotMatch(css, /\.banner\.is-stopped,\s*\.banner\.is-missing \{[^}]*999px/)
})

test("evidence entries and the actions row stay visually separated", () => {
  assert.match(css, /\.evidence \.dot \+ \.bit \{[^}]*margin-left/)
  assert.match(css, /\.actions \.ghost \{[^}]*border-color/)
})

test("the status banner explains each state and names a command", () => {
  for (const state of ["live", "reconnecting", "journal stopped", "token missing"]) {
    const html = renderBanner(state, "2 h 10")
    assert.match(html, /role="status"/)
    assert.match(html, /aria-live="polite"/)
    assert.match(STATE_TEXT[state]!.text, /\S/)
    if (state === "journal stopped") assert.equal(STATE_TEXT[state]!.command, "openboard status")
    if (state === "token missing") assert.equal(STATE_TEXT[state]!.command, "openboard web")
    if (STATE_TEXT[state]!.command) assert.match(html, new RegExp(STATE_TEXT[state]!.command.replace(" ", "\\s")))
  }
})

function lin(channel: number): number {
  const x = channel / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}
function lum(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  const r = lin((n >> 16) & 255)
  const g = lin((n >> 8) & 255)
  const b = lin(n & 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function ratio(a: string, b: string): number {
  const left = lum(a)
  const right = lum(b)
  const hi = Math.max(left, right)
  const lo = Math.min(left, right)
  return (hi + 0.05) / (lo + 0.05)
}

test("declared text and control colors meet WCAG contrast", () => {
  const blocks = [...css.matchAll(/(?:html\[data-scheme="(?:dark|light)"\]|:root(?::not\(\[data-scheme\]\))?)\s*\{([^}]+)\}/g)].map((match) => match[1] ?? "").filter((body) => body.includes("--text-fg"))
  assert.equal(blocks.length, 4)
  const sets = blocks.map((body) => {
    const vars: Record<string, string> = {}
    for (const match of body.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)) vars[match[1]!] = match[2]!
    return vars
  })
  const keys = Object.keys(sets[0]!).filter((name) => name.endsWith("-fg")).sort()
  assert.deepEqual(Object.keys(sets[1]!).filter((name) => name.endsWith("-fg")).sort(), keys)
  for (const vars of sets) {
    for (const name of keys) {
      const bg = vars[name.slice(0, -3) + "-bg"]
      assert.ok(bg, name)
      const min = /^(control|focus|line)/.test(name) ? 3 : 4.5
      const score = ratio(vars[name]!, bg)
      assert.ok(score >= min, `${name} ${vars[name]} on ${bg} = ${score.toFixed(2)}`)
    }
    assert.ok(ratio(vars["needs-fg"]!, vars["needs-bg"]!) >= 4.5)
    assert.ok(ratio(vars["needs-card-fg"]!, vars["needs-card-bg"]!) >= 4.5)
    for (const [fg, bg, min] of [
      ["queued-fg", "queued-bg", 4.5],
      ["focus-fg", "focus-bg", 4.5],
      ["invert-fg", "invert-bg", 4.5],
      ["held-fg", "held-bg", 4.5],
    ] as const) {
      assert.ok(ratio(vars[fg]!, vars[bg]!) >= min, `${fg} on ${bg}`)
    }
    for (const name of ["queued", "progress", "review", "needs", "done", "held", "failed"]) {
      assert.ok(ratio(vars[`${name}-fg`]!, vars["text-bg"]!) >= 4.5, `${name} pill on card`)
      assert.ok(ratio(vars[`${name}-fg`]!, vars["needs-card-bg"]!) >= 4.5, `${name} pill on needs card`)
    }
  }
  assert.match(css, /button:hover[\s\S]*var\(--queued-bg\)/)
  assert.match(css, /button:focus-visible[\s\S]*var\(--focus-bg\)/)
  assert.match(css, /button:active[\s\S]*var\(--invert-bg\)/)
  assert.match(css, /button:disabled[\s\S]*var\(--held-bg\)/)
  assert.match(css, /\.card\.is-needs_you\s*\{[^}]*background:\s*var\(--needs-card-bg\)/)
  assert.match(css, /\.card\.is-needs_you\s*\{[^}]*color:\s*var\(--needs-card-fg\)/)
  assert.doesNotMatch(css, /\.card\.is-needs_you\s*\{[^}]*#(?:fffbeb|3a2a16)/)
})

test("touch targets and phone text are sized in CSS", () => {
  assert.match(css, /nav button, \.chip, button, summary \{[^}]*min-height:\s*44px;[^}]*min-width:\s*44px;/)
  assert.match(css, /@media \(max-width: 720px\) \{[\s\S]*font-size:\s*16px;/)
})

test("reduced motion removes animation and transitions", () => {
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\) \{[\s\S]*animation:\s*none[\s\S]*transition:\s*none/)
})

test("render functions stay stable for one model and one now", () => {
  const now = 1_700_000_000_000
  const views = {
    agents: { roles: [{ role: "builder", state: { kind: "off", detail: "idle" }, model: "m", lastExit: { ts: "2026-01-01T00:00:00.000Z" } }] },
    activity: { events: [{ ts: "2026-01-01T00:00:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: "ok" }] },
  }
  assert.equal(renderAgents(views.agents, now), renderAgents(views.agents, now))
  assert.equal(renderActivity(views.activity, now), renderActivity(views.activity, now))
  const source = readFileSync(new URL("../src/web/render.ts", import.meta.url), "utf8")
  assert.equal(source.includes("Date.now"), false)
})

test("failures list the newest event first", () => {
  const html = renderFailures({
    events: [
      { ts: "2020-01-01T00:00:00.000Z", message: "old cause", role: "builder", causeKind: "x", record: "T-1" },
      { ts: "2026-06-01T00:00:00.000Z", message: "new cause", role: "builder", causeKind: "x", record: "T-2" },
    ],
  })
  assert.ok(html.indexOf("new cause") < html.indexOf("old cause"))
})

test("card titles do not sit above a higher heading", () => {
  const needs = renderNeeds({ items: [{ id: "T-1", title: "Wait", reply: "openboard status", summary: "s", evidence: { check: "npm test", exit_code: 0 } }] })
  const failures = renderFailures({ events: [{ ts: "2026-01-01T00:00:00.000Z", message: "boom", role: "builder", causeKind: "x" }] })
  const release = renderRelease({ releases: [{ id: "R-1", title: "0.1", blockers: [{ id: "T-1", why: "open" }], checklist: [], ships: [] }] })
  for (const html of [needs, failures, release]) assert.doesNotMatch(html, /<h3[\s\S]*<h2/)
  assert.match(needs, /check : npm test/)
  assert.match(needs, /exit code : 0/)
  assert.doesNotMatch(needs, /\{&quot;check&quot;/)
})

test("a phone board opens only Needs you", () => {
  const html = renderBoard({
    kind: "task",
    counts: { task: 2 },
    columns: [
      { id: "queued", cards: [{ id: "T-2", title: "Later" }] },
      { id: "needs_you", cards: [{ id: "T-1", title: "Now" }] },
    ],
  })
  assert.match(html, /is-needs_you" open/)
  assert.doesNotMatch(html, /is-queued" open/)
})

test("each screen has one heading, a labelled nav, the current tab and the needs count", () => {
  const html = renderApp({ views: { needs: { items: [{ id: "T-1", title: "Wait", reply: "openboard status" }] } }, journal: "stopped" }, "needs")
  assert.equal(html.match(/<h1>/g)?.length, 1)
  assert.match(html, /<nav aria-label=/)
  assert.match(html, /aria-current="page"/)
  assert.match(html, /class="badge"/)
  assert.match(shell, /class="skip" href="#content"/)
  assert.match(shell, /\$\{skipLabel\}/)
  assert.match(readFileSync(new URL("../src/web/text.ts", import.meta.url), "utf8"), /Skip to content/)
})

test("hostile titles stay escaped, bounded and free of control characters", () => {
  const samples = [`<img src=x onerror=alert(1)>`, `</script><script>`, "A".repeat(10000), "ok\u0000no"]
  for (const title of samples) {
    const views = {
      needs: { items: [{ id: "T-1", title, reply: "openboard status", summary: title }] },
      board: { kind: "task", columns: [{ id: "queued", cards: [{ id: "T-1", title }] }] },
      agents: { roles: [{ role: "builder", state: { kind: "running", detail: title }, model: "m" }] },
      failures: { events: [{ message: title, role: "builder", causeKind: "x", record: "T-1" }] },
      roadmap: { nodes: [{ id: "P-1", title, counts: { done: 1, open: 1 }, children: [] }] },
      release: { releases: [{ id: "R-1", title, blockers: [], checklist: [], ships: [] }] },
      activity: { events: [{ ts: "2026-12-10T00:00:00.000Z", actor: "builder", verb: "filed", record: "T-1", detail: title }] },
    }
    for (const name of SCREENS) {
      const html = renderApp({ views, journal: "stopped" }, name)
      assert.doesNotMatch(html, /<img|<script|\u0000/)
      assert.ok(html.length < 30000)
      assert.equal(html.includes("A".repeat(3000)), false)
    }
    assert.doesNotMatch(renderRecord({ id: "T-1", title, history: [] }), /<img|<script|\u0000/)
  }
})

test("the page shell and CSS stay inside the CSP", () => {
  const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
  for (const source of [css, shell, client]) {
    assert.doesNotMatch(source, /style\s*=/)
    assert.doesNotMatch(source, /<script(?![^>]*\ssrc=)/)
    assert.doesNotMatch(source, /\son[a-z]+=/i)
    assert.doesNotMatch(source, /@import|https?:/)
  }
})

test("a stale dist warns once, and a release tree does not", () => {
  const stale = mkdtempSync(join(tmpdir(), "ob-stale-"))
  mkdirSync(join(stale, "src", "web"), { recursive: true })
  mkdirSync(join(stale, "dist"))
  const cli = join(stale, "dist", "cli.js")
  const src = join(stale, "src", "web", "app.css")
  writeFileSync(cli, "")
  writeFileSync(src, "")
  const old = new Date("2020-01-01T00:00:00Z")
  const neu = new Date("2024-01-01T00:00:00Z")
  utimesSync(cli, old, old)
  utimesSync(src, neu, neu)
  const message = staleWarning(stale)
  assert.match(message ?? "", /warning: dist\/ is older than src\//)
  assert.match(message ?? "", /npm run build/)
  const lines: string[] = []
  warnIfStale(stale, { write: (chunk) => lines.push(chunk) })
  warnIfStale(stale, { write: (chunk) => lines.push(chunk) })
  assert.equal(lines.length, 1)
  const bare = mkdtempSync(join(tmpdir(), "ob-bare-"))
  assert.equal(staleWarning(bare), undefined)
  const stamp = readFileSync(new URL("../src/stamp.ts", import.meta.url), "utf8")
  const newest = stamp.slice(stamp.indexOf("function newestSource"), stamp.indexOf("export function staleWarning"))
  assert.equal(newest.includes("readFile"), false)
  assert.equal(newest.match(/walk\(srcDir\)/g)?.length, 1)
})

test("BUILD.json is written by the build and doctor reads it", () => {
  const out = mkdtempSync(join(tmpdir(), "ob-build-"))
  const run = spawnSync(process.execPath, ["scripts/build.mjs", out], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" })
  assert.equal(run.status, 0, run.stderr)
  const stamp = JSON.parse(readFileSync(join(out, "BUILD.json"), "utf8")) as { built_at: string; git_head: string; git_dirty: boolean; node: string }
  assert.match(stamp.built_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/)
  assert.ok(Math.abs(Date.now() - Date.parse(stamp.built_at)) < 120_000)
  assert.equal(typeof stamp.git_head, "string")
  assert.equal(stamp.git_head.includes("/"), false)
  assert.equal(typeof stamp.git_dirty, "boolean")
  assert.match(stamp.node, /^v\d+/)
  const root = mkdtempSync(join(tmpdir(), "ob-doc-"))
  mkdirSync(join(root, "dist"))
  writeFileSync(join(root, "dist", "cli.js"), "")
  writeFileSync(join(root, "dist", "BUILD.json"), JSON.stringify({ built_at: "2026-01-01T00:00:00.000Z", git_head: "abcdef1234567890", git_dirty: false, node: "v24.0.0" }))
  assert.equal(doctorBuild(root).detail, "built 2026-01-01T00:00:00.000Z, abcdef123456")
  writeFileSync(join(root, "dist", "BUILD.json"), JSON.stringify({ built_at: "2026-01-01T00:00:00.000Z", git_head: "abc", git_dirty: true, node: "v24.0.0" }))
  assert.equal(doctorBuild(root).detail, "built from a dirty tree")
  mkdirSync(join(root, "src"))
  writeFileSync(join(root, "src", "a.ts"), "")
  utimesSync(join(root, "dist", "cli.js"), new Date("2020-01-01"), new Date("2020-01-01"))
  utimesSync(join(root, "src", "a.ts"), new Date("2024-01-01"), new Date("2024-01-01"))
  assert.match(doctorBuild(root).detail, /dist\/ older than src\//)
  assert.equal(statSync(join(out, "BUILD.json")).isFile(), true)
})
