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
  assert.match(read("../../apps/openboard/src/board/card/board.css"), /width:\s*248px|width:\s*260px/)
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
  assert.match(src, /<Card padding="compact"[\s>]/)
  const css = read("../../apps/openboard/src/board/card/board.css")
  assert.match(css, /\[data-obc~="bcard"\]\s*\{\s*border:\s*0/)
  assert.match(css, /\[data-obc~="bcard"\]\s*\{[^}]*margin:\s*0/)
  assert.match(css, /\[data-obc~="bcard"\]\s*\{[^}]*padding:\s*0/)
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
  assert.match(src, /className="drawer-title"[^>]*>\{title\}</)
  assert.match(src, /!web \? <Text[\s\S]*?>\{title\}<\/Text>/)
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

test("board padding follows the shared --page-pad-x and phone chips scroll in one row", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  assert.match(css, /\.board-pad,\s*\[data-board-cols\]\s*>\s*div\s*\{\s*padding-inline:\s*0/)
  assert.match(css, /\.surface\s*>\s*\.page-head\s*\{[^}]*padding-inline:\s*0/)
  assert.doesNotMatch(css, /padding-inline:\s*(28|16)px/)
  const phone = css.slice(css.search(/@media\s*\(max-width:\s*479px\)/))
  assert.match(phone, /\[data-filter-sheet\][^@]*overflow-x:\s*auto/)
  assert.match(phone, /\[data-filter-sheet\]\s*>\s*div[^@]*flex-wrap:\s*nowrap/)
})

test("phone column tabs scroll as one chip row instead of wrapping", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const phone = css.slice(css.search(/@media\s*\(max-width:\s*479px\)/))
  assert.match(phone, /\[data-col-switch\]\s*\[role="tablist"\]\s*\{[^}]*flex-wrap:\s*nowrap/)
  assert.doesNotMatch(phone, /\[data-col-switch\]\s*\[role="tablist"\]\s*\{\s*flex-wrap:\s*wrap/)
  assert.match(phone, /\[data-col-switch\]\{[^}]*overflow-x:\s*auto/)
})

test("phone board keeps the shared top page padding and tightens setup spacing so both column tab rows sit above the bottom bar", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const shell = read("../../src/web/app/foundation/shell.css")
  const phone = css.slice(css.search(/@media\s*\(max-width:\s*479px\)/))
  assert.doesNotMatch(css, /padding-top:\s*0/)
  assert.match(shell, /\.screen \{[^}]*padding: var\(--page-pad-y\) var\(--page-pad-x\)/)
  assert.match(css, /\.ob-page-body\s*\{\s*padding-block:\s*0/)
  assert.match(css, /\.board-filters-row\{[^}]*flex-direction:\s*row/)
  assert.match(css, /\.surface\s*\{\s*gap:\s*12px/)
  assert.match(phone, /\.surface:has\(>\s*\[data-board\]\)\s*\{\s*gap:\s*8px/)
  assert.match(phone, /\[data-setup\],\s*\[data-obc~="su-steps"\]\s*\{\s*gap:\s*4px/)
})

test("nested bcard reset outranks legacy .bcard rules loaded later in shell.css", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  assert.match(css, /\.bcard\[data-obc~="bcard"\]\s*\{\s*border:\s*0/)
  assert.match(css, /\.bcard\[data-obc~="bcard"\]:hover\s*\{\s*box-shadow:\s*none/)
  assert.doesNotMatch(css, /^\[data-obc~="bcard"\](:hover)?\s*\{\s*(border|box-shadow):\s*(0|none)/m)
})
test("board rows and native page inset keep their cross-platform styles", () => {
  const src = (f: string) => read(`../../apps/openboard/src/${f}`)
  const css = read("../../apps/openboard/src/board/card/board.css")
  const rows: [string, string, RegExp][] = [
    ["board/BoardView.tsx", "bv-countrow", /flex-direction:\s*row|flexDirection:\s*"row"/],
    ["board/BoardView.tsx", "bv-row", /flex-direction:\s*row|flexDirection:\s*"row"/],
    ["board/BoardView.tsx", "bv-wrap", /flex-wrap:\s*wrap|flexWrap:\s*"wrap"/],
    ["board/BoardView.tsx", "bv-colhead", /justify-content:\s*space-between|justifyContent:\s*"space-between"/],
    ["board/RoadmapView.tsx", "rm-row", /flex-direction:\s*row|flexDirection:\s*"row"/],
    ["board/RoadmapView.tsx", "rm-head", /justify-content:\s*space-between|justifyContent:\s*"space-between"/],
    ["board/RoadmapView.tsx", "rm-wrap", /flex-wrap:\s*wrap|flexWrap:\s*"wrap"/],
    ["board/SetupCard.tsx", "su-head", /flex-wrap:\s*wrap|flexWrap:\s*"wrap"/],
    ["board/SetupCard.tsx", "su-title", /flex-direction:\s*row|flexDirection:\s*"row"/],
    ["board/SetupCard.tsx", "su-step", /flex-wrap:\s*wrap|flexWrap:\s*"wrap"/],
    ["board/CardDetailSheet.tsx", "cd-wrap", /flex-wrap:\s*wrap|flexWrap:\s*"wrap"/],
  ]
  for (const [file, cls, want] of rows) {
    const lines = src(file).split("\n").filter((l) => l.includes(`domClass("${cls}")`) || l.includes(`domClass("${cls} `))
    assert.ok(lines.length, `${cls} in ${file}`)
    const cssHit = css.includes(`[data-obc~="${cls}"]`) && want.test(css)
    for (const line of lines) {
      const ref = line.match(/\b(rowStyle|row|between|wrap)\b(?![-\w])\s*(?:: undefined)?\s*\}?\s*>/)?.[1]
      const decl = ref ? src(file).match(new RegExp(`\\b${ref} = \{[^}]*\}`))?.[0] ?? "" : ""
      const spread = [...`${line} ${decl}`.matchAll(/\.\.\.(rowStyle|row|between|wrap)\b/g)].map((m) => src(file).match(new RegExp(`\\b${m[1]} = \\{[^}]*\\}`))?.[0] ?? "").join(" ")
      assert.ok(want.test(`${line} ${decl} ${spread}`) || cssHit, `${cls} in ${file}`)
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

test("phone column tab list scrolls as chips with a bounded min-width", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const phone = css.slice(css.search(/@media\s*\(max-width:\s*479px\)/))
  assert.match(phone, /\[data-col-switch\]\s*\[role="tablist"\]\s*\{[^}]*flex-wrap:\s*nowrap[^}]*min-width:\s*0/)
})

test("Board, drawer and setup rules live outside foundation.css and load after the legacy shell rules", async () => {
  const foundation = read("../../src/web/app/foundation/foundation.css")
  assert.doesNotMatch(foundation, /bcard|board-pad|col-switch|filter-sheet|data-obc~="(bv|rm|su|cd)-|\.drawer|\.md\b|setup/)
  const { pageAssets } = await import("../../src/web/generated.ts")
  const shell = pageAssets["/shell.css"]!.body
  const reset = shell.search(/\.bcard\[data-obc~="?bcard"?\]\s*\{/)
  const legacy = shell.search(/\.bcard,\s*\.row\s*\{/)
  assert.ok(legacy >= 0 && reset > legacy, "bcard reset follows legacy .bcard rules in /shell.css")
  assert.match(shell, /\[data-col-switch\]\s*\[role="tablist"\]\s*\{[^}]*min-width:\s*0/)
  assert.doesNotMatch(pageAssets["/expo.css"]!.body, /bcard|board-pad|col-switch/)
})

test("card drawer, board markdown and Done menu rules do not leak into other screens", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  assert.doesNotMatch(css, /(^|\n)\.drawer /)
  assert.match(css, /\[data-testid="card-detail"\]\s*\.drawer-idrow\s*\{/)
  assert.match(css, /\[data-testid="card-detail"\]\s*\.drawer-foot\s*\{/)
  assert.doesNotMatch(css, /(^|\n|, )\.md[\s,{.-]/)
  assert.match(css, /\[data-obc~="md"\]\s*\{\s*display:\s*flex/)
  assert.match(css, /\[data-done-menu\]\.menu\s*\{[^}]*position:\s*static/)
})

test("Save view action row does not reuse the legacy absolute .view-actions dropdown class", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const menu = read("../../apps/openboard/src/board/ViewsMenu.tsx")
  assert.doesNotMatch(css, /(^|\n|, )\.view-actions\b/)
  assert.doesNotMatch(menu, /className="view-actions"/)
  assert.match(css, /\.view-save-actions\s*\{\s*display:\s*flex/)
  assert.match(menu, /className="view-save-actions"/)
})

test("native Linked separator uses the theme border color", () => {
  const src = read("../../apps/openboard/src/board/links/LinkedSection.tsx")
  assert.match(src, /borderTopWidth: 1, borderTopColor: theme\.colors\.border/)
})

test("phone active board column fills the padded width instead of staying 300px", () => {
  const css = read("../../apps/openboard/src/board/card/board.css")
  const phone = css.slice(css.search(/@media\s*\(max-width:\s*479px\)/))
  assert.match(phone, /\[data-board\]\s*\.bcol\[data-stage\]\s*\{[^}]*width:\s*100%[^}]*flex:\s*1 1 auto/)
})