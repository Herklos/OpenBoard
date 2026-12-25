import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import type { NeedItem } from "@openboard/api"
import { needDetailLines, needsViewState } from "../../../apps/openboard/src/needs/model.ts"

const src = (name: string) => readFileSync(new URL(`../../../apps/openboard/src/needs/${name}`, import.meta.url), "utf8")
const need = (patch: Partial<NeedItem>) => ({ id: "c1", kind: "stuck", ...patch }) as NeedItem

test("stuck summary never repeats the title", () => {
  assert.deepEqual(needDetailLines(need({ title: "Runner stalled", summary: "Runner stalled" })), [])
  assert.deepEqual(needDetailLines(need({ title: "Runner stalled", summary: " runner stalled \nRunner stalled\nRetry in 5m" })), ["Retry in 5m"])
  assert.deepEqual(needDetailLines(need({ title: "A", summary: "B\nB" })), ["B"])
})

test("view state: error replaces empty, skeleton while loading", () => {
  assert.equal(needsViewState(true, null, false), "loading")
  assert.equal(needsViewState(false, "Failed to fetch", false), "error")
  assert.equal(needsViewState(false, "Failed to fetch", true), "content")
  assert.equal(needsViewState(false, null, false), "empty")
  assert.equal(needsViewState(true, null, true), "content")
})

test("needs screen uses shared primitives", () => {
  const view = src("NeedsView.tsx")
  for (const name of ["<Page", "<SkeletonList", "<EmptyState", "<ErrorState"]) assert.ok(view.includes(name), name)
  assert.ok(!view.includes("Loading…"))
  assert.ok(!view.includes("maxWidth: isPhone ? undefined : 960"))
  const card = src("NeedCard.tsx")
  assert.ok(!card.includes('testID="commands-block"'))
  assert.ok(card.includes("Copy terminal command"))
  assert.ok(card.includes("Open the card"))
  assert.ok(!card.includes("btn btn-danger"))
  assert.ok(!card.includes("reject ? { color: c.danger }"))
})

test("dedupe keeps the first casing of a repeated summary line", () => {
  assert.deepEqual(needDetailLines(need({ title: "T", summary: "t\nX\nx\nY" })), ["X", "Y"])
  assert.deepEqual(needDetailLines(need({ title: "A", summary: "Hi\nBye\nbye" })), ["Hi", "Bye"])
})
