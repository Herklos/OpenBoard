import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parseInlineMarkdown, parseMarkdownBlocks } from "../../apps/openboard/src/board/card/markdown.ts"

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8")

test("markdown parser handles headings, lists, code fences, inline formatting, and paragraphs", () => {
  const blocks = parseMarkdownBlocks([
    "## Question",
    "Should we use `SQLite FTS5` or **JSON index**?",
    "",
    "### Findings",
    "- Fast *prefix* lookup",
    "- Zero extra deps",
    "",
    "1. Benchmark first",
    "2. Ship behind flag",
    "",
    "```sql",
    "SELECT * FROM cards;",
    "```",
  ].join("\n"))

  assert.equal(blocks[0]?.kind, "heading")
  assert.equal(blocks[0]?.kind === "heading" ? blocks[0].text : "", "Question")
  assert.equal(blocks[1]?.kind, "paragraph")
  assert.equal(blocks[2]?.kind, "heading")
  assert.equal(blocks[3]?.kind, "list")
  assert.equal(blocks[3]?.kind === "list" ? blocks[3].items.length : 0, 2)
  assert.equal(blocks[4]?.kind, "list")
  assert.equal(blocks[5]?.kind, "code")
  assert.equal(blocks[5]?.kind === "code" ? blocks[5].text : "", "SELECT * FROM cards;")

  const inline = parseInlineMarkdown("Use `FTS5` for **fast** and *clean* search")
  assert.deepEqual(inline, [
    { kind: "text", text: "Use " },
    { kind: "code", text: "FTS5" },
    { kind: "text", text: " for " },
    { kind: "bold", text: "fast" },
    { kind: "text", text: " and *clean* search" },
  ])
})

test("board screen uses full-bleed Page and segmented Board/Roadmap tabs", () => {
  const src = read("../../apps/openboard/src/app/board.tsx")
  assert.match(src, /<Page\b[^>]*width="full"/)
  assert.match(src, /<Page width="full">/)
  assert.match(src, /segmentedStyle/)
  assert.match(src, /accessibilityRole="tab"/)
})

test("BoardView fixes dead gaps, column widths, WS0 Input, done Pill, SkeletonBoard, and ErrorState", () => {
  const src = read("../../apps/openboard/src/board/BoardView.tsx")
  const flexZero = src.match(/flexGrow:\s*0,\s*flexShrink:\s*0/g) ?? []
  assert.ok(flexZero.length >= 3, "filter bar, desktop columns, and mobile switcher must set flexGrow: 0, flexShrink: 0")
  assert.match(read("../../apps/openboard/src/board/card/board.css"), /width: 300px/)
  assert.doesNotMatch(src, /width:\s*290,\s*flexShrink:\s*0,\s*flex:\s*1,\s*height:\s*"100%"/)
  assert.match(src, /<Input\b/)
  assert.match(src, /dataSet:\s*\{\s*doneLine:\s*"1"\s*\}[\s\S]{0,120}<Pill\b/)
  assert.match(src, /<SkeletonBoard\b/)
  assert.doesNotMatch(src, /Loading board…/)
  assert.match(src, /<ErrorState\b/)
  assert.match(src, /<EmptyState\b/)
})

test("BoardCardItem resets nested bcard box so cards have a single border", () => {
  const src = read("../../apps/openboard/src/board/card/BoardCardItem.tsx")
  assert.match(src, /<Card padding="compact">/)
  assert.match(read("../../apps/openboard/src/board/card/board.css"), /\[data-obc~="bcard"\] { border: 0/)
  assert.match(read("../../apps/openboard/src/board/card/board.css"), /\[data-obc~="bcard"\] {[^}]*margin: 0/)
  assert.match(read("../../apps/openboard/src/board/card/board.css"), /\[data-obc~="bcard"\] {[^}]*padding: 0/)
})

test("RoadmapView uses SkeletonList, ErrorState, EmptyState, and non-growing filter scroll", () => {
  const src = read("../../apps/openboard/src/board/RoadmapView.tsx")
  assert.match(src, /<SkeletonList\b/)
  assert.doesNotMatch(src, /Loading roadmap…/)
  assert.match(src, /<ErrorState\b/)
  assert.match(src, /<EmptyState\b/)
  assert.match(src, /flexGrow:\s*0,\s*flexShrink:\s*0/)
})

test("CardDetailSheet deduplicates title, renders markdown, moves attachments below body, and uses skeletons", () => {
  const src = read("../../apps/openboard/src/board/CardDetailSheet.tsx")
  assert.match(src, /<SkeletonCard\b/)
  assert.doesNotMatch(src, /Loading card…/)
  assert.match(src, /<ErrorState\b/)
  assert.match(src, /<MarkdownBody\b/)
  assert.match(src, /Platform\.OS !== "web" \? <Text[^>]*>\{title\}<\/Text> : null/)
  const summaryIdx = src.indexOf("<MarkdownBody")
  const attachIdx = src.indexOf("<AttachmentList")
  assert.ok(summaryIdx > 0 && attachIdx > summaryIdx, "AttachmentList must render below MarkdownBody")
  assert.match(src, /Choose an option/)
})

test("ViewsMenu and SetupCard use shared WS0 button/card styling", () => {
  const views = read("../../apps/openboard/src/board/ViewsMenu.tsx")
  assert.match(views, /className: "btn btn-secondary btn-sm"/)
  const setup = read("../../apps/openboard/src/board/SetupCard.tsx")
  assert.match(setup, /<Card\b/)
  assert.match(setup, /<Button\b/)
})

test("markdown parser starts a list right after a paragraph or code fence", () => {
  for (const src of ["Intro\n- a", "Intro\n1. a", "Intro\n```\nx\n```\n- a"]) {
    const blocks = parseMarkdownBlocks(src)
    assert.equal(blocks.at(-1)?.kind, "list", src)
    assert.deepEqual(blocks.at(-1)?.items, ["a"], src)
  }
})

test("board padding follows the shared --page-pad-x and phone filter chips wrap instead of clipping", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  assert.match(css, /\.board-pad, \[data-board-cols\] > div \{ padding-inline: var\(--page-pad-x\)/)
  assert.match(css, /\.surface > \.page-head \{[^}]*padding-inline: var\(--page-pad-x\)/)
  assert.doesNotMatch(css, /padding-inline: (28|16)px/)
  assert.match(css, /@media \(max-width: 599px\) \{[^@]*\[data-filter-sheet\][^@]*flex-wrap: wrap/)
})

test("phone column tabs wrap instead of clipping at the right edge", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const phone = css.slice(css.indexOf("@media (max-width: 599px) {"))
  assert.match(phone, /:is\([^)]*\[data-col-switch\][^)]*\) \{ overflow: visible; \}/)
  assert.match(phone, /:is\([^)]*\[data-col-switch\][^)]*\) > div \{[^}]*flex-wrap: wrap; width: 100%/)
  assert.match(phone, /\[data-col-switch\] \[role="tablist"\] \{ flex-wrap: wrap;/)
})

test("phone board keeps the shared top page padding and tightens setup spacing so both column tab rows sit above the bottom bar", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const phone = css.slice(css.indexOf("@media (max-width: 599px) {"))
  assert.doesNotMatch(css, /padding-top: 0/)
  assert.match(css, /\.ob-page-body \{ padding-block: var\(--page-pad-y\); \}/)
  assert.match(css, /\.surface \{ gap: 12px; \}/)
  assert.match(phone, /\.surface:has\(> \[data-board\]\) \{ gap: 8px; \}/)
  assert.match(phone, /\[data-setup\], \[data-obc~="su-steps"\] \{ gap: 4px; \}/)
})

test("nested bcard reset outranks legacy .bcard rules loaded later in shell.css", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  assert.match(css, /\.bcard\[data-obc~="bcard"\] \{ border: 0/)
  assert.match(css, /\.bcard\[data-obc~="bcard"\]:hover \{ box-shadow: none; \}/)
  assert.doesNotMatch(css, /^\[data-obc~="bcard"\](:hover)? \{ (border|box-shadow): (0|none)/m)
})

test("board rows and native page inset keep their cross-platform styles", () => {
  const src = (f: string) => read(`../../apps/openboard/src/${f}`)
  const rows: [string, string, RegExp][] = [
    ["board/BoardView.tsx", "bv-countrow", /flexDirection: "row"/],
    ["board/BoardView.tsx", "bv-row", /flexDirection: "row"/],
    ["board/BoardView.tsx", "bv-wrap", /flexWrap: "wrap"/],
    ["board/BoardView.tsx", "bv-colhead", /justifyContent: "space-between"/],
    ["board/RoadmapView.tsx", "rm-row", /flexDirection: "row"/],
    ["board/RoadmapView.tsx", "rm-head", /justifyContent: "space-between"/],
    ["board/RoadmapView.tsx", "rm-wrap", /flexWrap: "wrap"/],
    ["board/SetupCard.tsx", "su-head", /flexWrap: "wrap"/],
    ["board/SetupCard.tsx", "su-title", /flexDirection: "row"/],
    ["board/SetupCard.tsx", "su-step", /flexWrap: "wrap"/],
    ["board/CardDetailSheet.tsx", "cd-wrap", /flexWrap: "wrap"/],
  ]
  for (const [file, cls, want] of rows) {
    const lines = src(file).split("\n").filter((l) => l.includes(`domClass("${cls}")`) || l.includes(`domClass("${cls} `))
    assert.ok(lines.length, `${cls} in ${file}`)
    for (const line of lines) {
      const ref = line.match(/\b(rowStyle|row|between|wrap)\b(?![-\w])\s*(?:: undefined)?\s*\}?\s*>/)?.[1]
      const decl = ref ? src(file).match(new RegExp(`\\b${ref} = \{[^}]*\}`))?.[0] ?? "" : ""
      const spread = [...`${line} ${decl}`.matchAll(/\.\.\.(rowStyle|row|between|wrap)\b/g)].map((m) => src(file).match(new RegExp(`\\b${m[1]} = \\{[^}]*\\}`))?.[0] ?? "").join(" ")
      assert.match(`${line} ${decl} ${spread}`, want, `${cls} in ${file}`)
    }
  }
  const board = src("app/board.tsx")
  for (const line of board.split("\n").filter((l) => l.includes('domClass("board-pad")'))) assert.match(line, /paddingHorizontal/)
})

test("native row styles are not shadowed by map callback parameters", () => {
  for (const file of ["BoardView.tsx", "RoadmapView.tsx", "SetupCard.tsx", "CardDetailSheet.tsx"]) {
    const text = read(`../../apps/openboard/src/board/${file}`)
    for (const name of new Set([...text.matchAll(/const (\w+) = \{ flexDirection: "row"/g)].map((m) => m[1]))) {
      assert.doesNotMatch(text, new RegExp(`\\.map\\(\\(\\s*${name}\\b`), `${name} in ${file} is a row style and a map parameter`)
    }
  }
})

test("phone column tab list is width-bounded so its wrapped tabs stay inside the viewport", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const phone = css.slice(css.indexOf("@media (max-width: 599px) {"))
  assert.match(phone, /\[data-col-switch\] \[role="tablist"\] \{[^}]*max-width: 100%[^}]*min-width: 0/)
})

test("Board, drawer and setup rules live outside foundation.css and load after the legacy shell rules", async () => {
  const foundation = read("../../src/web/app/foundation/foundation.css")
  assert.doesNotMatch(foundation, /bcard|board-pad|col-switch|filter-sheet|data-obc~="(bv|rm|su|cd)-|\.drawer|\.md\b|setup/)
  const { pageAssets } = await import("../../src/web/generated.ts")
  const shell = pageAssets["/shell.css"]!.body
  const reset = shell.search(/\.bcard\[data-obc~="?bcard"?\]\s*\{/)
  const legacy = shell.search(/\.bcard,\s*\.row\s*\{/)
  assert.ok(legacy >= 0 && reset > legacy, "bcard reset follows legacy .bcard rules in /shell.css")
  assert.match(shell, /\[data-col-switch\] \[role="tablist"\] \{[^}]*max-width:\s*100%/)
  assert.doesNotMatch(pageAssets["/expo.css"]!.body, /bcard|board-pad|col-switch/)
})

test("card drawer, board markdown and Done menu rules do not leak into other screens", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  assert.doesNotMatch(css, /(^|\n)\.drawer /)
  assert.match(css, /\[data-testid="card-detail"\] \.drawer-idrow \{/)
  assert.match(css, /\[data-testid="card-detail"\] \.drawer-foot \{/)
  assert.doesNotMatch(css, /(^|\n|, )\.md[\s,{.-]/)
  assert.match(css, /\[data-obc~="md"\] \{ display: flex/)
  assert.match(css, /\[data-done-menu\]\.menu \{[^}]*position: static/)
})

test("Save view action row does not reuse the legacy absolute .view-actions dropdown class", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const menu = read("../../apps/openboard/src/board/ViewsMenu.tsx")
  assert.doesNotMatch(css, /(^|\n|, )\.view-actions\b/)
  assert.doesNotMatch(menu, /className="view-actions"/)
  assert.match(css, /\.view-save-actions \{ display: flex/)
  assert.match(menu, /className="view-save-actions"/)
})

test("native Linked separator uses the theme border color", () => {
  const src = read("../../apps/openboard/src/board/links/LinkedSection.tsx")
  assert.match(src, /borderTopWidth: 1, borderTopColor: theme\.colors\.border/)
})

test("phone active board column fills the padded width instead of staying 300px", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const phone = css.slice(css.indexOf("@media (max-width: 599px) {"), css.indexOf("\n}\n", css.indexOf("@media (max-width: 599px) {")))
  assert.match(phone, /\[data-board\] \.bcol\[data-stage\] \{[^}]*width: 100%;[^}]*flex: 1 1 auto/)
})
