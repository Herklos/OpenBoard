import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { HINTS } from "../src/cause.ts"

const ENGLISH = new Set("a account add agent agent's agents allow allow_read an another answer available board_runner_resume branch by card cause changes command configured data doctor eligible expired export false fix for free holds idle_stop_seconds if in invalid is it itself journal limit login max_steps_per_session md model not nothing of once one openboard opencode or path process produced provider provider's raise reached read reload request require_configured_model restart resume resumes retry role rule rules run runner sandbox session set shell shrink split status stays step stop switch tail text the then this to wait with work".split(" "))

const wordsOf = (hint: string) => hint.match(/[A-Za-z][A-Za-z0-9_]*(?:'[A-Za-z]+)?/g) ?? []

const english = (hint: string) => /^[\x20-\x7e]+$/.test(hint) && wordsOf(hint).every((word) => ENGLISH.has(word.toLowerCase()))

test("every runner hint is English", () => {
  assert.equal(english("espera o cambia de modelo"), false)
  for (const [kind, hint] of Object.entries(HINTS)) assert.equal(english(hint), true, `${kind}: ${hint}`)
})

test("no accented letters are left in the runner and status messages", () => {
  for (const file of ["cause.ts", "status.ts"]) assert.doesNotMatch(readFileSync(new URL("../src/" + file, import.meta.url), "utf8"), /[àâçéèêëîïôûùüœ]/i, file)
})
