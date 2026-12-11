import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

const PREFIXES = ["sandbox not usable", "no Chrome", "needs a non-root user", "quarantined:"]

function allowed(reason: string): boolean {
  return PREFIXES.some((prefix) => reason.startsWith(prefix))
}

test("every skip names an allowed reason", () => {
  const problems: string[] = []
  for (const file of readdirSync("test").filter((name) => name.endsWith(".ts") && name !== "skips.test.ts")) {
    const text = readFileSync(join("test", file), "utf8")
    if (/\btest\.skip\s*\(/.test(text) || /\bit\.skip\s*\(/.test(text)) problems.push(`${file}: test.skip(`)
    if (/\btodo\s*:/.test(text)) problems.push(`${file}: todo`)
    if (/skip:\s*true\b/.test(text)) problems.push(`${file}: skip: true`)
    const returns = [...text.matchAll(/return\s+["']([^"']*)["']/g)].map((match) => match[1]!)
    for (const match of text.matchAll(/\.skip\(\s*(?:["']([^"']*)["'])?\s*\)/g)) {
      if (match[1] === undefined) problems.push(`${file}: empty .skip()`)
      else if (!allowed(match[1])) problems.push(`${file}: ${match[1]}`)
    }
    for (const match of text.matchAll(/\bskip:\s*([^,\n}]+)/g)) {
      const expr = match[1]!
      const reasons = [...expr.matchAll(/["']([^"']*)["']/g)].map((item) => item[1]!).slice(-1)
      if (reasons.length === 0) {
        if (expr.includes("chromeBrowserSkip")) {
          if (returns.length === 0 || returns.some((reason) => !allowed(reason))) problems.push(`${file}: chromeBrowserSkip`)
        } else problems.push(`${file}: anonymous skip (${expr.trim()})`)
      } else if (reasons.some((reason) => !allowed(reason))) {
        problems.push(`${file}: ${reasons.join(" | ")}`)
      }
    }
  }
  assert.deepEqual(problems, [])
})
