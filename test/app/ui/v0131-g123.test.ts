import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { boardLabel, createLocalInstance } from "../../../apps/openboard/src/instances/store.ts"
import { offlinePageCopy } from "../../../apps/openboard/src/components/ui/feedback/offline.ts"
import { pageMetrics } from "../../../apps/openboard/src/components/ui/layout/page-style.ts"
import { getTheme } from "../../../apps/openboard/src/theme/tokens.ts"
import { BREAKPOINTS, classifyViewport } from "../../../apps/openboard/src/theme/viewport.ts"

const root = join(import.meta.dirname, "..", "..", "..")
const read = (rel: string) => readFileSync(join(root, rel), "utf8")

test("Group 1: brand, board switcher, agents, New, and Search/Ask follow the top bar family", () => {
  const shell = read("apps/openboard/src/components/shell/AppShell.tsx")
  const chrome = read("apps/openboard/src/components/shell/shell-chrome.tsx")
  const switcher = read("apps/openboard/src/instances/InstanceSwitcher.tsx")
  const agents = read("apps/openboard/src/team/AgentsToggle.tsx")
  const css = read("src/web/app/foundation/shell.css")

  assert.match(css, /\.ob-brand\{[^}]*font-weight:600/)
  assert.match(css, /\.ob-brand:hover\{[^}]*color:var\(--accent\)/)
  assert.match(css, /\.ob-brand:hover\{[^}]*background:transparent/)
  assert.match(css, /\.ob-instance\{[^}]*background:transparent/)
  assert.match(css, /\.ob-agents\[aria-expanded="true"\]\{[^}]*background:var\(--surface-3\)/)
  assert.match(css, /\[data-slot="new"\][^\{]*\{[^}]*ob-btn-accent|\.ob-btn-accent/)

  assert.match(shell, /ob-btn-accent/)
  assert.match(shell, /icon=\{[^}]*"⚲"|icon="⚲"/)
  assert.match(shell, /icon=\{[^}]*"✦"|icon="✦"/)
  assert.match(shell, /iconOnly=\{iconOnly\}|iconOnly=\{iconTools\}/)
  assert.match(shell, /toolBtn\(iconTools|iconTools/)
  assert.doesNotMatch(shell, /label=\{phone \? "\+" : "\+ New"\}/)

  assert.match(chrome, /className=\{\["ob-nav"/)
  assert.match(agents, /ob-agents|agents-pill/)
  assert.doesNotMatch(agents, />◎</)
  assert.match(agents, /🤖|bot|Agents/)
  assert.match(agents, /count/)

  assert.match(switcher, /boardLabel|active\.host/)
  assert.doesNotMatch(switcher, /state\.word && !phone/)
  assert.match(switcher, /aria-label=\{switchLabel\}/)
  assert.match(switcher, /title:\s*switchLabel|title=\{switchLabel\}/)
})

test("Group 1: topbar Ask (.ob-nav.ask-bar) matches other ghost nav buttons; legacy .ask-bar stays", () => {
  const css = read("src/web/app/foundation/shell.css")
  const screens = read("src/web/app/styles/screens.css")
  const shell = read("apps/openboard/src/components/shell/AppShell.tsx")
  assert.match(shell, /className="ask-bar"/)
  assert.match(css, /\.ob-nav\.ask-bar\{[^}]*height:\s*36px/)
  assert.match(css, /\.ob-nav\.ask-bar\{[^}]*margin:\s*0(?:;|})/)
  assert.match(css, /\.ob-nav\.ask-bar\{[^}]*width:\s*auto/)
  assert.match(css, /\.ob-nav\.ask-bar\{[^}]*border:\s*0/)
  assert.match(css, /\.ob-nav\.ask-bar\{[^}]*background:\s*transparent/)
  assert.match(css, /\.ob-nav\.ask-bar\.ob-nav-icononly\{[^}]*width:\s*36px/)
  assert.match(screens, /\.ask-bar \{[^}]*height: 48px/)
  assert.match(screens, /\.ask-bar \{[^}]*width: 100%/)
  assert.match(screens, /\.ask-bar \{[^}]*margin: 0 0 16px/)
})

test("Group 1: local board label is the host until a real name loads; never This board or Offline in the button", () => {
  const local = createLocalInstance("http://localhost:4317")
  assert.notEqual(local.name, "This board")
  assert.equal(boardLabel(local), "localhost:4317")
  assert.equal(boardLabel({ name: "openboard", host: "localhost:4317" }), "openboard")
  assert.equal(boardLabel({ name: "This board", host: "127.0.0.1:4318" }), "127.0.0.1:4318")
  const switcher = read("apps/openboard/src/instances/InstanceSwitcher.tsx")
  assert.match(switcher, /\{name\}<\/Text>/)
  assert.doesNotMatch(switcher, />\{state\.word\}</)
  assert.match(switcher, /switchLabel = `Board \$\{name\}, \$\{state\.word\}/)
})

test("Group 2: screens are left-aligned with one page-pad edge and measure widths", () => {
  const base = read("src/web/app/styles/base.css")
  const screens = read("src/web/app/styles/screens.css")
  const shell = read("src/web/app/foundation/shell.css")
  const page = read("apps/openboard/src/components/ui/layout/page.tsx")
  const expo = read("src/web/app/foundation/expo-screens.css")
  const boardCss = read("apps/openboard/src/board/card/board.css")
  const appShell = read("apps/openboard/src/components/shell/AppShell.tsx")

  assert.match(base, /\.screen \{[^}]*padding: var\(--page-pad-y\) var\(--page-pad-x\)/)
  assert.match(shell, /\.screen \{[^}]*padding: var\(--page-pad-y\) var\(--page-pad-x\)/)
  assert.doesNotMatch(base, /margin-inline:\s*auto/)
  assert.doesNotMatch(screens, /^\.screen \{ max-width:/m)
  assert.doesNotMatch(screens, /:has\(\[data-context\]\)/)
  assert.match(shell, /\.measure\{[^}]*max-width:1120px/)
  assert.match(shell, /\.measure\.form\{[^}]*max-width:760px/)
  assert.match(page, /measure/)
  assert.doesNotMatch(page, /alignSelf: "center"/)
  assert.match(expo, /align-self:\s*stretch|ob-page-body\{[^}]*align-self:stretch/)
  assert.match(expo, /\.page-head\{[^}]*flex-direction:\s*row/)
  assert.match(expo, /\.acts\{[^}]*flex-direction:\s*row/)
  assert.match(boardCss, /\.board-filters-row\{[^}]*flex-direction:\s*row/)
  assert.match(appShell, /<main className="screen ob-fill"[\s\S]*<InstanceBanner \/>/)
  assert.match(expo, /\.acts\{[^}]*margin-left:\s*auto/)
  assert.match(expo, /\[data-pair\] \.pair-ac\{[^}]*justify-content:\s*space-between/)
})

test("Group 2: pageMetrics keep left padding and form/read widths", () => {
  const theme = getTheme("light")
  const wide = pageMetrics(theme, { width: "wide", isPhone: false })
  const form = pageMetrics(theme, { width: "narrow", isPhone: false })
  const phone = pageMetrics(theme, { width: "wide", isPhone: true })
  assert.equal(wide.maxWidth, 1120)
  assert.equal(form.maxWidth, 760)
  assert.equal(wide.padX, 28)
  assert.equal(phone.padX, 12)
})

test("Group 2: banners are inset in the page column", () => {
  const css = read("src/web/app/foundation/shell.css")
  const appShell = read("apps/openboard/src/components/shell/AppShell.tsx")
  assert.match(css, /\.stall,\s*\[data-testid="instance-banner"\][^\{]*\{[^}]*margin:\s*calc\(12px - var\(--page-pad-y\)\) 0 0/)
  assert.match(css, /border-radius:\s*var\(--r-banner\)/)
  assert.match(css, /padding:\s*8px 8px 8px 12px/)
  assert.match(appShell, /className="ob-body"[\s\S]*<main className="screen ob-fill"[\s\S]*<InstanceBanner \/>[\s\S]*<StallBanner \/>/)
  assert.doesNotMatch(appShell, /<div[^>]*>\s*<InstanceBanner \/>\s*<RestartStrip \/>\s*<StallBanner \/>\s*<\/div>\s*<div className="ob-body"/)
})

test("Group 2: Pair Back is bordered and Product acts stay in one row", () => {
  const pair = read("apps/openboard/src/pair/PairScreen.tsx")
  const product = read("apps/openboard/src/product/ProductView.tsx")
  assert.match(pair, /variant="secondary"|className="[^"]*ob-btn/)
  assert.doesNotMatch(pair, /variant="ghost"[^>]*>Back</)
  assert.match(product, /className="acts prod-ac"|className="acts"/)
  assert.match(product, /Files[\s\S]*Stats/)
})

test("Group 3: offline pages use one banner and a quiet empty card", () => {
  const quiet = offlinePageCopy({ hasLoaded: false, error: "Failed to fetch", at: null })
  assert.match(quiet.title, /Nothing loaded yet/)
  assert.match(quiet.body, /banner above retries/)
  assert.doesNotMatch(quiet.title + quiet.body, /Failed to fetch/)
  assert.equal(quiet.retry, false)

  const kept = offlinePageCopy({ hasLoaded: true, error: "Failed to fetch", at: new Date("2026-12-25T09:41:00") })
  assert.match(kept.bannerNote ?? "", /Showing what was true at/)
  assert.equal(kept.retry, false)

  const home = read("apps/openboard/src/components/shell/HomeDashboard.tsx")
  const banner = read("apps/openboard/src/components/ui/feedback/InstanceBanner.tsx")
  assert.match(home, /offlinePageCopy|Nothing loaded yet/)
  assert.match(banner, /Retry now/)
  assert.match(banner, /Retrying in|countdown|nextTry/)
  assert.doesNotMatch(banner, /Failed to fetch/)
  for (const file of [
    "apps/openboard/src/board/BoardView.tsx",
    "apps/openboard/src/product/ProductView.tsx",
    "apps/openboard/src/agents/AgentsView.tsx",
    "apps/openboard/src/activity/ActivityView.tsx",
    "apps/openboard/src/files/FilesView.tsx",
    "apps/openboard/src/files/FilesView.native.tsx",
    "apps/openboard/src/product/StatsView.tsx",
    "apps/openboard/src/product/StatsView.native.tsx",
  ]) {
    const src = read(file)
    assert.match(src, /offlinePageCopy/)
    assert.match(src, /isOfflineStatus/)
    assert.match(src, /offline \?[\s\S]*EmptyState|EmptyState[\s\S]*offlinePageCopy/)
  }
})

test("Group 3: InstanceBanner web uses semantic HTML so dark mode inherits --ink", () => {
  const banner = read("apps/openboard/src/components/ui/feedback/InstanceBanner.tsx")
  assert.match(banner, /data-testid="instance-banner"/)
  assert.match(banner, /role="status"/)
  assert.match(banner, /className="ob-instance-banner stall"/)
  assert.match(banner, /className="stall-copy"/)
  assert.match(banner, /className="stall-icon"/)
  assert.match(banner, /<button\b[^>]*className="ob-btn"/)
  assert.doesNotMatch(banner, /from ["']react-native["']/)
  assert.doesNotMatch(banner, /<(?:View|Text|Pressable)\b/)
})

test("Group 3: decision chrome maps faults and keeps one footer state", () => {
  const use = read("apps/openboard/src/board/decision/use-decision.ts")
  const chrome = read("apps/openboard/src/board/decision/chrome.tsx")
  const sheet = read("apps/openboard/src/board/CardDetailSheet.tsx")
  assert.match(use, /mapDecisionFault|fault/)
  assert.match(chrome, /Show the current card|Try again|Details/)
  assert.match(chrome, /Reject\\u2026|Reject…/)
  assert.match(sheet, /fault|Show the current card/)
  assert.match(sheet, /gate\.fault|decision\.fault|fault \?/)
  assert.match(use, /kind === "queued" \|\| kind === "slow"[\s\S]*?text: "Needs me"/)
  assert.doesNotMatch(use, /text: ok\(action\) \? "Approving/)
  assert.match(chrome, /Approving\\u2026|Approving…/)
  assert.match(use, /cancelQueued/)
  assert.match(use, /undo:/)
  assert.match(sheet, /gate\.undo\(/)
  const cardModel = read("apps/openboard/src/board/card-model.ts")
  assert.match(cardModel, /label: "Reject…"/)
  assert.match(cardModel, /tone: "secondary"/)
  assert.doesNotMatch(cardModel, /label: "Reject", tone: "danger"/)
  const needs = read("apps/openboard/src/needs/model.ts")
  assert.match(needs, /label: "Reject…"/)
  const stall = read("apps/openboard/src/fallback/model.ts")
  assert.match(stall, /id: "resume_runner", label: "Resume"/)
  assert.doesNotMatch(stall, /id: "resume_runner", label: "Resume runner"/)
})

test("Group 1: phoneMax is 479 so 480–599 keeps top-bar Ask", () => {
  const viewport = read("apps/openboard/src/theme/viewport.ts")
  assert.match(viewport, /phoneMax:\s*479/)
  assert.match(viewport, /tabletMin:\s*480/)
  assert.equal(BREAKPOINTS.phoneMax, 479)
  assert.equal(classifyViewport(479).navMode, "tabs")
  assert.equal(classifyViewport(480).navMode, "topbar")
  assert.equal(classifyViewport(599).navMode, "topbar")
  assert.equal(classifyViewport(599).isPhone, false)
  const boardCss = read("apps/openboard/src/board/card/board.css")
  assert.match(boardCss, /@media \(max-width:479px\)/)
  assert.doesNotMatch(boardCss, /@media \(max-width:599px\)/)
})

test("Group 1–2 native shell: brand mark, New accent, Settings last, dividers", () => {
  const native = read("apps/openboard/src/components/shell/AppShell.native.tsx")
  assert.match(native, /fontWeight: "600"/)
  assert.doesNotMatch(native, /fontWeight: "700" \}>\s*OpenBoard/)
  assert.match(native, /backgroundColor: colors\.accent/)
  assert.match(native, /testID="new"/)
  assert.match(native, /function Divider/)
  const bar = native.slice(native.indexOf("<View style={barStyle}>"))
  assert.match(bar, /\{brand\}[\s\S]*\{tools\}/)
  assert.match(bar, /\{tools\}[\s\S]*label="Settings"/)
  assert.doesNotMatch(native.slice(0, native.indexOf("const brand")), /<AgentsToggle/)
  const phoneStart = native.indexOf("{phone ? <View style={endRow}>")
  const phoneEnd = native.indexOf("</View> : (", phoneStart)
  assert.ok(phoneStart >= 0 && phoneEnd > phoneStart, "phone endRow branch")
  const phone = native.slice(phoneStart, phoneEnd + "</View>".length)
  assert.match(phone, /<Divider\s*\/>\s*<GhostBtn label="Settings"/)
  assert.match(phone, /InstanceSwitcher[\s\S]*label="Settings"/)
  assert.doesNotMatch(phone, /label="Settings"[\s\S]*InstanceSwitcher/)
  assert.match(phone, /<GhostBtn label="Settings"[\s\S]*?\/>\s*<\/View>\s*$/)
})

test("legacy Preact screens are left-aligned with an inner right edge", () => {
  const base = read("src/web/app/styles/base.css")
  assert.match(base, /\.screen \{[^}]*margin: 0(?:;|\s)/)
  assert.doesNotMatch(base, /\.screen \{[^}]*margin:\s*0\s+auto/)
  assert.doesNotMatch(base, /\.screen \{[^}]*max-width:/)
  assert.match(base, /\.screen\s*>\s*\*\s*\{[^}]*max-width:\s*1120px/)
  assert.match(base, /\.screen:has\(\[data-board\]\)\s*>\s*\*\s*\{[^}]*max-width:\s*none/)
  assert.doesNotMatch(base, /margin-inline:\s*auto/)
})

test("native CardDetailSheet/BoardView/TimelineList avoid unguarded HTML tags", () => {
  const sheet = read("apps/openboard/src/board/CardDetailSheet.tsx")
  const board = read("apps/openboard/src/board/BoardView.tsx")
  const timeline = read("apps/openboard/src/board/card/TimelineList.tsx")
  const orch = read("apps/openboard/src/components/shell/Orchestrator.tsx")
  assert.match(sheet, /Platform\.OS === "web"|const web = Platform\.OS === "web"/)
  assert.match(sheet, /maxHeight: detailMode === "sheet" \? 520 : 640/)
  assert.match(board, /Platform\.OS === "web" \? <div className="board-fade"/)
  assert.match(timeline, /from "react-native"/)
  assert.match(timeline, /<View|<Text|<Pressable/)
  assert.doesNotMatch(timeline, /return null/)
  assert.match(orch, /Platform\.OS !== "web"\) return null/)
})
