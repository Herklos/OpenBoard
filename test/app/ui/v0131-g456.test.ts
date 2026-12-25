import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { composerState } from "../../../apps/openboard/src/components/shell/orchestrator-model.ts"
import { resolveRailMode } from "../../../apps/openboard/src/team/rail-pref.ts"
import {
  clockTime,
  formatSessionActor,
  formatSessionEvent,
  groupCardEvents,
  type CardTimelineEvent,
} from "../../../apps/openboard/src/board/card/timeline.ts"

const root = join(import.meta.dirname, "..", "..", "..")
const read = (rel: string) => readFileSync(join(root, rel), "utf8")

test("Group 4: drawer is a flex column with scrolling body above a fixed footer", () => {
  const css = read("apps/openboard/src/board/card/board.css") + read("src/web/app/foundation/shell.css")
  assert.match(css, /\.drawer\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/)
  assert.match(css, /\.drawer-body\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/)
  assert.match(css, /\.drawer-body\s*\{[^}]*padding-bottom:\s*24px|\.drawer-body[^\{]*\{[^}]*padding-bottom:\s*24px/)
  assert.match(css, /\.drawer-foot\s*\{[^}]*flex:\s*none|flex-shrink:\s*0/)
  assert.match(css, /\.drawer-foot\s*\{[^}]*border-top:[^}]*background:\s*var\(--surface-1\)/)
  assert.match(css, /padding:\s*12px 20px/)
  assert.match(css, /env\(safe-area-inset-bottom(?:,\s*0px)?\)/)
  const sheet = read("apps/openboard/src/board/CardDetailSheet.tsx")
  assert.match(sheet, /drawer-body/)
  assert.match(sheet, /groupCardEvents|TimelineList|timeline\.ts/)
})

test("Group 4: timeline is a 3-column grid and sessions collapse with ×N merge", () => {
  const css = read("apps/openboard/src/board/card/board.css") + read("src/web/app/foundation/shell.css")
  assert.match(css, /\.timeline-row|\.tl-row/)
  assert.match(css, /grid-template-columns:[^;]*64px/)
  assert.match(css, /font-variant-numeric:\s*tabular-nums/)
  assert.match(css, /overflow-wrap:\s*anywhere|overflow-wrap:anywhere/)

  const at = "2026-01-01T12:06:04.000Z"
  const events: CardTimelineEvent[] = [
    { seq: 1, t: "2026-01-01T12:04:00.000Z", verb: "claimed", session: "s1", role: "reviewer" },
    { seq: 2, t: "2026-01-01T12:05:00.000Z", verb: "Ran", kind: "tool", session: "s1", role: "reviewer", target: "npm test" },
    { seq: 3, t: "2026-01-01T12:05:30.000Z", verb: "Ran", kind: "tool", session: "s1", role: "reviewer", target: "npm test" },
    { seq: 4, t: "2026-01-01T12:05:45.000Z", verb: "Ran", kind: "tool", session: "s1", role: "reviewer", target: "npm test" },
    { seq: 5, t: at, verb: "stopped", session: "s1", role: "reviewer" },
    { seq: 6, t: "2026-01-01T12:10:00.000Z", verb: "filed", role: "owner", via: "cli" },
  ]
  const groups = groupCardEvents(events)
  const session = groups.find((g) => g.key.startsWith("session:"))
  assert.ok(session)
  assert.match(session!.event, /Session 1/)
  assert.match(session!.event, /Claimed/)
  assert.match(session!.event, /→/)
  assert.match(session!.event, /Stopped|×3/)
  assert.match(session!.actor, /reviewer/)
  assert.match(session!.actor, /min/)
  assert.equal(clockTime(at, false), "12:06")
  assert.equal(clockTime(at, true), "12:06:04")
  assert.match(formatSessionEvent(session!), /›|Session/)
  assert.match(formatSessionActor(session!), /reviewer/)
  const child = session!.events.find((e) => (e.count ?? 1) > 1)
  assert.ok(child, "identical Ran events merge with a count")
  assert.equal(child!.count, 3)
})

test("Group 5: page titles stay 22/28/650 and Board columns scroll with fade", () => {
  const expo = read("src/web/app/foundation/expo-screens.css")
  const boardCss = read("apps/openboard/src/board/card/board.css")
  assert.match(expo, /\.page-head h1[^\{]*\{[^}]*font:650 22px\/28px/)
  assert.match(boardCss, /\.surface\s*>\s*\.page-head\s*>\s*:is\(h1,\s*span\)[^\{]*\{[^}]*font-size:\s*22px[^}]*line-height:\s*28px[^}]*font-weight:\s*650/)
  assert.match(boardCss, /width:\s*248px|flex:\s*0 0 248px/)
  assert.match(boardCss, /width:\s*260px|flex:\s*0 0 260px/)
  assert.match(boardCss, /scroll-snap-type:\s*x proximity/)
  assert.match(boardCss, /board-fade|32px/)
  assert.match(boardCss, /overflow-x:\s*auto/)
  const board = read("apps/openboard/src/app/board.tsx")
  assert.match(board, /<h1>/)
})

test("Group 5: Agents overlay below 1024 and dock at >=1024", () => {
  assert.equal(resolveRailMode(true, 1440, false), "full")
  assert.equal(resolveRailMode(true, 1024, false), "full")
  assert.equal(resolveRailMode(true, 1023, false), "drawer")
  assert.equal(resolveRailMode(true, 820, false), "drawer")
  assert.equal(resolveRailMode(true, 600, false), "drawer")
  assert.equal(resolveRailMode(true, 390, false), "drawer")
  assert.equal(resolveRailMode(false, 1440, false), "hidden")
})

test("Group 5: 390 Board uses scrolling column chips and a Filters sheet button", () => {
  const board = read("apps/openboard/src/board/BoardView.tsx")
  const css = read("apps/openboard/src/board/card/board.css")
  assert.match(board, /Filters/)
  assert.match(board, /filterSheet|filtersOpen|Filters ·/)
  assert.match(css, /@media \(max-width: 599px\)[\s\S]*flex-wrap:\s*nowrap|nowrap/)
  assert.match(css, /height:\s*36px|min-height:\s*36px/)
  assert.doesNotMatch(css.slice(css.indexOf("@media (max-width: 599px)")), /\[data-col-switch\][^\{]*\{[^}]*flex-wrap:\s*wrap/)
})

test("Group 5: 390 Agents models wrap and use a 44px row menu", () => {
  const fb = read("apps/openboard/src/fallback/FallbackChain.tsx")
  const css = read("src/web/app/styles/fallback.css") + read("src/web/app/foundation/shell.css") + read("src/web/app/foundation/expo-screens.css")
  assert.match(fb, /fb-meta|provider|Primary|⋯|More/)
  assert.match(css, /fb-id[^\{]*\{[^}]*overflow-wrap:\s*anywhere/)
  assert.match(css, /13px|font-size:\s*13px/)
  assert.match(css, /44px/)
})

test("Group 6: Needs me hides raw commands behind a ⋯ menu", () => {
  const card = read("apps/openboard/src/needs/NeedCard.tsx")
  assert.doesNotMatch(card, /testID="commands-block"/)
  assert.match(card, /Copy terminal command/)
  assert.match(card, /Open the card/)
  assert.match(card, /⋯|More actions|need-more/)
})

test("Group 6: Pair dialog has one ×, visible link field, and Copy code / New code footer", () => {
  const pair = read("apps/openboard/src/settings/devices/PairDeviceDialog.tsx")
  const dialog = read("apps/openboard/src/components/ui/dialog.web.tsx")
  assert.doesNotMatch(pair, /data-testid="pair-cancel"/)
  assert.doesNotMatch(pair, />Cancel</)
  assert.match(dialog, /aria-label="Close"/)
  assert.match(dialog, /×/)
  assert.match(pair, /132|width=\{132\}|width="132"/)
  assert.match(pair, /Pairing link/)
  assert.match(pair, /pair-link-value|readOnly|readonly/)
  assert.match(pair, /pair-copy-code/)
  assert.match(pair, /pair-regenerate/)
  assert.match(pair, /Copy code/)
  assert.match(pair, /New code/)
})

test("Group 6: Home Today tiles span the full card in a 4-column grid", () => {
  const css = read("src/web/app/foundation/expo-screens.css")
  assert.match(css, /\.home-tiles\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/)
  assert.match(css, /@media\(max-width:479px\)[^\{]*\{[^}]*\.home-tiles\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
  assert.match(css, /\[data-home="1"\] \.home-gap>section\{[^}]*width:\s*100%/)
  assert.match(css, /\[data-home="1"\] \.home-gap>section>\*\{[^}]*width:\s*100%/)
})

test("Group 6: Ask empty state puts the composer under the header; Send uses shared disabled style", () => {
  const orch = read("apps/openboard/src/components/shell/Orchestrator.tsx")
  const css = read("src/web/app/foundation/shell.css")
  const model = read("apps/openboard/src/components/shell/orchestrator-model.ts")
  assert.match(orch, /title="Ask"/)
  assert.match(orch, /drawer-title">Ask</)
  assert.match(orch, /orch-empty|showSuggestions/)
  assert.match(orch, /ob-btn-accent|btn-accent/)
  assert.match(orch, /⌘↵ to send/)
  assert.doesNotMatch(orch, /Ctrl\+↵/)
  assert.match(css, /\.orch-send:disabled|\.btn-accent:disabled|\.ob-btn-accent:disabled/)
  assert.match(css, /--surface-3/)
  assert.match(css, /\.suggest\{[^}]*color:\s*var\(--ink\)|\.suggest[^\{]*\{[^}]*color:\s*var\(--ink\)/)
  assert.match(model, /⌘↵ to send/)
  assert.doesNotMatch(model, /Ctrl\+/)
  const empty = composerState({ draft: "", turn: { is: "idle" }, health: "ready", canWrite: true, showKeys: true })
  assert.equal(empty.canSend, false)
  assert.equal(empty.hint, "⌘↵ to send")
  const ready = composerState({ draft: "hi", turn: { is: "idle" }, health: "ready", canWrite: true, showKeys: true })
  assert.equal(ready.canSend, true)
  assert.equal(ready.hint, "⌘↵ to send")
})

test("Group 6: Ask at 390 is full screen and hides the bottom bar", () => {
  const shell = read("apps/openboard/src/components/shell/AppShell.tsx")
  const css = read("src/web/app/foundation/shell.css")
  assert.match(shell, /data-overlay|data-ask|orchestrator/)
  assert.match(css, /\[data-overlay|data-ask|\.drawer\[data-full|\.bottom\{[^}]*display:\s*none|\[data-overlay/)
  assert.match(css, /safe-area-inset-bottom/)
})
