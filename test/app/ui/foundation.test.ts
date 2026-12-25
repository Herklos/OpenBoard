import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { before, test } from "node:test"
import { fileURLToPath } from "node:url"
import { feedbackStyles, shimmerWeb, textLineWidth } from "../../../apps/openboard/src/components/ui/feedback/feedback-style.ts"
import { inputStyle, segmentStyle, segmentedStyle, switchStyle } from "../../../apps/openboard/src/components/ui/form/form-style.ts"
import { PAGE_WIDTHS, pageMetrics, pageTitleStyle } from "../../../apps/openboard/src/components/ui/layout/page-style.ts"
import { getTheme } from "../../../apps/openboard/src/theme/tokens.ts"
import { built } from "../../helpers.ts"
import { loadRender, type Render } from "./render.ts"

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")
const foundation = read("../../../src/web/app/foundation/foundation.css")
const expoEntry = read("../../../src/web/app/foundation/expo.css")
const schemes = ["dark", "light"] as const

let render: Render
before(async () => {
  render = await loadRender()
})

test("page widths: narrow 760, wide 1120, full is unbounded and body edge-to-edge", () => {
  const theme = getTheme("light")
  assert.deepEqual(PAGE_WIDTHS, { narrow: 760, wide: 1120, full: undefined })
  assert.equal(pageMetrics(theme, { width: "narrow", isPhone: false }).maxWidth, 760)
  assert.equal(pageMetrics(theme, { width: "wide", isPhone: false }).maxWidth, 1120)
  const full = pageMetrics(theme, { width: "full", isPhone: false })
  assert.equal(full.maxWidth, undefined)
  assert.equal(full.bodyPadX, 0)
  assert.equal(full.padX, theme.layout.pagePadX)
  assert.equal(pageMetrics(theme, { width: "wide", isPhone: true }).padX, 12)
})

test("page title uses the shared page token and the sans stack in both schemes", () => {
  for (const scheme of schemes) {
    const theme = getTheme(scheme)
    assert.deepEqual(theme.pageTitle, { ...theme.typography.page, fontWeight: "650" })
    const style = pageTitleStyle(theme)
    assert.equal(style.fontFamily, theme.fonts.sans)
    assert.equal(style.color, theme.colors.ink)
    assert.equal(style.fontSize, 22)
  }
})

test("inputs use theme tokens: 36px, 12px padding, invalid and disabled states", () => {
  for (const scheme of schemes) {
    const theme = getTheme(scheme)
    const base = inputStyle(theme, {})
    assert.equal(base.minHeight, 36)
    assert.equal(base.paddingHorizontal, 12)
    assert.equal(base.backgroundColor, theme.colors.surface1)
    assert.equal(base.borderColor, theme.colors.borderStrong)
    assert.equal(base.borderRadius, theme.radius.control)
    assert.equal(base.fontFamily, theme.fonts.sans)
    assert.equal(inputStyle(theme, { invalid: true }).borderColor, theme.colors.danger)
    assert.equal(inputStyle(theme, { disabled: true }).color, theme.colors.ink3)
    assert.ok(inputStyle(theme, { isPhone: true }).minHeight! >= 44)
    assert.ok(inputStyle(theme, { multiline: true }).minHeight! > 36)
  }
})

test("segmented control has one ring: the container borders, segments do not", () => {
  const theme = getTheme("dark")
  assert.equal(segmentedStyle(theme).borderWidth, 1)
  assert.equal(segmentedStyle(theme, { invalid: true }).borderColor, theme.colors.danger)
  assert.equal(segmentStyle(theme, { selected: false }).borderWidth, 0)
  assert.equal(segmentStyle(theme, { selected: true }).borderWidth, 0)
  assert.notEqual(segmentStyle(theme, { selected: true }).backgroundColor, segmentStyle(theme, { selected: false }).backgroundColor)
})

test("switch track follows the checked state and the thumb stays inside it", () => {
  const theme = getTheme("light")
  const on = switchStyle(theme, { checked: true })
  const off = switchStyle(theme, { checked: false })
  assert.equal(on.track.backgroundColor, theme.colors.accent)
  assert.notEqual(off.track.backgroundColor, theme.colors.accent)
  assert.ok(on.thumb.marginLeft + on.thumb.width <= on.track.width - 2)
  assert.ok(on.thumb.marginLeft > off.thumb.marginLeft)
})

test("skeleton shimmer animates web blocks with the ob-shimmer keyframes", () => {
  assert.equal(shimmerWeb.animationName, "ob-shimmer")
  assert.match(foundation, /@keyframes ob-shimmer/)
  assert.equal(textLineWidth(0, 3), "100%")
  assert.equal(textLineWidth(2, 3), "60%")
  assert.equal(textLineWidth(0, 1), "100%")
  const theme = getTheme("dark")
  assert.equal(feedbackStyles(theme).block.backgroundColor, theme.colors.surface3)
})

test("foundation css resets controls, unifies the font, softens focus, and honours reduced motion", () => {
  assert.match(foundation, /button\)?\s*\{[^}]*background:\s*transparent[^}]*border:\s*0[^}]*padding:\s*0[^}]*color:\s*inherit[^}]*font:\s*inherit/)
  assert.match(foundation, /select, textarea\)?\s*\{[^}]*var\(--surface-1\)[^}]*var\(--border-strong\)[^}]*var\(--r-control\)[^}]*min-height:\s*var\(--control-h\)[^}]*padding:\s*0 12px/)
  assert.match(foundation, /\[dir\]\s*\{\s*font-family:\s*var\(--font-sans\)/)
  assert.match(foundation, /:focus-visible\s*\{[^}]*outline:\s*2px solid color-mix\(in srgb, var\(--accent\) 58%, transparent\)/)
  assert.match(foundation, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*animation:\s*none[\s\S]*transition:\s*none/)
  assert.doesNotMatch(read("../../../apps/openboard/src/theme/theme-context.tsx"), /style\.outline/)
})

test("expo.css is the legacy-free stylesheet: tokens plus foundation only", async () => {
  assert.match(expoEntry, /@import "\.\.\/styles\/tokens\.css"/)
  assert.match(expoEntry, /@import "\.\/foundation\.css"/)
  built()
  const { pageAssets } = await import("../../../src/web/generated.ts")
  const expo = pageAssets["/expo.css"]!
  assert.equal(expo.type, "text/css; charset=utf-8")
  assert.match(expo.body, /--font-sans/)
  assert.match(expo.body, /ob-shimmer/)
  assert.doesNotMatch(expo.body, /\.screen|\.bcard|\.btn/)
  assert.ok(Buffer.byteLength(expo.body) <= 8_000, `/expo.css is ${Buffer.byteLength(expo.body)} B`)
  assert.match(pageAssets["/app.css"]!.body, /@keyframes ob-shimmer/)
})

test("page renders one h1, subtitle, actions and children", () => {
  for (const scheme of schemes) {
    const html = render("page", scheme)
    assert.equal((html.match(/<h1/g) ?? []).length, 1)
    for (const text of ["Agents", "Who is on duty", "Add", "body"]) assert.match(html, new RegExp(text))
  }
  assert.doesNotMatch(render("pageBare"), /<h1/)
})

test("switch is a real accessible toggle", () => {
  const on = render("switchOn")
  assert.match(on, /role="switch"/)
  assert.match(on, /aria-checked="true"/)
  assert.match(on, /Notifications/)
  const off = render("switchOff")
  assert.match(off, /aria-checked="false"/)
  assert.match(off, /aria-disabled="true"/)
  assert.match(off, /aria-label="Quiet"/)
})

test("field labels its control and surfaces hint and error", () => {
  const html = render("field")
  assert.match(html, /Name/)
  assert.doesNotMatch(html, /Shown on cards/)
  assert.match(html, /role="alert"[^>]*>Required/)
  assert.match(html, /aria-invalid="true"/)
  assert.match(html, /aria-labelledby="[^"]+-label"/)
  assert.match(html, /placeholder="Ada"/)
  const hint = render("fieldHint")
  assert.match(hint, /Shown on cards/)
  assert.doesNotMatch(hint, /aria-invalid|role="alert"/)
  assert.match(hint, /aria-describedby="[^"]+-message"/)
  assert.match(render("textarea"), /<textarea/)
})

test("select and segmented control expose options and the current value", () => {
  const select = render("select")
  assert.match(select, /<select[^>]*aria-label="Pick"/)
  assert.match(select, /<option value="b" selected="">Beta<\/option>/)
  const segmented = render("segmented")
  assert.match(segmented, /role="radiogroup"/)
  assert.equal((segmented.match(/role="radio"/g) ?? []).length, 2)
  assert.match(segmented, /aria-checked="true"[^>]*>(?:(?!role="radio").)*Alpha/)
  const segField = render("segmentedField")
  assert.match(segField, /role="radiogroup"/)
  assert.match(segField, /aria-labelledby="[^"]+-label"/)
  assert.match(segField, /aria-describedby="[^"]+-message"/)
  assert.match(segField, /aria-invalid="true"/)
  assert.match(read("../../../apps/openboard/src/components/ui/form/select.native.tsx"), /invalid=\{invalid\}/)
})

test("empty and error states are distinct, readable and actionable", () => {
  const empty = render("empty")
  for (const text of ["Nothing needs you", "All clear", "Refresh"]) assert.match(empty, new RegExp(text))
  assert.doesNotMatch(empty, /role="alert"/)
  const error = render("error")
  assert.match(error, /role="alert"/)
  assert.match(error, /Something went wrong/)
  assert.match(error, /Failed to fetch/)
  assert.match(error, /Retry/)
  const bare = render("errorNoRetry")
  assert.match(bare, /Offline/)
  assert.doesNotMatch(bare, /Retry/)
})

test("skeletons are busy regions with the expected number of placeholder blocks", () => {
  const blocks = (html: string) => (html.match(/data-skeleton/g) ?? []).length
  assert.equal(blocks(render("skeleton")), 1)
  assert.equal(blocks(render("skeletonText")), 4)
  assert.ok(blocks(render("skeletonCard")) >= 2)
  assert.ok(blocks(render("skeletonList")) >= 3)
  assert.ok(blocks(render("skeletonBoard")) >= 6)
  for (const name of ["skeletonText", "skeletonCard", "skeletonList", "skeletonBoard"]) {
    assert.match(render(name), /aria-busy="true"/, name)
  }
})

test("settings section shows title, description and content", () => {
  const html = render("section", "light")
  for (const text of ["Appearance", "Theme and density", "rows"]) assert.match(html, new RegExp(text))
})
