import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import {
  depositAtOf,
  isQueuedStalled,
  needsCounts,
  refreshRelativeLabels,
  relativeFromTs,
  rejectNoteError,
  rejectSubmission,
  renderActivity,
  renderApp,
  renderNeeds,
  renderToast,
} from "../src/web/render.ts"
import {
  ago,
  noteRequired,
  toastQueued,
  ACTION_TEXT,
} from "../src/web/text.ts"
import { pageAssets } from "../src/web/generated.ts"

const client = readFileSync(new URL("../src/web/client.ts", import.meta.url), "utf8")
const css = pageAssets["/app.css"]!.body
const text = readFileSync(new URL("../src/web/text.ts", import.meta.url), "utf8")

const need = {
  id: "T-4",
  title: "Decide",
  kind: "task",
  ageSeconds: 240,
  summary: "please",
  evidence: { check: "npm test" },
  commands: ["openboard approve T-4"],
  gate: true,
  requeueable: false,
  seen: { phase: "awaiting_approval", step: "approve", pendingHash: "a".repeat(64) },
}

const other = {
  id: "T-5",
  title: "Also decide",
  kind: "task",
  ageSeconds: 60,
  summary: "later",
  commands: ["openboard approve T-5"],
  gate: true,
  requeueable: false,
  seen: { phase: "awaiting_approval", step: "approve", pendingHash: "b".repeat(64) },
}

const overlayQueued = {
  writer: { alive: true as const, since: "2026-12-11T10:00:00.000Z" },
  items: [{
    requestId: "0123456789abcdef",
    action: "approve",
    targetId: "T-4",
    state: "queued" as const,
    ageMs: 12_000,
    seenHash8: "aaaaaaaa",
  }],
}

test("queued Needs me card keeps place, dims, and replaces actions with a status row", () => {
  const html = renderNeeds({ items: [need, other] }, true, overlayQueued, Date.parse("2026-12-11T12:00:12.000Z"))
  assert.match(html, /class="card is-needs_you is-queued is-open"/)
  assert.match(html, /Approve queued/)
  assert.match(html, /data-cancel="0123456789abcdef"/)
  assert.match(html, /Cancel/)
  assert.match(html, /class="spinner"/)
  assert.doesNotMatch(html.slice(html.indexOf("T-4"), html.indexOf("T-5")), /data-act="approve"/)
  assert.match(html, /data-act="approve"[^>]*data-target="T-5"|data-target="T-5"[^>]*data-act="approve"/)
  assert.match(css, /\.card\.is-queued[^{]*\{[^}]*opacity:\s*0\.78/)
})

test("stalled without a writer shows the no-server copy and openboard up", () => {
  const overlay = {
    writer: { alive: false as const },
    items: [{ ...overlayQueued.items[0]!, ageMs: 5_000 }],
  }
  const html = renderNeeds({ items: [need] }, true, overlay, Date.now())
  assert.match(html, /is-stalled/)
  assert.match(html, /no board server is running/)
  assert.match(html, /only if T-4 is unchanged/)
  assert.match(html, /data-copy="openboard up"|openboard up/)
})

test("stalled with a live writer and age over 30s shows taking longer", () => {
  const overlay = {
    writer: { alive: true as const, since: "2026-12-11T10:00:00.000Z" },
    items: [{ ...overlayQueued.items[0]!, ageMs: 45_000 }],
  }
  const html = renderNeeds({ items: [need] }, true, overlay, Date.now())
  assert.match(html, /is-stalled/)
  assert.match(html, /Taking longer than expected/)
  assert.match(html, /openboard up/)
})

test("refused overlay item keeps live buttons and shows a sticky alert banner", () => {
  const overlay = {
    writer: { alive: true as const },
    items: [{
      requestId: "fedcba9876543210",
      action: "approve",
      targetId: "T-4",
      state: "refused" as const,
      ageMs: 1_000,
      error: { code: "stale_approval", message: "too late" },
    }],
  }
  const html = renderNeeds({ items: [need] }, true, overlay, Date.now())
  assert.match(html, /class="refused"[^>]*role="alert"|role="alert"[^>]*class="refused"/)
  assert.match(html, /Not applied: too late/)
  assert.match(html, /data-act="approve"/)
  assert.doesNotMatch(html, /is-queued/)
})

test("queued wins over refused for the same target and counts agree", () => {
  const overlay = {
    writer: { alive: true as const },
    items: [
      {
        requestId: "0123456789abcdef",
        action: "approve",
        targetId: "T-4",
        state: "queued" as const,
        ageMs: 8_000,
      },
      {
        requestId: "fedcba9876543210",
        action: "approve",
        targetId: "T-4",
        state: "refused" as const,
        ageMs: 1_000,
        error: { code: "stale_approval", message: "too late" },
      },
    ],
  }
  const html = renderNeeds({ items: [need] }, true, overlay, Date.now())
  assert.match(html, /class="card is-needs_you is-queued is-open"/)
  assert.match(html, /Approve queued/)
  assert.match(html, /data-cancel="0123456789abcdef"/)
  assert.doesNotMatch(html, /Not applied: too late|data-act="approve"/)
  assert.deepEqual(needsCounts([need], overlay), { active: 0, queued: 1 })
})

test("isQueuedStalled follows deposit time as the clock advances", () => {
  const receivedAt = Date.parse("2026-12-11T12:00:10.000Z")
  const depositAt = depositAtOf(10_000, receivedAt)
  assert.equal(depositAt, Date.parse("2026-12-11T12:00:00.000Z"))
  assert.equal(isQueuedStalled(depositAt, depositAt + 29_999, true), false)
  assert.equal(isQueuedStalled(depositAt, depositAt + 30_000, true), false)
  assert.equal(isQueuedStalled(depositAt, depositAt + 30_001, true), true)
  assert.equal(isQueuedStalled(depositAt, depositAt + 1_000, false), true)
})

test("dismissed refused requestId hides sticky banner while overlay still has that item", () => {
  const refusedItem = {
    requestId: "fedcba9876543210",
    action: "approve",
    targetId: "T-4",
    state: "refused" as const,
    ageMs: 1_000,
    error: { code: "stale_approval", message: "too late" },
  }
  const overlay = { writer: { alive: true as const }, items: [refusedItem] }
  const dismissed = new Set(["fedcba9876543210"])
  const hidden = renderNeeds({ items: [need] }, true, overlay, Date.now(), {}, dismissed)
  assert.doesNotMatch(hidden, /class="refused"|Not applied: too late/)
  assert.match(hidden, /data-act="approve"/)
  const other = renderNeeds(
    { items: [need] },
    true,
    { writer: { alive: true as const }, items: [{ ...refusedItem, requestId: "aaaaaaaaaaaaaaaa" }] },
    Date.now(),
    {},
    dismissed,
  )
  assert.match(other, /Not applied: too late/)
  assert.match(client, /dismissedRefused/)
})

test("stale_approval refused reason uses the review-again copy when passed as local refused", () => {
  const html = renderNeeds({ items: [need] }, true, { writer: { alive: true }, items: [] }, Date.now(), {
    "T-4": "T-4 changed since you looked. Review it again.",
  })
  assert.match(html, /Not applied: T-4 changed since you looked\. Review it again\./)
})

test("unreadable overlay items appear once at the top of Needs me", () => {
  const overlay = {
    writer: { alive: true as const },
    items: [
      { requestId: "", action: "", state: "unreadable" as const, ageMs: 0, file: "bad.json" },
      { requestId: "", action: "", state: "unreadable" as const, ageMs: 0, file: "worse.json" },
    ],
  }
  const html = renderNeeds({ items: [need] }, true, overlay, Date.now())
  assert.match(html, /Could not read bad\.json in \.board\/inbox\/\./)
  assert.match(html, /Could not read worse\.json in \.board\/inbox\/\./)
  assert.ok(html.indexOf("Could not read") < html.indexOf("T-4"))
})

test("nav badge and Needs me header exclude queued items and show a muted queued count", () => {
  const html = renderApp(
    { views: { needs: { items: [need, other] } } },
    "needs",
    Date.parse("2026-12-11T12:00:00.000Z"),
    true,
    overlayQueued,
  )
  assert.match(html, /class="badge">1</)
  assert.match(html, /Needs me/)
  assert.match(html, />1</)
  assert.match(html, /· 1 queued|1 queued/)
  assert.match(html, /Oldest waiting/)
  assert.doesNotMatch(html, /class="badge">2</)
  const needsNav = html.match(/data-screen="needs"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? ""
  assert.match(needsNav, /class="quiet"[^>]*>· 1 queued</)
  const onBoard = renderApp(
    { views: { needs: { items: [need, other] }, board: { columns: [] } } },
    "board",
    Date.parse("2026-12-11T12:00:00.000Z"),
    true,
    overlayQueued,
  )
  const boardNeedsNav = onBoard.match(/data-screen="needs"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? ""
  assert.match(boardNeedsNav, /class="quiet"[^>]*>· 1 queued</)
  assert.match(boardNeedsNav, /class="badge">1</)
})

test("Oldest waiting ignores queued cards", () => {
  const html = renderApp(
    { views: { needs: { items: [need, other] } } },
    "needs",
    Date.parse("2026-12-11T12:04:00.000Z"),
    true,
    overlayQueued,
  )
  const oldest = html.slice(html.indexOf("Oldest waiting"), html.indexOf("Oldest waiting") + 120)
  assert.match(oldest, /1 min ago|just now|60 s ago|1 min/)
  assert.doesNotMatch(oldest, /4 min ago/)
})

test("renderActivity draws newest first from ascending input", () => {
  const html = renderActivity({
    events: [
      { ts: "2026-12-10T10:00:00.000Z", actor: "a", verb: "filed", record: "T-1", detail: "old" },
      { ts: "2026-12-10T12:00:00.000Z", actor: "b", verb: "filed", record: "T-2", detail: "new" },
    ],
  }, Date.parse("2026-12-10T12:00:05.000Z"))
  assert.ok(html.indexOf("new") < html.indexOf("old"))
  assert.match(html, /data-ts="\d+"/)
})

test("activity groups by local calendar day across a midnight boundary", () => {
  const prev = process.env.TZ
  process.env.TZ = "UTC"
  try {
    const html = renderActivity({
      events: [
        { ts: "2026-12-10T23:30:00.000Z", actor: "a", verb: "filed", record: "T-1", detail: "before" },
        { ts: "2026-12-11T00:30:00.000Z", actor: "b", verb: "filed", record: "T-2", detail: "after" },
      ],
    }, Date.parse("2026-12-11T12:00:00.000Z"))
    assert.match(html, /Today/)
    assert.match(html, /Yesterday/)
    assert.ok(html.indexOf("Today") < html.indexOf("Yesterday"))
    assert.ok(html.indexOf("after") < html.indexOf("before"))
    assert.match(html, /title="[^"]*UTC/)
  } finally {
    if (prev === undefined) delete process.env.TZ
    else process.env.TZ = prev
  }
})

test("relativeFromTs and refreshRelativeLabels update text when now advances", () => {
  const start = Date.parse("2026-12-11T12:00:00.000Z")
  assert.equal(relativeFromTs(String(start), start), "just now")
  assert.equal(relativeFromTs(String(start), start + 12_000), ago(12))
  const nodes = [
    { getAttribute: (name: string) => name === "data-ts" ? String(start) : null, textContent: "just now" },
  ]
  const first = refreshRelativeLabels(nodes, start + 12_000)
  assert.equal(nodes[0]!.textContent, ago(12))
  assert.equal(first.anyUnder60s, true)
  const later = refreshRelativeLabels(nodes, start + 120_000)
  assert.equal(nodes[0]!.textContent, ago(120))
  assert.equal(later.anyUnder60s, false)
})

test("activity and agents times carry data-ts", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z")
  const activity = renderActivity({
    events: [{ ts: "2026-12-11T11:59:00.000Z", actor: "a", verb: "filed", record: "T-1", detail: "x" }],
  }, now)
  assert.match(activity, /<time[^>]*data-ts="\d+"/)
  const agents = renderApp({
    views: {
      agents: {
        roles: [{ role: "builder", state: { kind: "off", detail: "" }, model: "m", lastExit: { ts: "2026-12-11T11:50:00.000Z", outcome: "ok" } }],
      },
    },
  }, "agents", now)
  assert.match(agents, /<time[^>]*data-ts="\d+"/)
})

test("toast wording says waiting for the board server", () => {
  assert.match(toastQueued(ACTION_TEXT.approve, "T-4"), /Approve queued for T-4\. Waiting for the board server\./)
  assert.match(renderToast("approve", "T-4", "queued"), /Waiting for the board server/)
  assert.doesNotMatch(toastQueued(ACTION_TEXT.approve, "T-4"), /The board applies it in a moment/)
})

test("empty or whitespace Reject is blocked and note_required shows the same error", () => {
  assert.equal(rejectNoteError(""), noteRequired)
  assert.equal(rejectNoteError(" \n\t"), noteRequired)
  assert.equal(rejectNoteError("needs work"), null)
  assert.equal(rejectNoteError("needs work", "note_required"), noteRequired)
  assert.equal(rejectNoteError("", "note_required"), noteRequired)
  const form = renderNeeds({ items: [need] }, true)
  assert.match(form, /aria-describedby="note-error-T-4"/)
  assert.match(form, /data-note-error/)
  assert.match(form, /id="note-error-T-4"/)
})

test("rejectSubmission blocks empty notes before any request and client uses it", () => {
  assert.deepEqual(rejectSubmission(""), { post: false, error: noteRequired })
  assert.deepEqual(rejectSubmission(" \n\t"), { post: false, error: noteRequired })
  assert.deepEqual(rejectSubmission("needs work"), { post: true })
  assert.match(client, /decideShortcut\(/)
  assert.match(client, /decision\.kind === "error"/)
  assert.ok(client.indexOf("decideShortcut(") < client.indexOf("postAction(payload)"))
})

test("queued status data-ts stays on depositedAt across later paints", () => {
  const depositedAt = Date.parse("2026-12-11T12:00:00.000Z")
  const paint = (ageMs: number, now: number) => renderNeeds(
    { items: [need] },
    true,
    {
      writer: { alive: true as const, since: "2026-12-11T10:00:00.000Z" },
      items: [{ ...overlayQueued.items[0]!, depositedAt, ageMs }],
    },
    now,
  )
  const early = paint(12_000, depositedAt + 12_000)
  const late = paint(45_000, depositedAt + 100_000)
  assert.match(early, new RegExp(`data-ts="${depositedAt}"`))
  assert.match(late, new RegExp(`data-ts="${depositedAt}"`))
  assert.match(early, new RegExp(ago(12).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(late, new RegExp(ago(45).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  assert.match(client, /depositedAtByRequestId/)
  assert.match(client, /rememberDepositedAt/)
})

test("client fetches inbox, handles cancel, reject note validation, and live relative times", () => {
  assert.match(client, /\/api\/inbox/)
  assert.match(client, /event:\s*inbox|event: inbox|"inbox"/)
  assert.match(client, /DELETE/)
  assert.match(client, /\/api\/inbox\//)
  assert.match(client, /note_required/)
  assert.match(client, /aria-invalid/)
  assert.match(client, /rejectNoteError|noteRequired/)
  assert.match(client, /already_queued/)
  assert.match(client, /stale_approval/)
  assert.match(client, /duplicate/)
  assert.match(client, /refreshRelativeLabels|relativeFromTs/)
  assert.match(client, /visibilitychange/)
  assert.match(client, /document\.hidden/)
  assert.match(text, /Waiting for the board server/)
})

test("CSS covers queued dim, stalled warn, spinner and reduced-motion static dot", () => {
  assert.match(css, /\.card\.is-queued/)
  assert.match(css, /\.card\.is-stalled|\.is-stalled/)
  assert.match(css, /\.spinner/)
  assert.match(css, /@keyframes\s+spin|@keyframes\s+queued-spin/)
  assert.match(css, /prefers-reduced-motion:\s*reduce/)
  assert.match(css, /\.refused/)
  assert.ok(css.indexOf(".card.is-stalled") > css.indexOf(".card.is-needs_you"))
})

test("open Needs me card actions stick above the mobile bottom bar", () => {
  assert.match(css, /@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*\.card\.is-needs_you\.is-open\s+\.actions\s*\{[\s\S]*position:\s*sticky/)
  assert.match(css, /\.card\.is-needs_you\.is-open\s+\.actions\s*\{[\s\S]*bottom:\s*calc\(56px[\s\S]*var\(--space-/)
  assert.match(css, /\.card\.is-needs_you:not\(\.is-open\)\s+\.card-body|\.card\.is-needs_you:not\(\.is-open\) \.card-body/)
})

test("overlay drift banner names installed and CLI versions", () => {
  const overlay = {
    writer: { alive: true as const },
    items: [] as [],
    drift: { installed: "0.0.1", current: "0.3.3" },
  }
  const html = renderNeeds({ items: [need] }, true, overlay, Date.now())
  assert.match(html, /class="notice warn"/)
  assert.match(html, /This project&#39;s plugin is 0\.0\.1, the CLI is 0\.3\.3\. Run openboard doctor --fix, then restart openboard up\./)
})

test("refused-count notice includes clear-rejected hint", () => {
  const overlay = {
    writer: { alive: true as const },
    items: [{
      requestId: "fedcba9876543210",
      action: "approve",
      targetId: "T-4",
      state: "refused" as const,
      ageMs: 1_000,
      error: { code: "stale_approval", message: "too late" },
    }],
  }
  const html = renderNeeds({ items: [need] }, true, overlay, Date.now())
  assert.match(html, /1 rejected · too late/)
  assert.match(html, /data-copy="openboard inbox --clear-rejected"|openboard inbox --clear-rejected/)
})
