import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { logHello, takeLog } from "../../src/web/app/log/bus.ts"
import { applyHeldSse, applyLog, catchUp, deletedNote, elapsedMs, exportCommand, exportMarkdown, freshToolFails, gateNote, headerMeta, helloCatchUp, holdLoadingSse, jumpText, liveOutcome, LOG_CAP, LOG_CUT, LOG_ERR, LOG_LEG, LOG_RO, logFollow, logGap, mergeFetched, mergePage, mergeSse } from "../../src/web/app/log/log-state.ts"
import { isSensitiveReadPath } from "../../src/session-log/redact.ts"
import { accessName, formatMs, groupItems, liveMs, milestoneText, splitTarget, toolFace, toolHeld, toolTail, toolVerb } from "../../src/web/app/log/tools.ts"
import type { LogLine } from "../../src/session-log/types.ts"

const line = (row: LogLine): LogLine => row

const viewBundle = join(mkdtempSync(join(tmpdir(), "ob-log-")), "parts.mjs")
await build({
  stdin: {
    contents: `export { h, render } from "preact"
export { LogBlocks } from "./src/web/app/log/parts.tsx"
export { Markdown, mdBlocks, linkHrefs, LINK_REL, LINK_TARGET } from "./src/web/app/log/md.ts"
export { armCss } from "./src/web/app/log/entry.tsx"
export { ToastHost } from "./src/web/app/ui/toast.tsx"
`,
    resolveDir: new URL("../..", import.meta.url).pathname,
    sourcefile: "parts-entry.ts",
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "browser",
  outfile: viewBundle,
  jsx: "automatic",
  jsxImportSource: "preact",
  external: [],
})
const uiMod = await import(viewBundle)

test("http and sse share one cursor, reconnects catch up, and a stuck tail stops", () => {
  const row = (id: string): LogLine => ({ ts: "t", id, type: "text", add: id })
  const sse = mergeSse(10, [row("a")], { from: 10, next: 20, lines: [row("b")] })
  assert.equal(sse.refetch, false)
  assert.equal(sse.cursor, 20)
  const stale = mergePage(20, sse.lines, { next: 15, lines: [row("b")] }, false)
  assert.equal(stale.stop, true)
  assert.equal(stale.cursor, 20)
  assert.equal(stale.lines.length, 2)
  const gap = mergeSse(20, sse.lines, { from: 30, next: 40, lines: [row("c")] })
  assert.equal(gap.refetch, true)
  assert.equal(gap.cursor, 20)
  assert.equal(catchUp(20, 4, 4), 20)
  assert.equal(catchUp(20, 5, 4), 20)
  const stuck = mergePage(20, sse.lines, { next: 20, lines: [] }, false)
  assert.equal(stuck.stop, true)
  assert.equal(logGap(20, { from: 20, next: 21 }), false)
})

test("ended sessions freeze duration and announce the real outcome", () => {
  const start = "2026-06-01T00:00:00.000Z"
  const end = "2026-06-01T00:00:12.000Z"
  assert.equal(elapsedMs(start, end, false, Date.parse(end) + 60_000), 12_000)
  assert.equal(elapsedMs(start, end, true, Date.parse(start) + 3000), 3000)
  assert.equal(liveOutcome("builder", "failed", "T-21"), "builder stopped.")
  assert.equal(liveOutcome("builder", "advanced", "T-21"), "builder finished.")
  assert.equal(liveOutcome("builder", "advanced", "T-21", "submit"), "builder finished. T-21 submitted for review.")
  assert.equal(liveOutcome("builder", "advanced", "T-21", "verify"), "builder finished. T-21 verified.")
  assert.equal(liveOutcome("builder", "advanced", "T-21", "answer"), "builder finished. T-21 answered.")
  assert.equal(liveOutcome("builder", "idle", "T-21"), "builder stopped: idle.")
  assert.equal(liveOutcome("builder", "interrupted", "T-21"), "builder interrupted.")
  assert.equal(liveOutcome("builder", "neutral", "T-21"), "builder ended.")
})

test("activity and transcript tool rows collapse on callID", () => {
  const parts = applyLog([
    line({ ts: "t", id: "call-9", type: "tool", tool: "read", status: "completed", target: "src/a.ts" }),
    line({ ts: "t", id: "call-9", type: "tool", tool: "read", status: "completed", target: "src/a.ts", output: "body" }),
  ], false)
  assert.equal(parts.filter((part) => part.k === "tool").length, 1)
})

test("tool verbs, path split and durations", () => {
  assert.equal(toolVerb("read", false), "Read")
  assert.equal(toolVerb("read", true), "Reading")
  assert.equal(toolVerb("bash", true), "Running")
  assert.equal(toolVerb("glob", false), "Find")
  assert.equal(toolVerb("list", false), "List")
  assert.equal(toolVerb("websearch", false), "Web search")
  assert.equal(toolVerb("todoread", false), "")
  assert.deepEqual(splitTarget("src/net/fetch.ts"), { dir: "src/net/", base: "fetch.ts" })
  assert.deepEqual(splitTarget("package.json"), { dir: "", base: "package.json" })
  assert.equal(formatMs(100), "0.1s")
  assert.equal(formatMs(4200), "4.2s")
  assert.equal(formatMs(12000), "12s")
})

test("accessible names keep the visible words", () => {
  assert.equal(accessName({
    tool: "read", status: "completed", target: "src/net/fetch.ts", meta: "7 lines", ms: 100,
  }), "Read src/net/fetch.ts, 7 lines, 0.1s, done")
  assert.equal(accessName({
    tool: "bash", status: "error", target: "npm test -- fetch", meta: "exit 1", ms: 4200,
  }), "Bash npm test -- fetch, exit 1, 4.2s, failed")
  const grouped = groupItems([
    item("read", "a/fetch.ts"),
    item("read", "a/fetch.test.ts"),
    item("read", "a/errors.ts"),
    item("read", "a/retry.ts"),
  ])
  assert.equal(grouped.length, 1)
  assert.equal(grouped[0]?.k, "group")
  if (grouped[0]?.k === "group") assert.equal(grouped[0].name, "Read 4 files: fetch.ts, fetch.test.ts +2, 0.4s")
})

test("grouping keeps writes alone and collapses todos", () => {
  const rows = groupItems([
    item("read", "a.ts"),
    item("bash", "npm test"),
    item("read", "b.ts"),
    item("grep", "pat"),
    item("glob", "*.ts"),
    item("edit", "a.ts"),
    item("edit", "a.ts"),
    item("todowrite", "1 of 2"),
    item("todowrite", "2 of 2"),
    item("todoread", "list"),
  ])
  assert.deepEqual(rows.map((row) => row.k === "group" ? row.family : row.u), ["read", "bash", "read", "search", "edit", "edit", "todowrite"])
  const legacy = groupItems([
    item("edit", "a.ts", 10),
    item("edit", "a.ts", 20),
    item("edit", "a.ts", 30),
  ], true)
  assert.equal(legacy.length, 1)
  if (legacy[0]?.k === "group") assert.match(legacy[0].verb, /3 edits/)
})

test("board calls become milestone lines unless they failed", () => {
  assert.equal(milestoneText("board_claim", { target: "T-21", input: "step: build" }), "Claimed T-21 · step build")
  assert.equal(milestoneText("board_submit", { target: "T-21" }), "Submitted T-21 for review")
  assert.equal(milestoneText("board_hold", { target: "T-21" }), "Held T-21")
  assert.equal(milestoneText("board_hold", { target: "T-21", title: "waiting on CI" }), "Held T-21: waiting on CI")
  assert.equal(milestoneText("board_note", { title: "Ship notes" }), "Noted: Ship notes")
  assert.equal(milestoneText("board_block", { target: "T-21", meta: "question", title: "which host?" }), "Asked a question on T-21")
  assert.equal(milestoneText("board_block", { target: "T-21", input: "reason: flaky network" }), "Held T-21: flaky network")
  assert.equal(milestoneText("board_claim", { target: "T-21", status: "error" }), "")
  assert.equal(milestoneText("board_claim", { status: "running", target: "T-21", title: "build" }), "")
  assert.equal(milestoneText("board_claim", {}), "")
  const failed = applyLog([
    line({ ts: "t", id: "b1", type: "tool", tool: "board_submit", status: "running", target: "T-21" }),
    line({ ts: "t", id: "b1", type: "tool", tool: "board_submit", status: "error", target: "T-21", err: "rejected" }),
  ], false)
  assert.equal(failed.some((part) => part.k === "milestone"), false)
  assert.equal(failed.length, 1)
  assert.equal(failed[0]?.k === "tool" ? failed[0].s : "", "error")
  assert.equal(failed[0]?.k === "tool" ? failed[0].err : "", "rejected")
})

test("markdown blocks and http links", () => {
  const { mdBlocks, linkHrefs, LINK_REL, LINK_TARGET } = uiMod
  const blocks = mdBlocks("Hello\n\n# Title\n\n- one\n- two\n\n1. first\n\n```ts\nconst n = 1\n\nnext\n```\n")
  assert.deepEqual(blocks.map((block) => block.type), ["p", "h", "ul", "ol", "code"])
  const mixed = mdBlocks("- a\n- b\n1. c\n2. d\n- e")
  assert.deepEqual(mixed.map((block) => block.type), ["ul", "ol", "ul"])
  assert.deepEqual(mixed.map((block) => block.type === "ul" || block.type === "ol" ? block.items.length : 0), [2, 2, 1])
  assert.equal(LINK_TARGET, "_blank")
  assert.equal(LINK_REL, "noopener noreferrer")
  const view = readFileSync(new URL("../../src/web/app/log/md.ts", import.meta.url), "utf8")
  assert.match(view, /href: match\[2\] \|\| match\[0\], target: LINK_TARGET, rel: LINK_REL \}, match\[1\] \|\| match\[0\]/)
  const code = blocks.find((block) => block.type === "code")
  assert.equal(code && code.type === "code" ? code.text : "", "const n = 1\n\nnext")
  assert.equal(linkHrefs("see https://example.com/a and javascript:alert(1)").join(","), "https://example.com/a")
})

test("log state merges lines, spots gaps and exports markdown", () => {
  const lines: LogLine[] = [
    line({ ts: "t", id: "p1", type: "text", add: "Hello " }),
    line({ ts: "t", id: "p1", type: "text", add: "there", end: true }),
    line({ ts: "t", id: "r1", type: "reasoning", start: true }),
    line({ ts: "t", id: "r1", type: "reasoning", add: "think", end: true, ms: 12000 }),
    line({ ts: "t", id: "c1", type: "tool", tool: "bash", status: "running", target: "npm test" }),
    line({ ts: "t", id: "c1", type: "tool", tool: "bash", status: "error", target: "npm test", err: "exit", exit: 1, ms: 4200 }),
    line({ ts: "t", id: "s1", type: "step", n: 1 }),
  ]
  const open = applyLog(lines, false)
  assert.equal(open.find((part) => part.k === "text")?.x, "Hello there")
  assert.equal(open.find((part) => part.k === "tool")?.s, "error")
  const stopped = applyLog([line({ ts: "t", id: "c2", type: "tool", tool: "read", status: "running", target: "a.ts" })], true)
  assert.equal(stopped[0]?.k === "tool" ? stopped[0].s : "", "stopped")
  assert.equal(logGap(10, { from: 10, next: 12 }), false)
  assert.equal(logGap(10, { from: 8, next: 12 }), true)
  const md = exportMarkdown({ role: "builder", card: "T-21", model: "gpt-5.5" }, open)
  assert.match(md, /# builder on T-21/)
  assert.match(md, /Hello there/)
  assert.match(md, /_Thought for 12s_/)
  assert.match(md, /Bash `npm test` · failed: exit/)
  assert.doesNotMatch(md, /think/)
  const head = { role: "builder", card: "T-21", model: "gpt-5.5", state: "done", steps: 4, tokens: { input: 1200, output: 300 }, cost: 0.02 }
  const meta = headerMeta(head, "1s", [])
  assert.match(meta, /gpt-5\.5/)
  assert.match(meta, /4 steps/)
  assert.match(meta, /1\.5k tokens/)
  assert.match(meta, /\$0\.02/)
  const copied = exportMarkdown(head, open)
  assert.match(copied, /1\.5k tokens/)
  assert.match(copied, /\$0\.02/)
  const fromSteps = headerMeta({ model: "gpt-5.5" }, "", [
    line({ ts: "t", id: "s1", type: "step", n: 1, tokens: { input: 1000, output: 500 }, cost: 0.01 }),
    line({ ts: "t", id: "s2", type: "step", n: 2, tokens: { input: 200, output: 300 }, cost: 0.01 }),
  ])
  assert.match(fromSteps, /2k tokens/)
  assert.match(fromSteps, /\$0\.02/)
})

test("new tool failures are announced once and retention copy uses keep_days", () => {
  const bash = { k: "tool" as const, id: "b", u: "bash", s: "error" as const, g: "npm test" }
  const first = freshToolFails(null, [bash])
  assert.equal(first.text, "")
  const again = freshToolFails(new Set(first.ids), [bash])
  assert.equal(again.text, "")
  const next = freshToolFails(new Set(first.ids), [bash, { ...bash, id: "c", g: "npm run lint" }])
  assert.equal(next.text, "Bash failed: npm run lint.")
  assert.equal(deletedNote(9), "Logs are kept for 9 days (observability.keep_days). The card's timeline still lists this session's tool calls.")
  assert.match(deletedNote(Number.NaN), /14 days/)
})

test("an SSE append that arrives while the first fetch is in flight is kept", () => {
  const row = (id: string): LogLine => ({ ts: "t", id, type: "text", add: id })
  const event = { session: "ses", from: 10, next: 20, lines: [row("live")] }
  assert.equal(holdLoadingSse("ready", "ses", event), null)
  assert.equal(holdLoadingSse("loading", "other", event), null)
  const held = holdLoadingSse("loading", "ses", event)
  assert.equal(held, event)
  const page = mergeFetched(0, [], 0, { next: 10, lines: [row("page")] }, true)
  const caught = applyHeldSse(page.cursor, page.lines, held)
  assert.equal(caught.refetch, false)
  assert.equal(caught.cursor, 20)
  assert.deepEqual(caught.lines.map((line) => line.type === "text" ? line.add : ""), ["page", "live"])
  const gap = applyHeldSse(page.cursor, page.lines, { session: "ses", from: 40, next: 50, lines: [row("late")] })
  assert.equal(gap.refetch, true)
  assert.deepEqual(gap.lines, page.lines)
})

test("an append during a fetch wins and a hello catch-up ignores a steady revision", () => {
  const row = (id: string): LogLine => ({ ts: "t", id, type: "text", add: id })
  const live = [row("a"), row("b"), row("c")]
  const raced = mergeFetched(30, live, 10, { next: 20, lines: [row("b")] }, false)
  assert.equal(raced.stop, true)
  assert.equal(raced.retry, false)
  assert.equal(raced.cursor, 30)
  assert.deepEqual(raced.lines, live)
  const hello = helloCatchUp(30)
  assert.equal(hello.refetch, true)
  assert.equal(hello.cursor, 30)
  const before = logHello.value
  takeLog("event: hello\ndata: {\"seq\":4}\n")
  assert.equal(logHello.value, before + 1)
  takeLog("event: log\ndata: {\"session\":\"s\",\"from\":1,\"next\":2,\"lines\":[]}\n")
  assert.equal(logHello.value, before + 1)
})

test("follow pauses when scrolled up and the tool face covers clip, secrets and stopped", () => {
  assert.equal(logFollow(10, 400, 100), false)
  assert.equal(logFollow(251, 400, 100), false)
  assert.equal(logFollow(252, 400, 100), true)
  assert.equal(logFollow(280, 400, 100), true)
  assert.equal(logFollow(368, 400, 100), true)
  assert.equal(LOG_ERR, "Couldn't load this log. The board server didn't answer.")
  assert.equal(LOG_RO, "Thinking and tool output are hidden on read-only links.")
  assert.equal(LOG_LEG, "Recorded before full logs: tool calls only, no input or output. Messages were cut at 200 characters.")
  assert.equal(LOG_CUT, "Cut at 200 characters when recorded.")
  assert.equal(LOG_CAP, "Log capped at 2 MB. Later tool calls are listed without output.")
  assert.equal(gateNote({ text: true, reasoning: true, output: true }), "")
  assert.equal(gateNote({ text: false, reasoning: false, output: false }), "Not recorded: agent messages, thinking, tool output. Add text, reasoning or output to observability.show in .board/config.yaml.")
  assert.equal(gateNote({ text: false, reasoning: false, output: true }), "Not recorded: agent messages, thinking. Add text or reasoning to observability.show in .board/config.yaml.")
  assert.equal(gateNote({ text: true, reasoning: true, output: false }), "Not recorded: tool output. Add output to observability.show in .board/config.yaml.")
  for (const target of [".env", "secrets/api.yaml", "id_ed25519", "a.pem", "credentials.json"]) {
    assert.equal(isSensitiveReadPath(target), true)
    assert.equal(toolHeld({ id: "r", u: "read", s: "completed", g: target, secret: true }), true)
  }
  const long = `${"d.d/".repeat(80)}secret.pem`
  assert.ok(long.length > 300)
  assert.equal(long.slice(0, 300).endsWith(".pem"), false)
  assert.equal(toolHeld({ id: "r", u: "read", s: "completed", g: long.slice(0, 300), secret: true }), true)
  assert.equal(toolHeld({ id: "r", u: "read", s: "completed", g: "src/a.ts" }), false)
  assert.equal(toolTail({ id: "b", u: "bash", s: "completed", g: "npm test", output: "ok", c: "212 lines" }), "Showing first 3 KB and last 1 KB · 212 lines hidden")
  assert.equal(toolTail({ id: "e", u: "read", s: "completed", g: ".env", secret: true }), "Output not kept for this file.")
  assert.equal(toolFace({ id: "s", u: "read", s: "stopped", g: "a.ts", ms: 40 }), "Read a.ts stopped")
})

test("legacy sse does not move the cursor and the first live append survives the next page", () => {
  const row = (id: string): LogLine => ({ ts: "t", id, type: "text", add: id })
  const legacy = mergeFetched(0, [], 0, { next: 0, legacy: true, lines: [row("old")] }, true)
  assert.equal(legacy.cursor, 0)
  const sse = mergeSse(legacy.cursor, legacy.lines, { from: 0, next: 40, lines: [row("live")] }, true)
  assert.equal(sse.refetch, true)
  assert.equal(sse.cursor, 0)
  assert.deepEqual(sse.lines, legacy.lines)
  const tail = mergeFetched(40, [row("old"), row("live")], 40, { next: 40, legacy: false, lines: [] }, false, true)
  assert.equal(tail.retry, true)
  assert.equal(tail.cursor, 0)
  const live = mergeFetched(0, legacy.lines, 0, { next: 40, legacy: false, lines: [row("old"), row("live")] }, true, true)
  assert.equal(live.retry, false)
  assert.equal(live.cursor, 40)
  assert.deepEqual(live.lines.map((item) => item.type === "text" ? item.add : ""), ["old", "live"])
})

test("a changed transcript generation resets from offset 0 and fallback pages keep growing", () => {
  const row = (id: string): LogLine => ({ ts: "t", id, type: "text", add: id })
  const first = mergeFetched(0, [], 0, { next: 80, lines: [row("a")], gen: "g1", fb: 1 }, true)
  assert.equal(first.gen, "g1")
  assert.equal(first.fb, 1)
  assert.equal(first.cursor, 80)
  const swapped = mergeFetched(80, first.lines, 80, { next: 10, lines: [row("b")], gen: "g2", reset: true }, false, false, "g1", 1)
  assert.equal(swapped.retry, true)
  assert.equal(swapped.cursor, 0)
  assert.equal(swapped.lines.length, 0)
  assert.equal(swapped.gen, "g2")
  const replaced = mergeFetched(0, [], 0, { next: 10, lines: [row("b")], gen: "g2", reset: true }, true, false, "g1")
  assert.deepEqual(replaced.lines.map((item) => item.type === "text" ? item.add : ""), ["b"])
  assert.equal(replaced.cursor, 10)
  const sse = mergeSse(10, replaced.lines, { from: 10, next: 12, lines: [row("c")], gen: "g3" }, false, "g2")
  assert.equal(sse.refetch, true)
  assert.equal(sse.cursor, 0)
  assert.equal(sse.gen, "g3")
  const more = mergeFetched(80, [row("a")], 80, { next: 80, lines: [row("tail")], fb: 2 }, false, false, "g1", 1)
  assert.equal(more.stop, false)
  assert.equal(more.cursor, 80)
  assert.equal(more.fb, 2)
  assert.deepEqual(more.lines.map((item) => item.type === "text" ? item.add : ""), ["a", "tail"])
})

test("rendered tool rows show the child-session link and the full group summary", async () => {
  const root = installDom()
  const ui = uiMod
  ;(globalThis as { location: { hash: string } }).location.hash = "#/needs?card=T-1"
  ui.render(ui.LogBlocks([
      { k: "tool", id: "a", u: "read", s: "completed", g: "src/fetch.ts", ms: 100 },
      { k: "tool", id: "b", u: "read", s: "error", g: "src/fetch.test.ts", ms: 300, err: "nope" },
      { k: "tool", id: "c", u: "task", s: "completed", g: "delegate work", child: "ses_child" },
      { k: "tool", id: "d", u: "task", s: "completed", g: "unverified", child: "../secret" },
    ], false, false, new Set<string>(), () => {}), root)
  const text = root.textContent ?? ""
  assert.match(text, /Read 2 files/)
  assert.match(text, /fetch\.ts, fetch\.test\.ts/)
  assert.match(text, /1 failed/)
  assert.match(text, /0\.4s/)
  assert.match(text, /View log/)
  const groupBtn = walk(root).find((node) => node.nodeType === 1 && node.nodeName === "BUTTON" && (node.textContent ?? "").includes("Read 2 files"))
  assert.ok(groupBtn)
  assert.equal((groupBtn.textContent ?? "").includes(".env"), false)
  assert.equal(acc(groupBtn), "Read 2 files: fetch.ts, fetch.test.ts, 1 failed, 0.4s")
  const links = walk(root).filter((node) => node.nodeType === 1 && node.nodeName === "A" && node.textContent === "View log")
  assert.equal(links.length, 1)
  assert.equal(links[0]!.getAttribute("href"), "#/needs&card=T-1&session=ses_child")
  ui.render(null, root)
})

test("an expanded tool keeps the error under the row and not again in the panel", () => {
  const root = installDom()
  const ui = uiMod
  ui.render(ui.LogBlocks([
    { k: "tool", id: "sh", u: "bash", s: "error", g: "npm test", err: "boom-secret", cmd: "npm test", output: "nope" },
  ], false, true, new Set(["sh"]), () => {}), root)
  const blocks = walk(root).filter((node) => node.nodeType === 1 && node.getAttribute("class") === "bh" && (node.textContent ?? "").startsWith("Error"))
  assert.equal(blocks.length, 0)
  const errors = walk(root).filter((node) => node.nodeType === 1 && node.getAttribute("class") === "er")
  assert.equal(errors.length, 1)
  assert.equal(errors[0]!.textContent, "boom-secret")
  ui.render(null, root)
})

test("thinking preview, copy toasts, tool row name and End focus", async () => {
  const root = installDom()
  const ui = uiMod
  const clip = "line one\nline two " + "x".repeat(200)
  ui.render(ui.LogBlocks([
      { k: "think", id: "run", x: "still thinking", ms: 1000, end: false, c: false },
      { k: "think", id: "th", x: clip, ms: 12000, end: true, c: true },
      { k: "text", id: "md", x: "```ts\nconst n = 1\n```", end: true },
      { k: "tool", id: "rd", u: "read", s: "completed", g: "src/net/fetch.ts", meta: "7 lines", ms: 100, output: "body" },
      { k: "tool", id: "sh", u: "bash", s: "error", g: "npm test -- fetch", meta: "exit 1", ms: 4200, cmd: "npm test -- fetch", output: "nope", diff: "--- a/f\n+++ b/f\n-old\n+new" },
      { k: "tool", id: "ed", u: "edit", s: "completed", g: "a.ts", ms: 100, input: "patch" },
    ], false, true, new Set<string>(), () => {}), root)
  const runningThink = walk(root).find((node) => node.nodeType === 1 && node.nodeName === "P" && (node.textContent ?? "").includes("Thinking…"))
  assert.ok(runningThink)
  assert.equal(runningThink.getAttribute("aria-expanded"), null)
  assert.equal(walk(root).some((node) => node.nodeName === "BUTTON" && (node.textContent ?? "").includes("Thinking")), false)
  assert.equal((runningThink.textContent ?? "").includes("›"), false)
  const think = walk(root).find((node) => node.nodeType === 1 && node.nodeName === "BUTTON" && (node.textContent ?? "").includes("Thought for"))
  assert.ok(think)
  assert.match(think.textContent ?? "", /›/)
  const preview = walk(think).find((node) => node.getAttribute("aria-hidden") === "true" && (node.textContent ?? "").includes("line one"))
  assert.ok(preview)
  assert.equal(preview.textContent, " · " + clip.replace(/\s+/g, " ").trim().slice(0, 140))
  assert.equal((root.textContent ?? "").includes("Thinking clipped at 8 KB."), false)
  const rows = walk(root).filter((node) => node.nodeType === 1 && (node.getAttribute("class") ?? "").includes("tc-row"))
  const read = rows.find((node) => acc(node).startsWith("Read"))
  const bash = rows.find((node) => acc(node).startsWith("Bash"))
  assert.ok(read && bash)
  assert.equal(read.getAttribute("aria-label"), null)
  assert.equal(bash.getAttribute("aria-label"), null)
  assert.equal(acc(read), "Read src/net/fetch.ts, 7 lines, 0.1s, done")
  assert.equal(acc(bash), "Bash npm test -- fetch, exit 1, 4.2s, failed")
  const du = walk(read).find((node) => node.getAttribute("class") === "du")
  assert.ok(du)
  assert.equal(walk(read).find((node) => node.getAttribute("class") === "dir")?.textContent, "src/net/")
  assert.equal(walk(read).find((node) => node.getAttribute("class") === "base")?.textContent, "fetch.ts")
  assert.match(walk(read).map((node) => node.getAttribute("class") === "vh" ? node.textContent : "").join(""), /, done/)
  let copied = ""
  Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (text: string) => { copied = text } } }, configurable: true })
  const copies = walk(root).filter((node) => node.nodeType === 1 && node.nodeName === "BUTTON" && node.textContent === "Copy")
  const toastOf = async (label: string) => {
    const btn = copies.find((node) => (node.parentNode?.textContent ?? "").startsWith(label))
    assert.ok(btn, label)
    btn.click()
    await Promise.resolve()
    await Promise.resolve()
    const host = (globalThis as { document: { createElement: (name: string) => El } }).document.createElement("div")
    ui.render(ui.h(ui.ToastHost, null), host)
    return host.textContent ?? ""
  }
  assert.equal(await toastOf("Command"), "Command copied.")
  assert.equal(await toastOf("Output"), "Output copied.")
  assert.equal(await toastOf("Diff"), "Diff copied.")
  assert.equal(copied, "--- a/f\n+++ b/f\n-old\n+new")
  const diffPre = walk(root).find((node) => node.nodeName === "PRE" && (node.textContent ?? "").includes("+new"))
  assert.ok(diffPre)
  assert.match(acc(diffPre), /removed: -old/)
  assert.match(acc(diffPre), /added: \+new/)
  assert.equal(acc(diffPre).includes("added: +++"), false)
  assert.equal(acc(diffPre).includes("removed: ---"), false)
  assert.equal(await toastOf("Input"), "Input copied.")
  assert.equal(await toastOf("ts"), "Code copied.")
  ui.render(ui.Markdown("see https://example.com/a and javascript:alert(1) plus [docs](https://example.com/docs) and [nope](javascript:alert(1))"), root)
  const links = walk(root).filter((node) => node.nodeName === "A")
  assert.deepEqual(links.map((node) => [node.getAttribute("href"), node.textContent]), [
    ["https://example.com/a", "https://example.com/a"],
    ["https://example.com/docs", "docs"],
  ])
  assert.equal(links[0]?.getAttribute("rel"), "noopener noreferrer")
  assert.equal(links[0]?.getAttribute("target"), "_blank")
  assert.equal(walk(root).some((node) => (node.getAttribute("href") ?? "").startsWith("javascript:")), false)
  assert.equal((root.textContent ?? "").includes("[docs](https://example.com/docs)"), false)
  assert.match(root.textContent ?? "", /\[nope\]\(javascript:alert\(1\)\)/)
  ui.render(ui.LogBlocks([{ k: "think", id: "th", x: clip, ms: 12000, end: true, c: true }], false, true, new Set(["th"]), () => {}), root)
  assert.match(root.textContent ?? "", /Thinking clipped at 8 KB\./)
  ui.render(null, root)
  const view = readFileSync(new URL("../../src/web/app/log/log-view.tsx", import.meta.url), "utf8")
  assert.match(view, /if \(event\.key !== "End"\) return[\s\S]{0,240}box\.current\?\.focus\(\)/)
})

test("copy CLI, jump count, live timers, todos and stylesheet retry", async () => {
  assert.equal(exportCommand("ses_7f3a"), "opencode session export ses_7f3a")
  assert.equal(exportCommand("ses id"), "opencode session export 'ses id'")
  assert.equal(exportCommand("a'b"), "opencode session export 'a'\\''b'")
  assert.equal(jumpText(4, 4), "Jump to latest")
  assert.equal(jumpText(4, 7), "Jump to latest · 3 new")
  const view = readFileSync(new URL("../../src/web/app/log/log-view.tsx", import.meta.url), "utf8")
  assert.match(view, /exportCommand\(session\)/)
  assert.match(view, /jumpText\(z\.c, shown\.length\)/)
  assert.equal(view.includes("openboard session"), false)
  const now = Date.parse("2020-01-01T00:00:05.000Z")
  assert.equal(liveMs(10, "2020-01-01T00:00:00.000Z", now, true), 5000)
  const root = installDom()
  const ui = uiMod
  ui.render(ui.LogBlocks([
    { k: "tool", id: "run", u: "bash", s: "running", g: "npm test", t0: "2020-01-01T00:00:00.000Z", ms: 10 },
    { k: "think", id: "th", x: "hmm", ms: 10, end: false, c: false, t0: "2020-01-01T00:00:00.000Z" },
    { k: "tool", id: "td", u: "todowrite", s: "completed", g: "1 of 2 done", input: "done: ship the log\nopen: write tests" },
  ], false, true, new Set(["td"]), () => {}, now), root)
  assert.match(root.textContent ?? "", /5s/)
  assert.match(root.textContent ?? "", /Thinking… 5s/)
  assert.match(root.textContent ?? "", /☑/)
  assert.match(root.textContent ?? "", /☐/)
  assert.match(root.textContent ?? "", /done:.*ship the log/)
  assert.match(root.textContent ?? "", /open:.*write tests/)
  assert.equal((root.textContent ?? "").includes("Input"), false)
  const links: { id: string; sheet: object | null; onload: (() => void) | null; onerror: (() => void) | null; remove: () => void }[] = []
  const g = globalThis as { document: { getElementById: (id: string) => unknown; head: { appendChild: (el: unknown) => unknown }; createElement: (name: string) => unknown } }
  const real = g.document
  g.document = {
    ...real,
    getElementById: (id: string) => links.find((link) => link.id === id) ?? null,
    createElement: (name: string) => {
      const link = { id: "", rel: "", href: "", sheet: null as object | null, onload: null as (() => void) | null, onerror: null as (() => void) | null, remove() { const at = links.indexOf(link); if (at >= 0) links.splice(at, 1) } }
      return name === "link" ? link : real.createElement(name)
    },
    head: { appendChild(el: { id: string }) { links.push(el as typeof links[number]); return el } },
  }
  const failed = ui.armCss()
  const first = links[0]
  assert.ok(first)
  first.onerror?.()
  await assert.rejects(failed)
  assert.equal(links.length, 0)
  const again = ui.armCss()
  links[0]!.onload?.()
  await again
  g.document = real
  ui.render(null, root)
})

type El = {
  nodeType: number
  nodeName: string
  data?: string
  parentNode: El | null
  childNodes: El[]
  textContent: string
  click: () => void
  appendChild: (child: El) => El
  insertBefore: (child: El, ref: El | null) => El
  removeChild: (child: El) => El
  setAttribute: (name: string, value: string) => void
  getAttribute: (name: string) => string | null
  removeAttribute: (name: string) => void
  addEventListener: (name: string, fn: (event: { preventDefault: () => void }) => void) => void
  removeEventListener: (name: string, fn: unknown) => void
}

function walk(node: El): El[] {
  return [node, ...node.childNodes.flatMap(walk)]
}

function acc(node: El): string {
  if (node.nodeType === 3) return node.data ?? ""
  if (node.getAttribute("aria-hidden") === "true") return ""
  return node.childNodes.map(acc).join("")
}

function installDom(): El {
  const listen = new WeakMap<El, Map<string, ((event: { preventDefault: () => void }) => void)[]>>()
  const textOf = (node: El): string => node.nodeType === 3 ? node.data ?? "" : node.childNodes.map(textOf).join("")
  function make(name: string, type = 1): El {
    const node = {
      nodeType: type, nodeName: type === 3 ? "#text" : name.toUpperCase(), parentNode: null as El | null, childNodes: [] as El[], attributes: new Map<string, string>(),
      get textContent() { return textOf(node) },
      set textContent(value: string) { node.childNodes = []; if (value) node.appendChild(text(value)) },
      appendChild(child: El) { child.parentNode?.removeChild(child); node.childNodes.push(child); child.parentNode = node; return child },
      insertBefore(child: El, ref: El | null) {
        child.parentNode?.removeChild(child)
        const index = ref ? node.childNodes.indexOf(ref) : -1
        if (index < 0) node.childNodes.push(child)
        else node.childNodes.splice(index, 0, child)
        child.parentNode = node
        return child
      },
      removeChild(child: El) { node.childNodes = node.childNodes.filter((item) => item !== child); child.parentNode = null; return child },
      set href(value: string) { node.setAttribute("href", value) },
      get href() { return node.getAttribute("href") },
      setAttribute(name: string, value: string) { node.attributes.set(name, String(value)) },
      getAttribute(name: string) { return node.attributes.get(name) ?? null },
      removeAttribute(name: string) { node.attributes.delete(name) },
      addEventListener(kind: string, fn: (event: { preventDefault: () => void }) => void) {
        const bag = listen.get(node) ?? new Map()
        bag.set(kind, [...(bag.get(kind) ?? []), fn])
        listen.set(node, bag)
      },
      onclick: null,
      removeEventListener() {},
      click() { for (const fn of listen.get(node)?.get("click") ?? []) fn.call(node, { type: "click", preventDefault() {} }) },
    } as El
    return node
  }
  const text = (data: string) => { const node = make("#text", 3); node.data = data; return node }
  const doc = make("#document", 9) as El & { body: El; createElement: (name: string) => El; createElementNS: (ns: string, name: string) => El; createTextNode: (data: string) => El }
  doc.createElement = (name: string) => make(name)
  doc.createElementNS = (_ns, name) => make(name)
  doc.createTextNode = text
  doc.body = make("body")
  const g = globalThis as { document?: typeof doc; HTMLElement?: typeof Object; Element?: typeof Object; Node?: typeof Object; location?: { hash: string; pathname: string; search: string }; history?: { pushState: () => void; replaceState: () => void; state: unknown } }
  g.document = doc
  g.HTMLElement = class HTMLElement {}
  g.Element = class Element {}
  g.Node = class Node {}
  g.location = { hash: "", pathname: "/", search: "" }
  g.history = { pushState() {}, replaceState() {}, state: null }
  return doc.body
}

function item(tool: string, target: string, ms = 100) {
  return { id: `${tool}-${target}-${ms}`, u: tool, s: "completed" as const, g: target, ms, meta: "" }
}
