import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { boardLabel, createLocalInstance } from "../../../apps/openboard/src/instances/store.ts"
import { offlinePageCopy } from "../../../apps/openboard/src/components/ui/feedback/offline.ts"
import { pageMetrics } from "../../../apps/openboard/src/components/ui/layout/page-style.ts"
import { getTheme } from "../../../apps/openboard/src/theme/tokens.ts"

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
