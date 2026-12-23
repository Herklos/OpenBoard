import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { loadConfig } from "../../src/config.ts"
import { applyRuleChange, nextLocalRuleId, readRules, rulesVersion, rulesVersionNum } from "../../src/rules.ts"
import { Board } from "../../src/store.ts"
import { tmpBoard } from "../helpers.ts"

function opened() {
  const t = tmpBoard()
  t.board.close()
  const boardDir = join(t.dir, "b")
  const board = Board.open(join(boardDir, "log", "events.ndjson"), loadConfig(boardDir))
  return { boardDir, board }
}

test("legacy rules.yaml is version 0 and the next local id is L1", () => {
  const { boardDir, board } = opened()
  try {
    assert.equal(rulesVersionNum(boardDir), 0)
    assert.equal(nextLocalRuleId(boardDir), "L1")
    assert.equal(readRules(boardDir).version, "0")
  } finally { board.close() }
})

test("applyRuleChange accepts the sha or the numeric version and writes a versioned mapping", () => {
  const { boardDir, board } = opened()
  try {
    const original = "# keep this line\n- id: L1\n  status: added\n  text: Shell snippets in docs use fish syntax\n"
    writeFileSync(join(boardDir, "rules.yaml"), original)
    assert.equal(rulesVersionNum(boardDir), 0)
    assert.equal(nextLocalRuleId(boardDir), "L2")
    const sha = rulesVersion(boardDir)
    assert.throws(() => applyRuleChange(boardDir, { id: "OB9", status: "declined", note: "we batch chores", version: "0" }), /rules file changed/)
    applyRuleChange(boardDir, { id: "OB9", status: "declined", note: "we batch chores", version: sha })
    const raw = readFileSync(join(boardDir, "rules.yaml"), "utf8")
    assert.match(raw, /# keep this line/)
    assert.match(raw, /version: 1/)
    assert.match(raw, /fish syntax/)
    assert.match(raw, /we batch chores/)
    assert.equal(rulesVersionNum(boardDir), 1)
    const ob9 = readRules(boardDir).rules.find((rule) => rule.id === "OB9")
    assert.equal(ob9?.status, "declined")
    applyRuleChange(boardDir, { id: "OB5", status: "changed", text: "A changed statement stays one line", note: "tighter", version: "1" })
    assert.equal(rulesVersionNum(boardDir), 2)
    assert.equal(readRules(boardDir).rules.find((rule) => rule.id === "OB5")?.text, "A changed statement stays one line")
    assert.throws(() => applyRuleChange(boardDir, { id: "OB1", status: "changed", text: "Ask first", version: sha }), /rules file changed/)
    assert.equal(rulesVersionNum(boardDir), 2)
  } finally { board.close() }
})

test("a versioned mapping reads back", () => {
  const dir = join(opened().boardDir)
  writeFileSync(join(dir, "rules.yaml"), "version: 4\nrules:\n  - id: L3\n    status: added\n    text: One local rule\n")
  assert.equal(rulesVersionNum(dir), 4)
  assert.equal(nextLocalRuleId(dir), "L4")
  assert.equal(readRules(dir).rules.find((rule) => rule.id === "L3")?.text, "One local rule")
})

test("missing rules dir still reports version 0", () => {
  const { boardDir, board } = opened()
  board.close()
  mkdirSync(boardDir, { recursive: true })
  assert.equal(rulesVersion(boardDir), "0")
  assert.equal(rulesVersionNum(boardDir), 0)
})

test("applyRuleChange clears an existing note when an empty note string is sent", () => {
  const { boardDir, board } = opened()
  try {
    writeFileSync(join(boardDir, "rules.yaml"), "version: 1\nrules:\n  - id: OB5\n    status: changed\n    text: Keep the statement\n    note: temporary note\n")
    applyRuleChange(boardDir, { id: "OB5", status: "changed", text: "Keep the statement", note: "", version: "1" })
    const row = readRules(boardDir).rules.find((rule) => rule.id === "OB5")
    assert.equal(row?.text, "Keep the statement")
    assert.equal(row?.note, undefined)
    assert.doesNotMatch(readFileSync(join(boardDir, "rules.yaml"), "utf8"), /temporary note/)
    applyRuleChange(boardDir, { id: "OB5", status: "changed", text: "Keep the statement", version: "2" })
    assert.equal(readRules(boardDir).rules.find((rule) => rule.id === "OB5")?.note, undefined)
  } finally { board.close() }
})
