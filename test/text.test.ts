import assert from "node:assert/strict"
import { test } from "node:test"
import { clip } from "../src/text.ts"
import { sanitizeProviderText } from "../src/cause.ts"

test("clip never leaves half of a surrogate pair", () => {
  assert.equal(clip("abc", 5), "abc")
  assert.equal(clip("abcdef", 3), "abc")
  assert.equal(clip("ab😀cd", 3), "ab")
  assert.equal(clip("ab😀cd", 4), "ab😀")
  assert.equal(clip("é".repeat(10), 4), "éééé")
})

test("text that is cut for the journal, the log and the status stays well formed", () => {
  const text = "é".repeat(299) + "😀 and more"
  assert.equal(sanitizeProviderText(text).isWellFormed(), true)
  assert.equal(sanitizeProviderText(text, 300).length, 299)
})
