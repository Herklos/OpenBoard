import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { HINTS } from "../src/cause.ts"

const FRENCH = /\b(le|la|les|un|une|des|du|ou|et|ajoute|attendre|changer|choisis|relis|aligne|mets|libère|relance|augmente|réduis|corrige|réponds)\b/i

test("every runner hint is English", () => {
  for (const [kind, hint] of Object.entries(HINTS)) {
    assert.match(hint, /^[\x20-\x7e]+$/, kind)
    assert.doesNotMatch(hint, FRENCH, kind)
  }
})

test("no accented letters are left in the runner and status messages", () => {
  for (const file of ["cause.ts", "status.ts"]) assert.doesNotMatch(readFileSync(new URL("../src/" + file, import.meta.url), "utf8"), /[àâçéèêëîïôûùüœ]/i, file)
})
