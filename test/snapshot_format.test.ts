import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { canonical } from "../src/events.ts"
import { loadConfig } from "../src/config.ts"
import { Board } from "../src/store.ts"
import { tmpBoard } from "./helpers.ts"

const fixtures = new URL("./fixtures/snapshots/", import.meta.url)

function boardFrom(name: string, edit?: (snapshot: Record<string, unknown>) => void) {
  const t = tmpBoard()
  t.board.close()
  const dir = new URL(name + "/", fixtures)
  writeFileSync(t.logPath, readFileSync(new URL("events.ndjson", dir)))
  const snapshot = JSON.parse(readFileSync(new URL("snapshot.json", dir), "utf8"))
  edit?.(snapshot)
  mkdirSync(join(t.dir, "state"), { recursive: true })
  writeFileSync(join(t.dir, "state", "snapshot.json"), canonical(snapshot) + "\n")
  const config = loadConfig(join(t.dir, "b"))
  const loaded = Board.openReadOnly(t.logPath, config)
  const replay = Board.openReadOnly(t.logPath, config, () => new Date(), false)
  return { loaded, replay }
}

function sameState(name: string, edit?: (snapshot: Record<string, unknown>) => void) {
  const { loaded, replay } = boardFrom(name, edit)
  assert.equal(canonical(loaded.snapshotState().state), canonical(replay.snapshotState().state))
  loaded.close()
  replay.close()
}

test("format 2, 3 and 4 snapshots match a full replay of the same journal", () => {
  sameState("format-2")
  sameState("format-3")
  sameState("format-4")
})

test("an unknown snapshot format is ignored and the journal is replayed", () => {
  sameState("format-4", (snapshot) => {
    snapshot.format = 99
    const state = snapshot.state as { records: { title: string }[] }
    state.records[0]!.title = "ignored"
  })
})

test("a snapshot whose seq is ahead of the journal is ignored and the journal is replayed", () => {
  sameState("format-4", (snapshot) => {
    snapshot.seq = (snapshot.seq as number) + 1
    const state = snapshot.state as { records: { title: string }[] }
    state.records[0]!.title = "ahead"
  })
})
