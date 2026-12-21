import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { createApiClient, type FetchLike } from "../../packages/api/src/index.ts"
import {
  buildStatsSummary,
  normalizeProductScreen,
  normalizeStatsSince,
  productTabLabel,
  signalStatusLabel,
  decisionStatusLabel,
  ruleStatusMark,
  summarizeContextRules,
  actionResultError,
  captureDisplayedRulesRev,
  createSpecPayload,
  declineSignalPayload,
} from "../../apps/openboard/src/product/model.ts"
import { applyPitchSaveOutcome, contextNoteMode, reconcilePitchLive, reconcilePitchSave } from "../../apps/openboard/src/product/pitch-model.ts"

const mockJson = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } })

test("product model normalizes tabs, status labels, and context/rules summaries", () => {
  assert.equal(normalizeProductScreen("signals"), "signals")
  assert.equal(normalizeProductScreen("decisions"), "decisions")
  assert.equal(normalizeProductScreen("context"), "context")
  assert.equal(normalizeProductScreen("other"), "signals")
  assert.equal(productTabLabel("context", 3), "Context 3")
  assert.equal(productTabLabel("context", 0), "Context")
  assert.equal(signalStatusLabel("progress"), "In progress")
  assert.equal(decisionStatusLabel("needs"), "Needs you")

  const summary = summarizeContextRules(
    { pitch: "Fast board", stage: "beta", focus: "Expo parity", guidance: "Keep files small", notes: [{ id: "N-1", title: "Note", author: "you", date: "2026-12-20", text: "Hello" }], suggestions: [{ id: "S-1", target: "pitch", status: "pending" }], refused: [] },
    { rules: [{ id: "R-1", text: "Never force-push", scope: "repo" }] },
  )
  assert.equal(summary.noteCount, 1)
  assert.equal(summary.pendingSuggestionCount, 1)
  assert.equal(summary.ruleCount, 1)
  assert.equal(summary.hasContext, true)
  assert.deepEqual(summary.ruleSuggestions, [])
  assert.deepEqual(summary.ruleRefused, [])

  const withRules = summarizeContextRules(
    { suggestions: [{ id: "S-2", status: "pending", summary: "Pitch" }] },
    {
      rules: [{ id: "R-2", text: "Cite the rule", status: "changed", note: "wording" }],
      suggestions: [{ id: "RS-1", status: "pending", summary: "Add a rule" }],
      refused: [{ id: "RR-1", status: "refused", summary: "Skip" }],
    },
  )
  assert.equal(withRules.pendingSuggestionCount, 2)
  assert.equal(withRules.ruleSuggestions[0]?.id, "RS-1")
  assert.equal(withRules.ruleRefused[0]?.summary, "Skip")
  assert.equal(ruleStatusMark("standard"), "Standard")
  assert.equal(ruleStatusMark("changed"), "Changed")
  assert.equal(ruleStatusMark("declined"), "Declined")
  assert.equal(ruleStatusMark("added"), "This repo")
  assert.equal(ruleStatusMark(undefined), "Standard")
})

test("RulesPanel saves with the revision captured when the dialog opens", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/RulesPanel.tsx", import.meta.url), "utf8")
  assert.match(source, /setEditRev\(captureDisplayedRulesRev\(rev\)\)/)
  assert.match(source, /version: editRev/)
  assert.doesNotMatch(source, /version: revRef\.current/)
  assert.doesNotMatch(source, /revRef\.current = body\.version/)
})

test("RulesPanel polls a 202 scan.start and clears Queued on refusal", async () => {
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  const source = readFileSync(new URL("../../apps/openboard/src/product/RulesPanel.tsx", import.meta.url), "utf8")
  assert.match(source, /useScanRequest/)
  assert.match(hook, /waitForAction/)
  assert.match(hook, /(?:result|r)\.requestId/)
  assert.match(hook, /code === "pending"/)
  assert.match(hook, /scan\.cancel/)
  const { waitForAction } = await import("../../apps/openboard/src/board/card-model.ts")
  let polls = 0
  const outcome = await waitForAction(async () => {
    polls += 1
    return { items: [{ requestId: "req-1", state: "refused", message: "No workflow rule-scan." }] }
  }, "req-1", { attempts: 3, delayMs: 1 })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.reason, "No workflow rule-scan.")
  assert.ok(polls >= 1)
  const ok = await waitForAction(async () => ({ items: [{ requestId: "req-2", state: "applied" }] }), "req-2", { attempts: 3, delayMs: 1 })
  assert.equal(ok.ok, true)
})

test("waitForAction keeps a still-queued inbox item as pending instead of a hard timeout", async () => {
  const { waitForAction } = await import("../../apps/openboard/src/board/card-model.ts")
  const pending = await waitForAction(async () => ({ items: [{ requestId: "q-1", state: "queued" }] }), "q-1", { attempts: 3, delayMs: 1 })
  assert.equal(pending.ok, false)
  assert.equal(pending.code, "pending")
  const missing = await waitForAction(async () => ({ items: [] }), "gone", { attempts: 2, delayMs: 1 })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, "timeout")
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  assert.match(hook, /o\.code === "pending" \|\| o\.code === "timeout"/)
  assert.doesNotMatch(hook, /failScan/)
})

test("Rules and Context scan headers expose Cancel while queued or running", () => {
  const rules = readFileSync(new URL("../../apps/openboard/src/product/RulesPanel.tsx", import.meta.url), "utf8")
  const pitch = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  const section = readFileSync(new URL("../../apps/openboard/src/product/context/ContextSection.tsx", import.meta.url), "utf8")
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  assert.match(rules, /ScanStatus/)
  assert.match(rules, /req\.showCancel \? req\.cancel/)
  assert.match(pitch, /ScanStatus/)
  assert.match(pitch, /scan\?\.showCancel \? scan\.onCancel/)
  assert.match(section, /showCancel: req\.showCancel/)
  assert.match(section, /onCancel: req\.cancel/)
  assert.match(hook, /action: "scan\.cancel"/)
  assert.match(hook, /className="link-btn"/)
  assert.match(hook, /const active = state === "queued" \|\| state === "running"/)
  assert.match(hook, /showCancel: opts\.write && active && !cancelling/)
  assert.match(hook, /Couldn't cancel/)
  assert.match(hook, /waitForAction\(\(\) => client\.getInbox\(\), (?:result|r)\.requestId\)/)
  assert.doesNotMatch(hook, /showCancel: opts\.write && \(view\.state === "queued"/)
})

test("scan Cancel stays hidden while a rescan is only optimistically asked", () => {
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  assert.match(hook, /effectiveScanOf\(opts\.scan, asked === "start"\)/)
  assert.match(hook, /showCancel: opts\.write && active && !cancelling/)
  assert.match(hook, /settle\((?:result|r)\.requestId, await waitForAction/)
  assert.match(hook, /fail\((?:result|r)\.outcome \|\| "Couldn't cancel\."/)
})

test("resumeKeepsSettings treats pending like timeout so a queued resume does not roll back", () => {
  const model = readFileSync(new URL("../../apps/openboard/src/fallback/model.ts", import.meta.url), "utf8")
  const dialog = readFileSync(new URL("../../apps/openboard/src/fallback/SwitchDialog.tsx", import.meta.url), "utf8")
  assert.match(model, /resumeKeepsSettings = \(code\?: string\) => code === "timeout" \|\| code === "pending"/)
  assert.match(dialog, /\(code === "timeout" \|\| code === "pending"\) && requestId/)
  assert.match(dialog, /resumeKeepsSettings\(result\.code\)/)
})

test("RulesPanel waits for note and inbox outcome before closing a note-only edit", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/RulesPanel.tsx", import.meta.url), "utf8")
  assert.match(source, /waitForAction/)
  assert.match(source, /result\.requestId/)
  assert.match(source, /\(row\.note \?\? ""\) === wantNote/)
  assert.match(source, /textOk && \(row\.note/)
})

test("effectiveScanOf treats a rescan from nothing_new as queued so Generate more disables", async () => {
  const { effectiveScanOf } = await import("../../apps/openboard/src/product/context-model.ts")
  const terminal = { state: "nothing_new", finishedAt: "2026-12-18T15:27:00.000Z" }
  assert.equal(effectiveScanOf(terminal, false).state, "nothing_new")
  assert.equal(effectiveScanOf(terminal, true).state, "queued")
  assert.equal(effectiveScanOf({ state: "finished", count: 2 }, true).state, "queued")
  assert.equal(effectiveScanOf({ state: "error" }, true).state, "queued")
  assert.equal(effectiveScanOf({ state: "idle" }, true).state, "queued")
  assert.equal(effectiveScanOf({ state: "running" }, true).state, "running")
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  assert.match(hook, /effectiveScanOf\(opts\.scan, asked === "start"\)/)
  const source = readFileSync(new URL("../../apps/openboard/src/product/RulesPanel.tsx", import.meta.url), "utf8")
  assert.match(source, /req\.busy \|\| otherBusy/)
})

test("ready draft rows place a spacer in the 18px note-row column", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/ContextDraft.tsx", import.meta.url), "utf8")
  assert.match(source, /className="note-row"/)
  assert.match(source, /<li className="note-row"[^>]*>\s*<span \/>\s*<div>/)
  assert.doesNotMatch(source, /Generate from the repo/)
  assert.doesNotMatch(source, /Update from the repo/)
  const legacy = readFileSync(new URL("../../src/web/app/context/draft.tsx", import.meta.url), "utf8")
  assert.match(legacy, /<li class="note-row"[^>]*>\s*<span \/>\s*<div>/)
})

test("context scan lives on the PitchEditor header and shares asked state with drafts", () => {
  const section = readFileSync(new URL("../../apps/openboard/src/product/context/ContextSection.tsx", import.meta.url), "utf8")
  assert.match(section, /useScanRequest/)
  assert.match(section, /scanAction=\{scanAction\}/)
  assert.match(section, /target: "context"/)
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  assert.match(hook, /waitForAction/)
  assert.match(hook, /effectiveScanOf\(opts\.scan, asked === "start"\)/)
  const pitch = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(pitch, /scanAction/)
  assert.match(pitch, /scan\.label/)
  assert.doesNotMatch(pitch, /scan\.start/)
  const draft = readFileSync(new URL("../../apps/openboard/src/product/ContextDraft.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(draft, /scan\.start/)
  assert.doesNotMatch(draft, /aria-label="Generate from the repo"/)
})

test("opening a rule edit keeps the displayed snapshot revision when an ack poll is ahead", () => {
  const displayed = { rev: "1", rules: [{ id: "A", text: "a" }, { id: "B", text: "b" }] }
  const ackPoll = { rev: "2", rules: [{ id: "A", text: "a2" }, { id: "B", text: "b" }] }
  const openB = captureDisplayedRulesRev(displayed.rev)
  assert.equal(displayed.rules[1]?.id, "B")
  assert.equal(openB, "1")
  assert.notEqual(openB, ackPoll.rev)
  assert.equal(captureDisplayedRulesRev(ackPoll.rev), "2")
  const source = readFileSync(new URL("../../apps/openboard/src/product/RulesPanel.tsx", import.meta.url), "utf8")
  assert.match(source, /setEditRev\(captureDisplayedRulesRev\(rev\)\)/)
  assert.doesNotMatch(source, /revRef/)
  assert.doesNotMatch(source, /body\.version/)
})

test("PitchEditor keeps the edit base when a live refresh arrives while dirty", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /context_edit|contextEditPayload/)
  assert.match(source, /fieldsMatch/)
  assert.match(source, /reconcilePitchLive/)
  assert.match(source, /dirty\.current/)
  const model = readFileSync(new URL("../../apps/openboard/src/product/pitch-model.ts", import.meta.url), "utf8")
  assert.match(model, /Context changed since you loaded it\./)
})

test("PitchEditor preserves edits typed while a save is pending", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /fieldsMatch\(fieldsRef\.current, next\)/)
  assert.match(source, /const keep = !fieldsMatch\(fieldsRef\.current/)
  const land = source.slice(source.indexOf("const land = "), source.indexOf("const save = async"))
  assert.match(land, /fieldsMatch\(fieldsRef\.current, next\)/)
})

test("PitchEditor advances base version on live ack when newer edits are present", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /fieldsMatch\(context, sent\.current\)/)
  const effect = source.slice(source.indexOf("useEffect(() => { if (!context) return"), source.indexOf("const problems"))
  assert.match(effect, /!(?:pendingId|pendingReq|watchReq)\.current/)
  assert.match(effect, /land\(context, sent\.current\)/)
  const ackAt = effect.indexOf("fieldsMatch(context, sent.current)")
  const liveAt = effect.indexOf("reconcilePitchLive")
  assert.ok(ackAt >= 0 && liveAt >= 0 && ackAt < liveAt)
  const land = source.slice(source.indexOf("const land = "), source.indexOf("const save = async"))
  assert.match(land, /version\.current = fresh\.version/)
  assert.match(land, /sent\.current = null/)
  assert.match(land, /setReceipt\(`Saved/)
})

test("PitchEditor save uses a monotonic id so an older poll cannot clear a newer save", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /saveId\.current/)
  assert.match(source, /const ticket = \+\+saveId\.current/)
  assert.match(source, /if \(ticket !== saveId\.current\) return/)
  assert.equal((source.match(/ticket !== saveId\.current/g) || []).length >= 3, true)
})

test("live refresh with the same Context version preserves a dirty Pitch draft", () => {
  const dirty = { version: 3, saved: "Old pitch", draft: "Unsaved draft", dirty: true, error: null }
  const same = reconcilePitchLive(dirty, { version: 3, pitch: "Old pitch" })
  assert.equal(same.dirty, true)
  assert.equal(same.draft, "Unsaved draft")
  assert.equal(same.version, 3)
  assert.equal(same.error, null)

  const newer = reconcilePitchLive(dirty, { version: 4, pitch: "Remote win" })
  assert.equal(newer.dirty, true)
  assert.equal(newer.draft, "Unsaved draft")
  assert.equal(newer.error, "Context changed since you loaded it.")

  const clean = reconcilePitchLive({ ...dirty, dirty: false, draft: "Old pitch" }, { version: 4, pitch: "Remote win" })
  assert.equal(clean.dirty, false)
  assert.equal(clean.draft, "Remote win")
  assert.equal(clean.version, 4)
})

test("queued Pitch save that lands between Context and inbox reads reconciles without discarding the draft", () => {
  const base = { version: 2, saved: "Old", draft: "Saved text", dirty: true, error: null }
  const raced = reconcilePitchSave({
    base: 2,
    nextPitch: "Saved text",
    context: { version: 2, pitch: "Old" },
    inboxWaiting: false,
    rejected: null,
  })
  assert.equal(raced.kind, "pending")
  assert.equal(applyPitchSaveOutcome(base, raced).dirty, true)
  assert.equal(applyPitchSaveOutcome(base, raced).draft, "Saved text")

  const landed = reconcilePitchSave({
    base: 2,
    nextPitch: "Saved text",
    context: { version: 3, pitch: "Saved text" },
    inboxWaiting: false,
    rejected: null,
  })
  assert.equal(landed.kind, "success")
  const done = applyPitchSaveOutcome(base, landed)
  assert.equal(done.dirty, false)
  assert.equal(done.draft, "Saved text")
  assert.equal(done.version, 3)

  const waiting = reconcilePitchSave({
    base: 2,
    nextPitch: "Saved text",
    context: { version: 2, pitch: "Old" },
    inboxWaiting: true,
  })
  assert.equal(waiting.kind, "wait")
  assert.equal(applyPitchSaveOutcome(base, waiting).dirty, true)
})

test("Context agent notes render as read-only text with write-gated delete", () => {
  assert.equal(contextNoteMode(true), "edit")
  assert.equal(contextNoteMode(false), "read")
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/ContextSection.tsx", import.meta.url), "utf8")
  assert.match(source, /className=\{open \? undefined : "clamp"\}/)
  assert.doesNotMatch(source, /data-note-edit/)
  assert.doesNotMatch(source, /<textarea[\s\S]*note\.text/)
  assert.match(source, /data-note-delete=\{note\.id\}/)
  assert.match(source, /writeMode \? \(/)
  const native = readFileSync(new URL("../../apps/openboard/src/product/context/ContextSection.native.tsx", import.meta.url), "utf8")
  assert.match(native, /dataSet: \{ noteDelete: note\.id \}/)
  assert.match(native, /onDeleteNote\?\.\(note\.id\)/)
  assert.doesNotMatch(native, /TextInput/)
  const data = readFileSync(new URL("../../apps/openboard/src/product/use-product-data.ts", import.meta.url), "utf8")
  assert.match(data, /action: "note_delete"/)
})

test("Context note query param selects and expands the matching note", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/ContextSection.tsx", import.meta.url), "utf8")
  assert.match(source, /useLocalSearchParams/)
  assert.match(source, /params\.note/)
  assert.match(source, /setOpenId\(selected\)/)
  assert.match(source, /openId === note\.id/)
  assert.match(source, /aria-expanded=\{open \? "true" : "false"\}/)
  assert.match(source, /className=\{open \? undefined : "clamp"\}/)
  const search = readFileSync(new URL("../../apps/openboard/src/components/shell/SearchDialog.tsx", import.meta.url), "utf8")
  assert.match(search, /\/product\/context\?note=\$\{encodeURIComponent\(note\.id\)\}/)
})

test("actionResultError accepts 200 and 202 and otherwise prefers sentence, then outcome, then code", () => {
  assert.equal(actionResultError({ status: 200, sentence: "done" }), null)
  assert.equal(actionResultError({ status: 202, sentence: "queued" }), null)
  assert.equal(actionResultError({ status: 409, sentence: "Stale card", code: "conflict" }), "Stale card")
  assert.equal(actionResultError({ status: 409, code: "context_stale", outcome: "Context changed since you loaded it." }), "Context changed since you loaded it.")
  assert.equal(actionResultError({ status: 409, code: "context_stale", outcome: "context_stale" }), "context_stale")
  assert.equal(actionResultError({ status: 403, sentence: "", code: "forbidden" }), "forbidden")
  assert.equal(actionResultError({ status: 500, outcome: "500" }), "Request failed (500)")
  assert.equal(actionResultError({ status: 500 }), "Request failed (500)")
})

test("signal triage payloads match create-spec file and decline cancel", () => {
  assert.deepEqual(createSpecPayload({ id: "SIG-1", title: "Faster board" }), {
    action: "file", kind: "spec_row", title: "Faster board", body: "", refs: ["SIG-1"],
  })
  assert.deepEqual(declineSignalPayload("SIG-1", "Out of scope"), { action: "cancel", id: "SIG-1", note: "Out of scope" })
  assert.deepEqual(declineSignalPayload("SIG-1", "Won't fix", " later "), { action: "cancel", id: "SIG-1", note: "Won't fix: later" })
})

test("product model computes stats KPIs, throughput peak, time breakdown, and model shares", () => {
  assert.equal(normalizeStatsSince("30d"), "30d")
  assert.equal(normalizeStatsSince("anything"), "7d")

  const stats = buildStatsSummary({
    finished: { count: 14, medianMs: 3_600_000, byKind: { task: 10, spec_row: 4 } },
    chart: { days: [1, 4, 2, 0, 5, 2, 0], timeMs: { working: 600_000, you: 300_000, merge: 100_000, held: 0 }, occupancy: [0, 1, 2, 1], maxParallel: 2 },
    requeued: 2,
    held: 1,
    usage: {
      total: { total: 125_000, cost: 1.42 },
      byModel: {
        "xai/grok-4.7": { total: 100_000, cost: 1.0 },
        "openai/gpt-6.2-sol": { total: 25_000, cost: 0.42 },
      },
    },
  })
  assert.equal(stats.cardsFinished, 14)
  assert.equal(stats.dayPeak, 5)
  assert.equal(stats.noTime, false)
  assert.equal(stats.maxParallel, 2)
  assert.equal(stats.models.length, 2)
  assert.equal(stats.models[0]!.sharePct, 100)
  assert.equal(stats.models[1]!.sharePct, 42)
  assert.equal(stats.requeuedText, "2")
  assert.equal(stats.heldText, "1")
  assert.equal(stats.maxParallelText, "2")

  const loggedOut = buildStatsSummary({ usage: "n/a (not logged)", requeued: "n/a (no data)", held: "n/a (no data)" })
  assert.equal(loggedOut.tokensText, "n/a")
  assert.notEqual(loggedOut.tokensText, "0")
  assert.equal(loggedOut.requeuedText, "n/a")
  assert.equal(loggedOut.heldText, "n/a")

  const missing = buildStatsSummary({ usage: undefined, chart: { timeMs: { working: 400, you: 200, merge: 100, held: 50 } } })
  assert.equal(missing.tokensText, "n/a")
  assert.notEqual(missing.tokensText, "0")
  assert.equal(missing.noTime, true)
  assert.deepEqual(missing.days, [])
  assert.deepEqual(missing.occupancy, [])
  assert.equal(missing.maxParallel, null)
  assert.equal(missing.maxParallelText, "n/a")

  const unreported = buildStatsSummary({
    usage: {
      total: { total: "n/a (not reported)", cost: "n/a (not reported)" },
      byModel: { "xai/grok": { total: "n/a (not reported)", cost: "n/a (not reported)" } },
    },
  })
  assert.equal(unreported.tokensText, "n/a")
  assert.equal(unreported.spendText, "n/a")
  assert.equal(unreported.models[0]!.tokensText, "n/a")
  assert.equal(unreported.models[0]!.costText, "n/a")
})

test("stats range buttons keep web aria-pressed and native selected semantics", () => {
  const src = readFileSync(new URL("../../apps/openboard/src/product/StatsView.tsx", import.meta.url), "utf8")
  assert.match(src, /accessibilityState=\{\{ selected: since === row\.id \}\}/)
  assert.match(src, /aria-pressed=\{since === row\.id\}/)
})

test("api client exposes typed getSignals, getDecisions, getContext, getRules, and getStats", async () => {
  const seen: string[] = []
  const fetchImpl: FetchLike = async (input) => {
    const url = typeof input === "string" ? input : input.toString()
    seen.push(url)
    return mockJson({})
  }
  const client = createApiClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchImpl })
  await client.getSignals({ status: "new" })
  await client.getDecisions({ status: "needs" })
  await client.getContext()
  await client.getRules()
  await client.getStats({ since: "30d" })
  assert.deepEqual(seen, [
    "http://127.0.0.1:4311/api/signals?status=new",
    "http://127.0.0.1:4311/api/product/decisions?status=needs",
    "http://127.0.0.1:4311/api/context",
    "http://127.0.0.1:4311/api/rules",
    "http://127.0.0.1:4311/api/view/stats?since=30d",
  ])
})

test("pending scan cancel survives queued -> running", () => {
  const hold = (state: string, asked: string) =>
    asked === "cancel" && (state === "queued" || state === "running")
  assert.equal(hold("queued", "cancel"), true)
  assert.equal(hold("running", "cancel"), true)
  assert.equal(hold("cancelled", "cancel"), false)
  assert.equal(hold("finished", "cancel"), false)
  assert.equal(hold("running", "start"), false)
  assert.equal(hold("running", ""), false)
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  assert.match(hook, /askedRef\.current = asked/)
  assert.match(hook, /\(state === "queued" \|\| state === "running"\) && askedRef\.current === "cancel"\) return/)
  const effect = hook.slice(hook.indexOf("if (!LIVE.has(state))"), hook.indexOf("useEffect(() => () => {"))
  assert.match(effect, /askedRef\.current === "cancel"\) return/)
  assert.ok(effect.indexOf('askedRef.current === "cancel") return') < effect.indexOf('setAsked("")'))
})

test("scan cancellation refusal stays visible across queued -> running", () => {
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  const effect = hook.slice(hook.indexOf("if (!LIVE.has(state))"), hook.indexOf("useEffect(() => () => {"))
  assert.match(effect, /state === "queued" \|\| state === "running"/)
  const activeReturn = effect.search(/if \(state === "queued" \|\| state === "running"\)[\s\S]*?return/)
  const clearErr = effect.indexOf('setErr("")')
  assert.ok(activeReturn >= 0, "active states return before clearing err")
  assert.ok(clearErr >= 0)
  assert.ok(activeReturn < clearErr, "must not clear err while still queued/running")
  assert.match(hook, /setErr\(""\);\s*setAsked\("(?:start|cancel)"\)/)
})

test("late scan.start response cannot overwrite an in-flight cancel", () => {
  const hook = readFileSync(new URL("../../apps/openboard/src/product/use-scan-request.tsx", import.meta.url), "utf8")
  assert.match(hook, /op(?:Seq)?\.current/)
  assert.match(hook, /\+\+op(?:Seq)?\.current/)
  assert.match(hook, /n !== op(?:Seq)?\.current/)
  assert.match(hook, /useEffect\(\(\) => \(\) => \{[^}]*op(?:Seq)?\.current\+\+/)
  assert.equal((hook.match(/n !== op(?:Seq)?\.current/g) || []).length >= 2, true)
  const startAt = hook.indexOf("const start = () =>")
  const cancelAt = hook.indexOf("const cancel = () =>")
  assert.ok(startAt >= 0 && cancelAt > startAt)
  assert.match(hook.slice(startAt, cancelAt), /\+\+op(?:Seq)?\.current/)
  assert.match(hook.slice(cancelAt), /\+\+op(?:Seq)?\.current/)
  assert.match(hook.slice(startAt, cancelAt), /watch\.current = null/)
  assert.match(hook.slice(cancelAt), /watch\.current = null/)
  assert.match(hook.slice(startAt, cancelAt), /if \(n === op(?:Seq)?\.current\) fail\(SAVE\)/)
  assert.match(hook.slice(cancelAt), /if \(n === op(?:Seq)?\.current\) fail\(SAVE\)/)
})

test("PitchEditor Saved receipt waits for confirmation and surfaces writer refusal", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /waitForAction/)
  const saveAt = source.indexOf("const save = async")
  assert.ok(saveAt >= 0)
  const save = source.slice(saveAt)
  const postOk = save.indexOf("result.status !== 200 && result.status !== 202")
  const waitCall = save.indexOf("await waitForAction(")
  const receiptAt = save.indexOf("setReceipt(`Saved")
  assert.ok(postOk >= 0 && waitCall > postOk)
  assert.ok(receiptAt < 0 || receiptAt > waitCall, "save() must not setReceipt before waitForAction completes")
  assert.match(save, /waitForAction\(\(\) => client\.getInbox\(\), result\.requestId\)/)
  assert.doesNotMatch(save, /waitForAction\(\(\) => client\.getInbox\(\), result\.requestId,\s*\{\s*attempts:\s*1/)
  assert.match(save, /o\.code !== "pending" && o\.code !== "timeout"/)
  assert.match(save, /o\.reason \|\| FAIL/)
  assert.match(save, /Save is still waiting on the server/)
  assert.match(save, /client\.getContext\(\)/)
  const waitAt = save.indexOf("waitForAction(() => client.getInbox(), result.requestId)")
  const ctxAt = save.indexOf("client.getContext()", waitAt)
  assert.ok(waitAt >= 0 && ctxAt > waitAt)
  assert.ok(save.indexOf("o.ok", waitAt) >= 0 && save.indexOf("o.ok", waitAt) < ctxAt)
})

test("PitchEditor confirms by requestId and ignores live field snapshots while waiting", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /pendingId\.current|pendingReq\.current|watchReq\.current/)
  const effect = source.slice(source.indexOf("useEffect(() => { if (!context) return"), source.indexOf("const problems"))
  assert.match(effect, /pendingId\.current|pendingReq\.current|watchReq\.current/)
  assert.match(effect, /fieldsMatch\(context, sent\.current\)/)
  const pendingGuard = effect.search(/if\s*\(\s*!(?:pendingId|pendingReq|watchReq)\.current/)
  const ackAt = effect.indexOf("fieldsMatch(context, sent.current)")
  assert.ok(pendingGuard >= 0 && pendingGuard < ackAt)
  const save = source.slice(source.indexOf("const save = async"))
  assert.match(save, /(?:pendingId|pendingReq|watchReq)\.current = result\.requestId/)
  assert.match(save, /(?:pendingId|pendingReq|watchReq)\.current = null/)
})

test("PitchEditor defers conflict feedback while a queued save is pending and clears error on land", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  const effect = source.slice(source.indexOf("useEffect(() => { if (!context) return"), source.indexOf("const problems"))
  const liveAt = effect.indexOf("reconcilePitchLive")
  assert.ok(liveAt >= 0)
  const beforeLive = effect.slice(0, liveAt)
  assert.match(beforeLive, /if\s*\(\s*(?:pendingId|pendingReq|watchReq)\.current\s*\)/)
  assert.match(beforeLive, /setLoaded\(true\)/)
  const deferAt = beforeLive.search(/if\s*\(\s*(?:pendingId|pendingReq|watchReq)\.current\s*\)/)
  const deferBlock = beforeLive.slice(deferAt, liveAt)
  assert.match(deferBlock, /setLoaded\(true\)/)
  assert.match(deferBlock, /return/)
  assert.doesNotMatch(deferBlock, /setError/)
  const landAt = source.indexOf("const land = ")
  assert.ok(landAt >= 0)
  const land = source.slice(landAt, source.indexOf("const save = async"))
  assert.match(land, /setError\(""\)/)
  assert.match(land, /setReceipt\(`Saved/)
  assert.ok(land.indexOf('setError("")') < land.indexOf("setReceipt(`Saved"))
})

test("Pitch save treats live ack before poll as done", () => {
  const alreadyAcked = (sent: unknown) => sent == null
  assert.equal(alreadyAcked(null), true)
  assert.equal(alreadyAcked({ pitch: "x" }), false)
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  assert.match(source, /const sentVersion = version\.current/)
  assert.match(source, /contextEditPayload\(sentVersion, next\)/)
  assert.match(source, /if \(!sent\.current\)/)
  assert.doesNotMatch(source, /!sent\.current \|\| version\.current > sentVersion/)
  assert.doesNotMatch(source, /const base = version\.current/)
  const saveAt = source.indexOf("const save = async")
  const sentAt = source.indexOf("const sentVersion = version.current", saveAt)
  const postAt = source.indexOf("client.postAction", saveAt)
  assert.ok(sentAt >= 0 && postAt >= 0 && sentAt < postAt)
})

test("RulesPanel empty-note save stays aligned with server clear semantics", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/RulesPanel.tsx", import.meta.url), "utf8")
  assert.match(source, /wantNote = note\.trim\(\)/)
  assert.match(source, /\(row\.note \?\? ""\) === wantNote/)
  const rules = readFileSync(new URL("../../src/rules.ts", import.meta.url), "utf8")
  assert.match(rules, /noteKey = Object\.hasOwn\(shaped\.args, "note"\)/)
  assert.match(rules, /else if \(noteKey\) found\.delete\("note"\)/)
})

test("native PitchEditor fields are read-only display", () => {
  const native = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.native.tsx", import.meta.url), "utf8")
  assert.doesNotMatch(native, /TextInput/)
  assert.doesNotMatch(native, /onChangeText/)
  assert.match(native, /fields\[id\] \|\| "—"/)
  assert.match(native, /writeMode/)
})

test("PitchEditor soft-timeout keeps sent so late live context can land", () => {
  const source = readFileSync(new URL("../../apps/openboard/src/product/context/PitchEditor.tsx", import.meta.url), "utf8")
  const save = source.slice(source.indexOf("const save = async"))
  const waitSoft = save.match(/if \(!o\.ok\) \{\s*pendingId\.current = null; setSaving\(false\)\s*setError\("Save is still waiting on the server"\)/)
  assert.ok(waitSoft, "requestId soft-timeout must keep sent.current")
  assert.doesNotMatch(waitSoft[0]!, /sent\.current = null/)
  const pollSoft = save.match(/setError\("Save is still waiting on the server"\); setSaving\(false\); pendingId\.current = null/)
  assert.ok(pollSoft, "poll soft-timeout must keep sent.current")
  assert.doesNotMatch(pollSoft[0]!, /sent\.current = null/)
  assert.match(save, /sent\.current = null; pendingId\.current = null; setSaving\(false\);\s*setError\(o\.reason/)
  assert.match(save, /sent\.current = null; pendingId\.current = null; setSaving\(false\)\s*setError\(reason/)
  const effect = source.slice(source.indexOf("useEffect(() => { if (!context) return"), source.indexOf("const problems"))
  assert.match(effect, /land\(context, sent\.current\)/)
  assert.match(effect, /!pendingId\.current && sent\.current && fieldsMatch\(context, sent\.current\)/)
})

test("decide waits for 202 requestId so writer refusal fills rowErrors", () => {
  const data = readFileSync(new URL("../../apps/openboard/src/product/use-product-data.ts", import.meta.url), "utf8")
  assert.match(data, /waitForAction/)
  const post = data.slice(data.indexOf("const postBody = "))
  assert.match(post, /result\.requestId/)
  assert.match(post, /waitForAction\(\(\) => client\.getInbox\(\), result\.requestId\)/)
  assert.match(post, /o\.code !== "pending" && o\.code !== "timeout"/)
  assert.match(post, /setRowErrors\(\(prev\) => \(\{ \.\.\.prev, \[id\]: o\.reason/)
})
